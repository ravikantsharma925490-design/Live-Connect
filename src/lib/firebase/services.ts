import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  orderBy,
  writeBatch,
  serverTimestamp,
  increment,
} from 'firebase/firestore';
import { deleteUser } from 'firebase/auth';
import {
  db,
  auth,
  FIREBASE_CONSTRAINTS,
  OperationType,
  handleFirestoreError,
  tsToIso,
  sanitizeStr,
  sanitizeOptionalStr,
  sanitizeUsername,
  isValidFirestoreId,
} from './client';
import {
  isOfflineOrUnavailableError,
  restGetDocument,
  restCommitWrites,
  RestWriteOperation,
} from './restFallback';
import {
  Profile,
  Conversation,
  Message,
  UserRelationStatus,
} from '@/src/types';
import { generateUUID, getDeterministicDirectConvId } from '@/src/lib/utils';
import { CHAT_THEME_MAP } from '@/src/lib/chatThemes';
import { fetchMyBubbleStyle, isPlainTextMessageForBubble } from '@/src/lib/bubbleStyleApi';
import { isValidBubbleId } from '@/src/lib/chatBubbles';
import {
  SharedMediaItem,
  SharedMediaTabType,
  extractLinksFromText,
  formatDisappearingDurationLabel,
  isDocUrl,
  isMessageExpired,
  parseDocBracket,
  parseMediaBracket,
  stripMessageContentForSearch,
} from '@/src/lib/messageContentUtils';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';

// ============================================================================
// MAPPERS
// ============================================================================

export function parseBooleanFlag(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const clean = val.trim().toLowerCase();
    return clean === 'true' || clean === '1' || clean === 'yes';
  }
  return false;
}

export function publicProfileDocToProfile(data: Record<string, any>, fallbackId?: string): Profile {
  const id = data.id || fallbackId || '';
  return {
    id,
    username: data.username || 'user',
    display_name: data.displayName || data.display_name || data.username || 'User',
    avatar_url: data.avatarUrl ?? data.avatar_url ?? null,
    bio: data.bio ?? null,
    gender: data.gender ?? null,
    country: data.country ?? null,
    is_verified: parseBooleanFlag(data.isVerified ?? data.is_verified),
    is_private: parseBooleanFlag(data.isPrivate ?? data.is_private),
    bubble_style: isValidBubbleId(data.bubbleStyle ?? data.bubble_style) ? (data.bubbleStyle ?? data.bubble_style) : 'default',
    is_online: parseBooleanFlag(data.isOnline),
    last_seen: tsToIso(data.lastSeen),
    created_at: tsToIso(data.createdAt),
    updated_at: tsToIso(data.updatedAt),
  };
}

export function inboxMessageDocToMessage(data: Record<string, any>): Message {
  const createdAt = tsToIso(data.createdAt);
  const updatedAt = tsToIso(data.updatedAt, createdAt);
  const mediaType = data.mediaType || null;
  const isSystem = mediaType === 'system';
  return {
    id: data.id,
    conversation_id: data.conversationId,
    sender_id: data.senderId,
    content: data.content,
    created_at: createdAt,
    updated_at: updatedAt,
    is_read: Boolean(data.isRead),
    reply_to_message_id: data.replyToMessageId || null,
    reactions: data.reactions || undefined,
    mentions: Array.isArray(data.mentions) ? data.mentions : undefined,
    media_type: mediaType,
    bubble_style: !isSystem && isValidBubbleId(data.bubbleStyle) ? data.bubbleStyle : null,
    expires_at: data.expiresAt || null,
    sender:
      !isSystem && (data.senderDisplayName || data.senderUsername)
        ? {
            id: data.senderId,
            username: data.senderUsername || 'user',
            display_name: data.senderDisplayName || data.senderUsername || 'User',
            avatar_url: data.senderAvatarUrl || null,
            bio: null,
            is_online: false,
            last_seen: createdAt,
            created_at: createdAt,
            updated_at: updatedAt,
          }
        : undefined,
  };
}

export function buildConversationFromDocs(
  convId: string,
  inboxData: Record<string, any>,
  convData?: Record<string, any> | null,
  memberProfiles?: Record<string, Profile>,
  lastMessageMeta?: boolean | { isRead?: boolean; expiresAt?: string | null; mediaType?: string | null }
): Conversation {
  const memberRoles: Record<string, 'admin' | 'member'> | undefined = convData?.memberRoles || undefined;
  const memberIds = memberRoles ? Object.keys(memberRoles) : undefined;

  const createdAt = tsToIso(convData?.createdAt || inboxData.createdAt);
  const updatedAt = tsToIso(inboxData.updatedAt || convData?.updatedAt);

  let otherMember: Profile | undefined;
  if (inboxData.otherMemberId) {
    const resolved = memberProfiles?.[inboxData.otherMemberId];
    otherMember = resolved || {
      id: inboxData.otherMemberId,
      username: inboxData.otherUsername || 'user',
      display_name: inboxData.otherDisplayName || inboxData.otherUsername || 'User',
      avatar_url: inboxData.otherAvatarUrl || null,
      bio: null,
      is_online: false,
      last_seen: updatedAt,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  }

  const clearedAt = typeof inboxData.clearedAt === 'string' && inboxData.clearedAt ? inboxData.clearedAt : null;
  const isMutedAlways = Boolean(inboxData.isMutedAlways);
  let mutedUntil = typeof inboxData.mutedUntil === 'string' && inboxData.mutedUntil ? inboxData.mutedUntil : null;
  if (mutedUntil) {
    const expMs = new Date(mutedUntil).getTime();
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
      mutedUntil = null;
    }
  }
  const isMuted = isMutedAlways || Boolean(mutedUntil);
  const isPinned = Boolean(inboxData.isPinned);
  const pinnedAt = isPinned && typeof inboxData.pinnedAt === 'string' && inboxData.pinnedAt ? inboxData.pinnedAt : null;
  const disappearingSeconds = Number(convData?.disappearingSeconds || 0);
  const rawConvTheme =
    typeof convData?.themeId === 'string' && convData.themeId ? convData.themeId : '';
  const rawInboxTheme =
    typeof inboxData?.themeId === 'string' && inboxData.themeId ? inboxData.themeId : '';
  const candidateTheme =
    rawConvTheme && CHAT_THEME_MAP[rawConvTheme]
      ? rawConvTheme
      : rawInboxTheme && CHAT_THEME_MAP[rawInboxTheme]
      ? rawInboxTheme
      : 'default';
  const themeId = CHAT_THEME_MAP[candidateTheme] ? candidateTheme : 'default';

  const resolvedMeta =
    typeof lastMessageMeta === 'boolean'
      ? { isRead: lastMessageMeta, expiresAt: null, mediaType: null }
      : lastMessageMeta || {};

  const lastMessageExpired = isMessageExpired({ expires_at: resolvedMeta.expiresAt || null });

  let lastMessage: Message | undefined;
  if (!lastMessageExpired && inboxData.lastMessageId && inboxData.lastMessageContent) {
    const lmAt = tsToIso(inboxData.lastMessageAt, updatedAt);
    const clearedMs = clearedAt ? new Date(clearedAt).getTime() : 0;
    const lmMs = new Date(lmAt).getTime();
    if (!clearedMs || lmMs > clearedMs) {
      const isLastFromOwner =
        Boolean(inboxData.lastMessageSenderId) &&
        Boolean(inboxData.ownerId) &&
        inboxData.lastMessageSenderId === inboxData.ownerId;
      lastMessage = {
        id: inboxData.lastMessageId,
        conversation_id: convId,
        sender_id: inboxData.lastMessageSenderId || '',
        content: inboxData.lastMessageContent,
        created_at: lmAt,
        updated_at: lmAt,
        media_type: resolvedMeta.mediaType || null,
        expires_at: resolvedMeta.expiresAt || null,
        is_read: isLastFromOwner
          ? Boolean(resolvedMeta.isRead)
          : (inboxData.unreadCount || 0) === 0,
      };
    }
  }

  return {
    id: convId,
    type: 'direct',
    pinned_message_id: convData?.pinnedMessageId ?? null,
    disappearing_seconds: disappearingSeconds,
    theme_id: themeId,
    created_at: createdAt,
    updated_at: updatedAt,
    other_member: otherMember,
    last_message: lastMessage,
    unread_count: lastMessage ? (typeof inboxData.unreadCount === 'number' ? inboxData.unreadCount : 0) : 0,
    member_ids: memberIds,
    members_meta: memberProfiles,
    is_pinned: isPinned,
    pinned_at: pinnedAt,
    muted_until: mutedUntil,
    is_muted_always: isMutedAlways,
    is_muted: isMuted,
    cleared_at: clearedAt,
  };
}

// ============================================================================
// PROFILES, AUTH & USERNAMES
// ============================================================================

function withFirestoreTimeout<T>(promise: Promise<T>, timeoutMs = 4500): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error('Firestore SDK operation timed out') as Error & { code?: string };
      err.code = 'deadline-exceeded';
      reject(err);
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function getDocDataWithRestFallback(
  docPath: string,
  ...pathSegments: [string, ...string[]]
): Promise<{ exists: boolean; data?: Record<string, any> }> {
  try {
    const snap = await withFirestoreTimeout(getDoc(doc(db, ...pathSegments)), 4500);
    return snap.exists() ? { exists: true, data: snap.data() } : { exists: false };
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      return await restGetDocument(docPath);
    }
    throw err;
  }
}

async function getDocDataFromServerWithRestFallback(
  docPath: string,
  ...pathSegments: [string, ...string[]]
): Promise<{ exists: boolean; data?: Record<string, any> }> {
  try {
    const snap = await withFirestoreTimeout(getDocFromServer(doc(db, ...pathSegments)), 4500);
    return snap.exists() ? { exists: true, data: snap.data() } : { exists: false };
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        return await restGetDocument(docPath);
      } catch {
        const cacheSnap = await getDoc(doc(db, ...pathSegments)).catch(() => null);
        return cacheSnap && cacheSnap.exists()
          ? { exists: true, data: cacheSnap.data() }
          : { exists: false };
      }
    }
    throw err;
  }
}

function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as any)?.code || '').toLowerCase();
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions') || msg.includes('permission_denied');
}

async function ensureSelfPublicProfileDocFs(userId: string, userMeta?: Profile | null): Promise<void> {
  if (!userId || !isValidFirestoreId(userId)) return;
  try {
    const existing = await getDocDataFromServerWithRestFallback(`public_profiles/${userId}`, 'public_profiles', userId);
    if (existing.exists) return;
    const rawName = sanitizeUsername(userMeta?.username) || `user_${userId.slice(0, 8).toLowerCase()}`;
    const cleanUsername = FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(rawName)
      ? rawName
      : `user_${generateUUID().replace(/-/g, '').slice(0, 8)}`;
    const cleanDisplayName = sanitizeStr(userMeta?.display_name, FIREBASE_CONSTRAINTS.MAX_DISPLAY_NAME) || cleanUsername;
    await setDoc(doc(db, 'public_profiles', userId), {
      id: userId,
      username: cleanUsername,
      displayName: cleanDisplayName,
      avatarUrl: sanitizeOptionalStr(userMeta?.avatar_url, FIREBASE_CONSTRAINTS.MAX_AVATAR_URL),
      bio: sanitizeOptionalStr(userMeta?.bio, FIREBASE_CONSTRAINTS.MAX_BIO),
      gender: sanitizeOptionalStr(userMeta?.gender, FIREBASE_CONSTRAINTS.MAX_GENDER),
      country: sanitizeOptionalStr(userMeta?.country, FIREBASE_CONSTRAINTS.MAX_COUNTRY),
      isPrivate: Boolean(userMeta?.is_private),
      isOnline: true,
      isPublic: true,
      lastSeen: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal best-effort profile sync
  }
}

export async function fetchPublicProfileFs(userId: string, viewerId?: string): Promise<Profile | null> {
  if (!userId || !isValidFirestoreId(userId)) return null;
  const path = `public_profiles/${userId}`;
  try {
    if (viewerId && viewerId !== userId && isValidFirestoreId(viewerId)) {
      const [b1, b2] = await Promise.all([
        getDoc(doc(db, 'blocks', `${viewerId}_${userId}`)).catch(() => null),
        getDoc(doc(db, 'blocks', `${userId}_${viewerId}`)).catch(() => null),
      ]);
      if (b1?.exists() || b2?.exists()) {
        return null;
      }
    }
    const res = await getDocDataWithRestFallback(path, 'public_profiles', userId);
    if (!res.exists || !res.data) return null;
    if (res.data.isPublic === false && viewerId !== userId) return null;
    const prof = publicProfileDocToProfile(res.data, userId);

    if (prof.is_private && viewerId && viewerId !== userId && isValidFirestoreId(viewerId)) {
      const fSnap = await getDoc(doc(db, 'follows', `${viewerId}_${userId}`)).catch(() => null);
      if (!fSnap?.exists()) {
        return {
          ...prof,
          bio: null,
          gender: null,
          country: null,
        };
      }
    }
    return prof;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fetchPublicProfileByUsernameOrIdFs(
  identifier: string,
  viewerId?: string
): Promise<Profile | null> {
  const clean = String(identifier || '').trim().replace(/^@+/, '');
  if (!clean || !isValidFirestoreId(clean)) return null;

  const lower = clean.toLowerCase();
  if (FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(lower)) {
    try {
      const unameRes = await getDocDataWithRestFallback(`usernames/${lower}`, 'usernames', lower);
      const mappedUid = unameRes.exists ? String(unameRes.data?.uid || '').trim() : '';
      if (mappedUid && isValidFirestoreId(mappedUid)) {
        return await fetchPublicProfileFs(mappedUid, viewerId);
      }
    } catch {
      // Fall through to direct ID lookup
    }
  }

  return await fetchPublicProfileFs(clean, viewerId);
}

export async function fetchMultiplePublicProfilesFs(userIds: string[]): Promise<Record<string, Profile>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => id && isValidFirestoreId(id))));
  const result: Record<string, Profile> = {};
  if (uniqueIds.length === 0) return result;

  await Promise.all(
    uniqueIds.map(async (uid) => {
      try {
        const p = await fetchPublicProfileFs(uid);
        if (p) result[uid] = p;
      } catch {
        // Skip unreadable/missing profile
      }
    })
  );
  return result;
}

export async function fetchPrivateUserInfoFs(userId: string): Promise<{
  email?: string | null;
  phoneNumber?: string | null;
  phoneHash?: string | null;
  age?: number | null;
  role: 'user' | 'admin';
  adminRole: 'none' | 'super_admin' | 'moderator' | 'support';
  isVerified: boolean;
  forceLogoutAfter?: string | null;
  bannedUntil?: string | null;
} | null> {
  if (!userId || !isValidFirestoreId(userId)) return null;
  const path = `users/${userId}/private/info`;
  try {
    const res = await getDocDataWithRestFallback(path, 'users', userId, 'private', 'info');
    if (!res.exists || !res.data) return null;
    const d = res.data;
    const adminRole =
      d.adminRole === 'super_admin' || d.adminRole === 'moderator' || d.adminRole === 'support'
        ? d.adminRole
        : 'none';
    const parsedAge = typeof d.age === 'number' && Number.isFinite(d.age) ? Math.trunc(d.age) : null;
    return {
      email: d.email ?? null,
      phoneNumber: d.phoneNumber ?? null,
      phoneHash: d.phoneHash ?? null,
      age: parsedAge,
      role: d.role === 'admin' ? 'admin' : 'user',
      adminRole,
      isVerified: Boolean(d.isVerified),
      forceLogoutAfter: d.forceLogoutAfter ?? null,
      bannedUntil: d.bannedUntil ?? null,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function checkPhoneClaimAvailabilityFs(
  phoneHash: string,
  excludeUserId?: string
): Promise<{ available: boolean; message?: string }> {
  const cleanHash = String(phoneHash || '').trim();
  if (!cleanHash || cleanHash.length < 16) {
    return { available: true };
  }
  const path = `phone_claims/${cleanHash}`;
  try {
    const res = await getDocDataWithRestFallback(path, 'phone_claims', cleanHash);
    if (!res.exists) {
      return { available: true };
    }
    const existingUid = res.data?.uid;
    if (excludeUserId && existingUid === excludeUserId) {
      return { available: true };
    }
    return {
      available: false,
      message: 'This phone number is already registered with another LiveConnect account.',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function checkUsernameAvailabilityFs(
  rawUsername: string,
  excludeUserId?: string
): Promise<{ available: boolean; message?: string }> {
  const clean = sanitizeUsername(rawUsername);
  if (!clean || clean.length < 3) {
    return {
      available: false,
      message: 'Username must be at least 3 characters (letters, numbers, underscores only).',
    };
  }

  const path = `usernames/${clean}`;
  try {
    const res = await getDocDataWithRestFallback(path, 'usernames', clean);
    if (!res.exists) {
      return { available: true };
    }
    const existingUid = res.data?.uid;
    if (excludeUserId && existingUid === excludeUserId) {
      return { available: true };
    }
    return { available: false, message: 'This username is already taken.' };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function suggestUniqueUsernameFs(baseHint?: string): Promise<string> {
  const cleanBase = sanitizeUsername(baseHint || 'user').slice(0, 12);
  const base = cleanBase.length >= 3 ? cleanBase : 'user';

  const firstCheck = await checkUsernameAvailabilityFs(base).catch(() => ({ available: false }));
  if (firstCheck.available) return base;

  for (let i = 0; i < 6; i++) {
    const candidate = `${base}_${Math.floor(100 + Math.random() * 9000)}`.slice(0, 32);
    const check = await checkUsernameAvailabilityFs(candidate).catch(() => ({ available: false }));
    if (check.available) return candidate;
  }
  return `${base}_${Date.now().toString(36).slice(-4)}`.slice(0, 32);
}

export async function createOnboardingUserDocsFs(
  userId: string,
  email: string | undefined,
  details: {
    username: string;
    displayName: string;
    country?: string;
    bio?: string;
    gender: string;
    avatarUrl?: string;
    isPrivate?: boolean;
    phoneNumber?: string | null;
    phoneHash?: string | null;
    age?: number | null;
  }
): Promise<Profile> {
  const cleanUsername = sanitizeUsername(details.username);
  if (!FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(cleanUsername)) {
    throw new Error('Username must be 3-32 lowercase letters, numbers, or underscores.');
  }

  const avail = await checkUsernameAvailabilityFs(cleanUsername, userId);
  if (!avail.available) {
    throw new Error(avail.message || 'Username is already taken.');
  }

  const cleanDisplayName = sanitizeStr(details.displayName, FIREBASE_CONSTRAINTS.MAX_DISPLAY_NAME) || cleanUsername;
  const cleanAvatar = sanitizeOptionalStr(details.avatarUrl, FIREBASE_CONSTRAINTS.MAX_AVATAR_URL);
  const cleanBio = sanitizeOptionalStr(details.bio, FIREBASE_CONSTRAINTS.MAX_BIO);
  const cleanGender = sanitizeOptionalStr(details.gender, FIREBASE_CONSTRAINTS.MAX_GENDER);
  const cleanCountry = sanitizeOptionalStr(details.country, FIREBASE_CONSTRAINTS.MAX_COUNTRY);
  const cleanEmail = sanitizeOptionalStr(email, FIREBASE_CONSTRAINTS.MAX_EMAIL);
  const cleanPhone = sanitizeOptionalStr(details.phoneNumber, 32);
  const cleanPhoneHash = sanitizeOptionalStr(details.phoneHash, 128);
  const validAge =
    typeof details.age === 'number' && Number.isInteger(details.age) && details.age >= 18 && details.age <= 120
      ? details.age
      : null;

  const [existingUsernameRes, existingPublicRes, existingPrivateRes, existingPhoneClaimRes] = await Promise.all([
    getDocDataWithRestFallback(`usernames/${cleanUsername}`, 'usernames', cleanUsername).catch(
      () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
    ),
    getDocDataWithRestFallback(`public_profiles/${userId}`, 'public_profiles', userId).catch(
      () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
    ),
    getDocDataWithRestFallback(`users/${userId}/private/info`, 'users', userId, 'private', 'info').catch(
      () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
    ),
    cleanPhoneHash
      ? getDocDataWithRestFallback(`phone_claims/${cleanPhoneHash}`, 'phone_claims', cleanPhoneHash).catch(
          () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
        )
      : Promise.resolve({ exists: false } as { exists: boolean; data?: Record<string, any> }),
  ]);

  if (existingUsernameRes.exists && existingUsernameRes.data?.uid !== userId) {
    throw new Error('This username is already taken.');
  }

  if (cleanPhoneHash && existingPhoneClaimRes.exists && existingPhoneClaimRes.data?.uid !== userId) {
    throw new Error('This phone number is already registered with another LiveConnect account.');
  }

  const batch = writeBatch(db);
  const restOps: RestWriteOperation[] = [];

  if (!existingUsernameRes.exists) {
    batch.set(doc(db, 'usernames', cleanUsername), {
      uid: userId,
      username: cleanUsername,
      createdAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `usernames/${cleanUsername}`,
      data: {
        uid: userId,
        username: cleanUsername,
      },
      serverTimestampFields: ['createdAt'],
    });
  }

  if (cleanPhoneHash && !existingPhoneClaimRes.exists) {
    batch.set(doc(db, 'phone_claims', cleanPhoneHash), {
      uid: userId,
      phoneHash: cleanPhoneHash,
      createdAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `phone_claims/${cleanPhoneHash}`,
      data: {
        uid: userId,
        phoneHash: cleanPhoneHash,
      },
      serverTimestampFields: ['createdAt'],
    });
  }

  if (existingPublicRes.exists) {
    batch.update(doc(db, 'public_profiles', userId), {
      username: cleanUsername,
      displayName: cleanDisplayName,
      avatarUrl: cleanAvatar,
      bio: cleanBio,
      gender: cleanGender,
      country: cleanCountry,
      ...(details.isPrivate !== undefined ? { isPrivate: Boolean(details.isPrivate) } : {}),
      isOnline: true,
      lastSeen: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    restOps.push({
      type: 'update',
      path: `public_profiles/${userId}`,
      data: {
        username: cleanUsername,
        displayName: cleanDisplayName,
        avatarUrl: cleanAvatar,
        bio: cleanBio,
        gender: cleanGender,
        country: cleanCountry,
        ...(details.isPrivate !== undefined ? { isPrivate: Boolean(details.isPrivate) } : {}),
        isOnline: true,
      },
      serverTimestampFields: ['lastSeen', 'updatedAt'],
    });
  } else {
    batch.set(doc(db, 'public_profiles', userId), {
      id: userId,
      username: cleanUsername,
      displayName: cleanDisplayName,
      avatarUrl: cleanAvatar,
      bio: cleanBio,
      gender: cleanGender,
      country: cleanCountry,
      isPrivate: Boolean(details.isPrivate ?? false),
      isOnline: true,
      isPublic: true,
      lastSeen: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `public_profiles/${userId}`,
      data: {
        id: userId,
        username: cleanUsername,
        displayName: cleanDisplayName,
        avatarUrl: cleanAvatar,
        bio: cleanBio,
        gender: cleanGender,
        country: cleanCountry,
        isPrivate: Boolean(details.isPrivate ?? false),
        isOnline: true,
        isPublic: true,
      },
      serverTimestampFields: ['lastSeen', 'createdAt', 'updatedAt'],
    });
  }

  if (existingPrivateRes.exists) {
    const privPatch: Record<string, any> = {
      email: cleanEmail,
      updatedAt: serverTimestamp(),
    };
    const restPrivData: Record<string, unknown> = { email: cleanEmail };
    if (cleanPhone !== null) {
      privPatch.phoneNumber = cleanPhone;
      restPrivData.phoneNumber = cleanPhone;
    }
    if (cleanPhoneHash !== null) {
      privPatch.phoneHash = cleanPhoneHash;
      restPrivData.phoneHash = cleanPhoneHash;
    }
    if (validAge !== null) {
      privPatch.age = validAge;
      restPrivData.age = validAge;
    }
    batch.update(doc(db, 'users', userId, 'private', 'info'), privPatch);
    restOps.push({
      type: 'update',
      path: `users/${userId}/private/info`,
      data: restPrivData,
      serverTimestampFields: ['updatedAt'],
    });
  } else {
    const privDoc: Record<string, any> = {
      id: userId,
      email: cleanEmail,
      phoneNumber: cleanPhone,
      role: 'user',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const restPrivDoc: Record<string, unknown> = {
      id: userId,
      email: cleanEmail,
      phoneNumber: cleanPhone,
      role: 'user',
    };
    if (cleanPhoneHash !== null) {
      privDoc.phoneHash = cleanPhoneHash;
      restPrivDoc.phoneHash = cleanPhoneHash;
    }
    if (validAge !== null) {
      privDoc.age = validAge;
      restPrivDoc.age = validAge;
    }
    batch.set(doc(db, 'users', userId, 'private', 'info'), privDoc);
    restOps.push({
      type: 'set',
      path: `users/${userId}/private/info`,
      data: restPrivDoc,
      serverTimestampFields: ['createdAt', 'updatedAt'],
    });
  }

  try {
    await withFirestoreTimeout(batch.commit(), 5500);
  } catch (err: any) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites(restOps);
      } catch (restErr: any) {
        if (String(restErr?.code || '').includes('permission-denied') && cleanPhoneHash) {
          throw new Error('This phone number is already registered with another LiveConnect account.');
        }
        handleFirestoreError(restErr, OperationType.WRITE, `public_profiles/${userId}`);
      }
    } else {
      if (String(err?.code || '').includes('permission-denied') && cleanPhoneHash) {
        const recheck = await checkPhoneClaimAvailabilityFs(cleanPhoneHash, userId).catch(() => ({ available: true }));
        if (!recheck.available) {
          throw new Error('This phone number is already registered with another LiveConnect account.');
        }
      }
      handleFirestoreError(err, OperationType.WRITE, `public_profiles/${userId}`);
    }
  }

  const saved = await fetchPublicProfileFs(userId);
  const nowIso = new Date().toISOString();
  return (
    saved || {
      id: userId,
      username: cleanUsername,
      display_name: cleanDisplayName,
      avatar_url: cleanAvatar,
      bio: cleanBio,
      gender: cleanGender,
      country: cleanCountry,
      email: cleanEmail,
      is_online: true,
      last_seen: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    }
  );
}

export async function updateUserProfileDocsFs(
  userId: string,
  currentProfile: Profile | null,
  updates: Partial<Profile>
): Promise<Profile> {
  const path = `public_profiles/${userId}`;
  const batch = writeBatch(db);
  const restOps: RestWriteOperation[] = [];
  const publicPatch: Record<string, any> = {
    updatedAt: serverTimestamp(),
  };
  const restPublicData: Record<string, unknown> = {};
  const publicServerTsFields: string[] = ['updatedAt'];

  let committedNewUsername: string | null = null;
  if (updates.username !== undefined) {
    const newUsername = sanitizeUsername(updates.username);
    if (!FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(newUsername)) {
      throw new Error('Username must be 3-32 characters (letters, numbers, underscores).');
    }
    committedNewUsername = newUsername;

    let rawOldUsername = currentProfile?.username || '';
    if (!rawOldUsername) {
      try {
        const currentPubSnap = await getDocDataWithRestFallback(path, 'public_profiles', userId);
        if (currentPubSnap.exists && currentPubSnap.data?.username) {
          rawOldUsername = String(currentPubSnap.data.username);
        }
      } catch {
        // Ignore lookup error
      }
    }
    const oldUsername = rawOldUsername ? sanitizeUsername(rawOldUsername) : '';

    if (newUsername !== oldUsername) {
      const check = await checkUsernameAvailabilityFs(newUsername, userId);
      if (!check.available) {
        throw new Error(check.message || 'Username is already taken.');
      }

      if (oldUsername && FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(oldUsername)) {
        try {
          const oldClaim = await getDocDataWithRestFallback(
            `usernames/${oldUsername}`,
            'usernames',
            oldUsername
          );
          if (oldClaim.exists && oldClaim.data?.uid === userId) {
            batch.delete(doc(db, 'usernames', oldUsername));
            restOps.push({
              type: 'delete',
              path: `usernames/${oldUsername}`,
            });
          }
        } catch {
          // Skip deleting old claim if unreadable/missing
        }
      }

      let newClaimExistsForSelf = false;
      try {
        const newClaim = await getDocDataWithRestFallback(
          `usernames/${newUsername}`,
          'usernames',
          newUsername
        );
        newClaimExistsForSelf = Boolean(newClaim.exists && newClaim.data?.uid === userId);
      } catch {
        newClaimExistsForSelf = false;
      }

      if (!newClaimExistsForSelf) {
        batch.set(doc(db, 'usernames', newUsername), {
          uid: userId,
          username: newUsername,
          createdAt: serverTimestamp(),
        });
        restOps.push({
          type: 'set',
          path: `usernames/${newUsername}`,
          data: { uid: userId, username: newUsername },
          serverTimestampFields: ['createdAt'],
        });
      }
    }
    publicPatch.username = newUsername;
    restPublicData.username = newUsername;
  }

  if (updates.display_name !== undefined) {
    const dn = sanitizeStr(updates.display_name, FIREBASE_CONSTRAINTS.MAX_DISPLAY_NAME);
    if (!dn) throw new Error('Display Name cannot be empty.');
    publicPatch.displayName = dn;
    restPublicData.displayName = dn;
  }
  if (updates.avatar_url !== undefined) {
    const av = sanitizeOptionalStr(updates.avatar_url, FIREBASE_CONSTRAINTS.MAX_AVATAR_URL);
    publicPatch.avatarUrl = av;
    restPublicData.avatarUrl = av;
  }
  if (updates.bio !== undefined) {
    const bioVal = sanitizeOptionalStr(updates.bio, FIREBASE_CONSTRAINTS.MAX_BIO);
    publicPatch.bio = bioVal;
    restPublicData.bio = bioVal;
  }
  if (updates.gender !== undefined) {
    const genderVal = sanitizeOptionalStr(updates.gender, FIREBASE_CONSTRAINTS.MAX_GENDER);
    publicPatch.gender = genderVal;
    restPublicData.gender = genderVal;
  }
  if (updates.country !== undefined) {
    const countryVal = sanitizeOptionalStr(updates.country, FIREBASE_CONSTRAINTS.MAX_COUNTRY);
    publicPatch.country = countryVal;
    restPublicData.country = countryVal;
  }
  if (updates.is_private !== undefined) {
    const privVal = Boolean(updates.is_private);
    publicPatch.isPrivate = privVal;
    restPublicData.isPrivate = privVal;
  }
  if (updates.is_online !== undefined) {
    const onlineVal = Boolean(updates.is_online);
    publicPatch.isOnline = onlineVal;
    publicPatch.lastSeen = serverTimestamp();
    restPublicData.isOnline = onlineVal;
    publicServerTsFields.push('lastSeen');
  }

  batch.update(doc(db, 'public_profiles', userId), publicPatch);
  restOps.push({
    type: 'update',
    path: `public_profiles/${userId}`,
    data: restPublicData,
    serverTimestampFields: publicServerTsFields,
  });

  if (updates.email !== undefined) {
    const privPatch: Record<string, any> = { updatedAt: serverTimestamp() };
    const restPrivData: Record<string, unknown> = {};
    const emailVal = sanitizeOptionalStr(updates.email, FIREBASE_CONSTRAINTS.MAX_EMAIL);
    privPatch.email = emailVal;
    restPrivData.email = emailVal;
    batch.update(doc(db, 'users', userId, 'private', 'info'), privPatch);
    restOps.push({
      type: 'update',
      path: `users/${userId}/private/info`,
      data: restPrivData,
      serverTimestampFields: ['updatedAt'],
    });
  }

  const repairPublicProfileAndRetry = async (origErr: unknown): Promise<boolean> => {
    const code = String((origErr as any)?.code || '').toLowerCase();
    const msg = String((origErr as any)?.message || origErr || '').toLowerCase();
    const isNotFound = code.includes('not-found') || msg.includes('no document to update') || msg.includes('not found');
    const isPermDenied = isPermissionDeniedError(origErr);
    if (!isNotFound && !isPermDenied) return false;

    const existingPub = await getDocDataFromServerWithRestFallback(path, 'public_profiles', userId).catch(
      () => ({ exists: false, data: undefined as Record<string, any> | undefined })
    );
    const ex = existingPub.data || {};
    const allowedKeys = new Set([
      'id',
      'username',
      'displayName',
      'avatarUrl',
      'bio',
      'gender',
      'country',
      'isOnline',
      'isPublic',
      'isVerified',
      'isPrivate',
      'bubbleStyle',
      'lastSeen',
      'createdAt',
      'updatedAt',
    ]);
    const requiredKeys = ['id', 'username', 'displayName', 'isOnline', 'isPublic', 'lastSeen', 'createdAt', 'updatedAt'];
    const exKeys = Object.keys(ex);
    const hasInvalidSchema =
      !existingPub.exists ||
      ex.id !== userId ||
      ex.isPublic !== true ||
      exKeys.some((k) => !allowedKeys.has(k)) ||
      requiredKeys.some((k) => !(k in ex) || ex[k] === undefined || ex[k] === null);

    if (existingPub.exists && !hasInvalidSchema) {
      return false;
    }
    if (existingPub.exists && parseBooleanFlag(ex.isVerified)) {
      return false;
    }

    const rawUname = sanitizeUsername(
      updates.username ?? (typeof ex.username === 'string' ? ex.username : currentProfile?.username) ?? ''
    );
    const safeUsername = FIREBASE_CONSTRAINTS.USERNAME_REGEX.test(rawUname)
      ? rawUname
      : `user_${userId.slice(0, 8).toLowerCase().replace(/[^a-z0-9_]/g, '') || 'member'}`;
    const safeDisplayName =
      sanitizeStr(
        updates.display_name ?? ex.displayName ?? currentProfile?.display_name ?? safeUsername,
        FIREBASE_CONSTRAINTS.MAX_DISPLAY_NAME
      ) || safeUsername;
    const safeAvatar = sanitizeOptionalStr(
      updates.avatar_url !== undefined ? updates.avatar_url : ex.avatarUrl ?? currentProfile?.avatar_url,
      FIREBASE_CONSTRAINTS.MAX_AVATAR_URL
    );
    const safeBio = sanitizeOptionalStr(
      updates.bio !== undefined ? updates.bio : ex.bio ?? currentProfile?.bio,
      FIREBASE_CONSTRAINTS.MAX_BIO
    );
    const safeGender = sanitizeOptionalStr(
      updates.gender !== undefined ? updates.gender : ex.gender ?? currentProfile?.gender,
      FIREBASE_CONSTRAINTS.MAX_GENDER
    );
    const safeCountry = sanitizeOptionalStr(
      updates.country !== undefined ? updates.country : ex.country ?? currentProfile?.country,
      FIREBASE_CONSTRAINTS.MAX_COUNTRY
    );
    const safeBubble = isValidBubbleId(ex.bubbleStyle ?? currentProfile?.bubble_style)
      ? (ex.bubbleStyle ?? currentProfile?.bubble_style)
      : 'default';
    const nextIsPrivate =
      updates.is_private !== undefined
        ? Boolean(updates.is_private)
        : parseBooleanFlag(ex.isPrivate ?? currentProfile?.is_private ?? false);

    if (existingPub.exists) {
      await deleteDoc(doc(db, 'public_profiles', userId)).catch(() => {});
    }
    await setDoc(doc(db, 'public_profiles', userId), {
      id: userId,
      username: safeUsername,
      displayName: safeDisplayName,
      avatarUrl: safeAvatar,
      bio: safeBio,
      gender: safeGender,
      country: safeCountry,
      isPrivate: nextIsPrivate,
      bubbleStyle: safeBubble,
      isOnline: updates.is_online !== undefined ? Boolean(updates.is_online) : parseBooleanFlag(ex.isOnline ?? true),
      isPublic: true,
      lastSeen: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  };

  try {
    await withFirestoreTimeout(batch.commit(), 5500);
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites(restOps);
      } catch (restErr) {
        const repaired = await repairPublicProfileAndRetry(restErr).catch(() => false);
        if (!repaired) {
          handleFirestoreError(restErr, OperationType.UPDATE, path);
        }
      }
    } else {
      const repaired = await repairPublicProfileAndRetry(err).catch(() => false);
      if (!repaired) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  }

  const refreshed = await fetchPublicProfileFs(userId);
  if (!refreshed) {
    throw new Error('Failed to reload updated profile.');
  }
  if (committedNewUsername && refreshed.username !== committedNewUsername) {
    return {
      ...refreshed,
      username: committedNewUsername,
    };
  }
  return refreshed;
}

export async function claimAndSavePrivatePhoneAgeFs(
  userId: string,
  params: {
    phoneNumber: string;
    phoneHash?: string | null;
    age: number;
    previousPhoneHash?: string | null;
    email?: string | null;
  }
): Promise<void> {
  if (!userId || !isValidFirestoreId(userId)) return;
  const path = `users/${userId}/private/info`;
  const cleanPhone = sanitizeOptionalStr(params.phoneNumber, 32);
  const cleanPhoneHash = sanitizeOptionalStr(params.phoneHash, 128);
  const validAge =
    Number.isInteger(params.age) && params.age >= 18 && params.age <= 120 ? params.age : null;

  const existingPrivateRes = await getDocDataWithRestFallback(
    path,
    'users',
    userId,
    'private',
    'info'
  ).catch(() => ({ exists: false }) as { exists: boolean; data?: Record<string, any> });

  const oldHash = sanitizeOptionalStr(
    params.previousPhoneHash || existingPrivateRes.data?.phoneHash || null,
    128
  );

  const [newClaimRes, oldClaimRes] = await Promise.all([
    cleanPhoneHash
      ? getDocDataWithRestFallback(`phone_claims/${cleanPhoneHash}`, 'phone_claims', cleanPhoneHash).catch(
          () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
        )
      : Promise.resolve({ exists: false } as { exists: boolean; data?: Record<string, any> }),
    oldHash && cleanPhoneHash && oldHash !== cleanPhoneHash
      ? getDocDataWithRestFallback(`phone_claims/${oldHash}`, 'phone_claims', oldHash).catch(
          () => ({ exists: false }) as { exists: boolean; data?: Record<string, any> }
        )
      : Promise.resolve({ exists: false } as { exists: boolean; data?: Record<string, any> }),
  ]);

  if (cleanPhoneHash && newClaimRes.exists && newClaimRes.data?.uid !== userId) {
    throw new Error('This phone number is already registered with another LiveConnect account.');
  }

  const batch = writeBatch(db);
  const restOps: RestWriteOperation[] = [];

  if (oldHash && cleanPhoneHash && oldHash !== cleanPhoneHash && oldClaimRes.exists && oldClaimRes.data?.uid === userId) {
    batch.delete(doc(db, 'phone_claims', oldHash));
    restOps.push({
      type: 'delete',
      path: `phone_claims/${oldHash}`,
    });
  }

  if (cleanPhoneHash && !newClaimRes.exists) {
    batch.set(doc(db, 'phone_claims', cleanPhoneHash), {
      uid: userId,
      phoneHash: cleanPhoneHash,
      createdAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `phone_claims/${cleanPhoneHash}`,
      data: {
        uid: userId,
        phoneHash: cleanPhoneHash,
      },
      serverTimestampFields: ['createdAt'],
    });
  }

  if (existingPrivateRes.exists) {
    const privPatch: Record<string, any> = {
      phoneNumber: cleanPhone,
      updatedAt: serverTimestamp(),
    };
    const restPrivData: Record<string, unknown> = { phoneNumber: cleanPhone };
    if (cleanPhoneHash) {
      privPatch.phoneHash = cleanPhoneHash;
      restPrivData.phoneHash = cleanPhoneHash;
    }
    if (validAge !== null) {
      privPatch.age = validAge;
      restPrivData.age = validAge;
    }
    batch.update(doc(db, 'users', userId, 'private', 'info'), privPatch);
    restOps.push({
      type: 'update',
      path,
      data: restPrivData,
      serverTimestampFields: ['updatedAt'],
    });
  } else {
    const cleanEmail = sanitizeOptionalStr(params.email, FIREBASE_CONSTRAINTS.MAX_EMAIL);
    const privDoc: Record<string, any> = {
      id: userId,
      email: cleanEmail,
      phoneNumber: cleanPhone,
      role: 'user',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const restPrivDoc: Record<string, unknown> = {
      id: userId,
      email: cleanEmail,
      phoneNumber: cleanPhone,
      role: 'user',
    };
    if (cleanPhoneHash) {
      privDoc.phoneHash = cleanPhoneHash;
      restPrivDoc.phoneHash = cleanPhoneHash;
    }
    if (validAge !== null) {
      privDoc.age = validAge;
      restPrivDoc.age = validAge;
    }
    batch.set(doc(db, 'users', userId, 'private', 'info'), privDoc);
    restOps.push({
      type: 'set',
      path,
      data: restPrivDoc,
      serverTimestampFields: ['createdAt', 'updatedAt'],
    });
  }

  try {
    await batch.commit();
  } catch (err: any) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites(restOps);
      } catch (restErr: any) {
        if (String(restErr?.code || '').includes('permission-denied') && cleanPhoneHash) {
          throw new Error('This phone number is already registered with another LiveConnect account.');
        }
        handleFirestoreError(restErr, OperationType.WRITE, path);
      }
    } else {
      if (String(err?.code || '').includes('permission-denied') && cleanPhoneHash) {
        const recheck = await checkPhoneClaimAvailabilityFs(cleanPhoneHash, userId).catch(() => ({ available: true }));
        if (!recheck.available) {
          throw new Error('This phone number is already registered with another LiveConnect account.');
        }
      }
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }
}

export async function fetchBlockedUserIdsFs(userId: string): Promise<{
  blockedByMe: Set<string>;
  blockedByThem: Set<string>;
  allBlocked: Set<string>;
}> {
  const blockedByMe = new Set<string>();
  const blockedByThem = new Set<string>();
  if (!userId || !isValidFirestoreId(userId)) {
    return { blockedByMe, blockedByThem, allBlocked: new Set() };
  }

  try {
    const [byMeSnap, byThemSnap] = await Promise.all([
      getDocs(query(collection(db, 'blocks'), where('blockerId', '==', userId))),
      getDocs(query(collection(db, 'blocks'), where('blockedId', '==', userId))),
    ]);

    byMeSnap.forEach((docSnap) => {
      const targetId = docSnap.data()?.blockedId;
      if (targetId) blockedByMe.add(targetId);
    });
    byThemSnap.forEach((docSnap) => {
      const blockerId = docSnap.data()?.blockerId;
      if (blockerId) blockedByThem.add(blockerId);
    });
  } catch {
    // Non-fatal fallback: client hook listener still maintains real-time sets
  }

  return {
    blockedByMe,
    blockedByThem,
    allBlocked: new Set([...blockedByMe, ...blockedByThem]),
  };
}

export async function searchPublicProfilesFs(queryText: string, currentUserId: string): Promise<Profile[]> {
  const clean = queryText.trim().replace(/^@/, '').toLowerCase();
  const path = 'public_profiles';
  try {
    const [snap, { allBlocked }] = await Promise.all([
      getDocs(query(collection(db, 'public_profiles'), where('isPublic', '==', true), limit(100))),
      fetchBlockedUserIdsFs(currentUserId),
    ]);
    const results: Profile[] = [];
    snap.forEach((docSnap) => {
      const p = publicProfileDocToProfile(docSnap.data(), docSnap.id);
      if (p.id === currentUserId || allBlocked.has(p.id)) return;
      if (!clean) {
        results.push(p);
        return;
      }
      const matchUsername = p.username.toLowerCase().includes(clean);
      const matchDisplay = p.display_name.toLowerCase().includes(clean);
      const matchId = p.id.toLowerCase().includes(clean);
      if (matchUsername || matchDisplay || matchId) {
        results.push(p);
      }
    });
    return results;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// ============================================================================
// SOCIAL RELATIONS (FOLLOWS & BLOCKS)
// ============================================================================

async function deleteDocWithRestFallback(docPath: string, ...pathSegments: [string, ...string[]]): Promise<void> {
  try {
    await withFirestoreTimeout(deleteDoc(doc(db, ...pathSegments)), 6000);
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites([{ type: 'delete', path: docPath }]).catch(() => {});
    }
  }
}

async function sweepStrayFollowRequestsForPairFs(requesterId: string, targetUserId: string): Promise<void> {
  const canonicalId = `${requesterId}_${targetUserId}`;
  try {
    const snap = await withFirestoreTimeout(
      getDocs(query(collection(db, 'follow_requests'), where('requesterId', '==', requesterId))),
      4000
    );
    const matches = snap.docs.filter((d) => d.data()?.targetId === targetUserId || d.id === canonicalId);
    if (matches.length > 0) {
      await Promise.all(matches.map((d) => deleteDoc(d.ref).catch(() => {})));
    }
  } catch {
    // Best-effort cleanup
  }
}

export async function fetchTargetAccountPrivacyFs(
  targetUserId: string
): Promise<{ exists: boolean; isPrivate: boolean; profile: Profile | null }> {
  if (!targetUserId || !isValidFirestoreId(targetUserId)) {
    return { exists: false, isPrivate: false, profile: null };
  }
  const snap = await getDocDataFromServerWithRestFallback(
    `public_profiles/${targetUserId}`,
    'public_profiles',
    targetUserId
  ).catch(() => ({ exists: false, data: undefined as Record<string, any> | undefined }));

  if (!snap.exists || !snap.data) {
    return { exists: false, isPrivate: false, profile: null };
  }
  const isPrivate = parseBooleanFlag(snap.data.isPrivate ?? snap.data.is_private);
  return {
    exists: true,
    isPrivate,
    profile: publicProfileDocToProfile(snap.data, targetUserId),
  };
}

export interface PublicFollowGraphSnapshot {
  followingByUser: Record<string, string[]>;
  followersByUser: Record<string, string[]>;
  counts: Record<string, { followers: number; following: number }>;
}

let cachedPublicFollowGraph: { at: number; graph: PublicFollowGraphSnapshot } | null = null;
let inFlightPublicFollowGraph: Promise<PublicFollowGraphSnapshot | null> | null = null;

export function invalidatePublicFollowGraphCache(): void {
  cachedPublicFollowGraph = null;
}

export async function fetchPublicFollowGraphFs(forceRefresh = false): Promise<PublicFollowGraphSnapshot | null> {
  if (!auth.currentUser) return null;
  if (!forceRefresh && cachedPublicFollowGraph && Date.now() - cachedPublicFollowGraph.at < 10_000) {
    return cachedPublicFollowGraph.graph;
  }
  if (!forceRefresh && inFlightPublicFollowGraph) {
    return inFlightPublicFollowGraph;
  }

  const job = (async (): Promise<PublicFollowGraphSnapshot | null> => {
    try {
      const q = query(collection(db, 'follows'), where('isPublic', '==', true), limit(1000));
      const snap = forceRefresh
        ? await withFirestoreTimeout(getDocsFromServer(q), 6000).catch(() =>
            withFirestoreTimeout(getDocs(q), 4000)
          )
        : await withFirestoreTimeout(getDocs(q), 5000).catch(() =>
            withFirestoreTimeout(getDocsFromServer(q), 6000)
          );

      const followingMap = new Map<string, Set<string>>();
      const followersMap = new Map<string, Set<string>>();

      snap.forEach((d) => {
        const data = d.data() || {};
        const followerId = String(data.followerId || '');
        const followingId = String(data.followingId || '');
        if (!followerId || !followingId || followerId === followingId) return;

        let fg = followingMap.get(followerId);
        if (!fg) {
          fg = new Set<string>();
          followingMap.set(followerId, fg);
        }
        fg.add(followingId);

        let fl = followersMap.get(followingId);
        if (!fl) {
          fl = new Set<string>();
          followersMap.set(followingId, fl);
        }
        fl.add(followerId);
      });

      const followingByUser: Record<string, string[]> = {};
      const followersByUser: Record<string, string[]> = {};
      const counts: Record<string, { followers: number; following: number }> = {};

      followingMap.forEach((set, uId) => {
        const arr = Array.from(set);
        followingByUser[uId] = arr;
        if (!counts[uId]) counts[uId] = { followers: 0, following: 0 };
        counts[uId].following = arr.length;
      });
      followersMap.forEach((set, uId) => {
        const arr = Array.from(set);
        followersByUser[uId] = arr;
        if (!counts[uId]) counts[uId] = { followers: 0, following: 0 };
        counts[uId].followers = arr.length;
      });

      const graph: PublicFollowGraphSnapshot = { followingByUser, followersByUser, counts };
      cachedPublicFollowGraph = { at: Date.now(), graph };
      return graph;
    } catch {
      return cachedPublicFollowGraph?.graph || null;
    } finally {
      inFlightPublicFollowGraph = null;
    }
  })();

  inFlightPublicFollowGraph = job;
  return job;
}

export async function fetchUserFollowsDirectFs(
  userId: string
): Promise<{ followingIds: string[]; followerIds: string[] } | null> {
  if (!userId || !isValidFirestoreId(userId) || !auth.currentUser) return null;
  try {
    const qFollowing = query(collection(db, 'follows'), where('followerId', '==', userId), limit(500));
    const qFollowers = query(collection(db, 'follows'), where('followingId', '==', userId), limit(500));
    const [snapFollowing, snapFollowers] = await Promise.all([
      withFirestoreTimeout(getDocsFromServer(qFollowing), 6000).catch(() =>
        withFirestoreTimeout(getDocs(qFollowing), 4000)
      ),
      withFirestoreTimeout(getDocsFromServer(qFollowers), 6000).catch(() =>
        withFirestoreTimeout(getDocs(qFollowers), 4000)
      ),
    ]);

    const followingSet = new Set<string>();
    snapFollowing.forEach((d) => {
      const fid = d.data()?.followingId;
      if (fid && fid !== userId) followingSet.add(fid);
    });
    const followerSet = new Set<string>();
    snapFollowers.forEach((d) => {
      const fid = d.data()?.followerId;
      if (fid && fid !== userId) followerSet.add(fid);
    });
    return {
      followingIds: Array.from(followingSet),
      followerIds: Array.from(followerSet),
    };
  } catch {
    return null;
  }
}

export async function fetchRelationStatusFs(userId: string, targetUserId: string): Promise<UserRelationStatus> {
  if (!userId || !targetUserId || userId === targetUserId) {
    return {
      isFollowing: false,
      isFollowedBy: false,
      isMutual: false,
      isRequested: false,
      isBlockedByMe: false,
      isBlockedByThem: false,
      isBlocked: false,
      followersCount: 0,
      followingCount: 0,
    };
  }

  const forwardId = `${userId}_${targetUserId}`;
  const reverseId = `${targetUserId}_${userId}`;

  try {
    const [f1, f2, b1, b2, fr, targetPrivacy] = await Promise.all([
      getDocDataFromServerWithRestFallback(`follows/${forwardId}`, 'follows', forwardId).catch(() => ({ exists: false })),
      getDocDataFromServerWithRestFallback(`follows/${reverseId}`, 'follows', reverseId).catch(() => ({ exists: false })),
      getDocDataFromServerWithRestFallback(`blocks/${forwardId}`, 'blocks', forwardId).catch(() => ({ exists: false })),
      getDocDataFromServerWithRestFallback(`blocks/${reverseId}`, 'blocks', reverseId).catch(() => ({ exists: false })),
      getDocDataFromServerWithRestFallback(`follow_requests/${forwardId}`, 'follow_requests', forwardId).catch(() => ({ exists: false })),
      fetchTargetAccountPrivacyFs(targetUserId).catch(() => ({ exists: false, isPrivate: false, profile: null })),
    ]);

    const isBlockedByMe = Boolean(b1?.exists);
    const isBlockedByThem = Boolean(b2?.exists);
    const isBlocked = isBlockedByMe || isBlockedByThem;
    const isFollowing = !isBlocked && Boolean(f1?.exists);
    const isFollowedBy = !isBlocked && Boolean(f2?.exists);

    // Self-heal: public accounts NEVER have active pending follow requests
    const isTargetKnownPublic = targetPrivacy.exists && !targetPrivacy.isPrivate;
    let isRequested = !isBlocked && !isFollowing && Boolean(fr?.exists);
    if (fr?.exists && (isBlocked || isFollowing || isTargetKnownPublic)) {
      isRequested = false;
      void deleteDocWithRestFallback(`follow_requests/${forwardId}`, 'follow_requests', forwardId);
    }

    return {
      isFollowing,
      isFollowedBy,
      isMutual: isFollowing && isFollowedBy,
      isRequested,
      isBlockedByMe,
      isBlockedByThem,
      isBlocked,
      followersCount: 0,
      followingCount: 0,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `follows/${forwardId}`);
  }
}

export async function followUserFs(
  userId: string,
  targetUserId: string,
  userMeta?: Profile | null,
  targetMeta?: Profile | null
): Promise<{
  requested: boolean;
  isFollowing: boolean;
  isFollowedBy: boolean;
  isMutual: boolean;
  conversationId?: string | null;
  conversation?: Conversation | null;
}> {
  if (!userId || !targetUserId || userId === targetUserId) {
    throw new Error('You cannot follow yourself.');
  }
  if (!isValidFirestoreId(userId) || !isValidFirestoreId(targetUserId)) {
    throw new Error('Invalid user identifier.');
  }

  await ensureSelfPublicProfileDocFs(userId, userMeta);

  const forwardId = `${userId}_${targetUserId}`;
  const reverseId = `${targetUserId}_${userId}`;
  const followPath = `follows/${forwardId}`;
  const reqPath = `follow_requests/${forwardId}`;

  // Fetch live blocks, follow docs, and authoritative target public_profiles privacy from server
  const [b1, b2, f1, f2, fr, targetPrivacy] = await Promise.all([
    getDocDataFromServerWithRestFallback(`blocks/${forwardId}`, 'blocks', forwardId).catch(() => ({ exists: false })),
    getDocDataFromServerWithRestFallback(`blocks/${reverseId}`, 'blocks', reverseId).catch(() => ({ exists: false })),
    getDocDataFromServerWithRestFallback(followPath, 'follows', forwardId).catch(() => ({ exists: false })),
    getDocDataFromServerWithRestFallback(`follows/${reverseId}`, 'follows', reverseId).catch(() => ({ exists: false })),
    getDocDataFromServerWithRestFallback(reqPath, 'follow_requests', forwardId).catch(() => ({ exists: false })),
    fetchTargetAccountPrivacyFs(targetUserId),
  ]);

  if (b1?.exists || b2?.exists) {
    throw new Error('Cannot follow this user.');
  }

  const alreadyFollowing = Boolean(f1?.exists);
  const isFollowedBy = Boolean(f2?.exists);

  if (!targetPrivacy.exists && !alreadyFollowing) {
    const missingErr = new Error('This profile is unavailable.') as Error & { code?: string };
    missingErr.code = 'target-profile-missing';
    throw missingErr;
  }

  // Strictly determined from live server public_profiles doc (NEVER from stale targetMeta stub)
  const isTargetPrivate = targetPrivacy.isPrivate;
  const liveTargetProfile = targetPrivacy.profile || targetMeta || null;
  const actorName = userMeta?.display_name || userMeta?.username || 'Someone';

  // Helper: create pending request ONLY when target is confirmed PRIVATE
  const createPrivateFollowRequest = async () => {
    if (fr?.exists) {
      return {
        requested: true,
        isFollowing: false,
        isFollowedBy,
        isMutual: false,
        conversationId: null,
        conversation: null,
      };
    }

    const reqPayload = {
      id: forwardId,
      requesterId: userId,
      targetId: targetUserId,
      status: 'pending',
      requesterDisplayName: sanitizeOptionalStr(userMeta?.display_name, 80),
      requesterUsername: sanitizeOptionalStr(userMeta?.username, 32),
      requesterAvatarUrl: sanitizeOptionalStr(userMeta?.avatar_url, 1024),
    };

    try {
      await withFirestoreTimeout(
        setDoc(doc(db, 'follow_requests', forwardId), {
          ...reqPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        6000
      );
    } catch (writeErr) {
      if (isOfflineOrUnavailableError(writeErr)) {
        await restCommitWrites([
          {
            type: 'set',
            path: reqPath,
            data: reqPayload,
            serverTimestampFields: ['createdAt', 'updatedAt'],
          },
        ]).catch((restErr) => {
          handleFirestoreError(restErr, OperationType.CREATE, reqPath);
        });
      } else {
        const existingReq = await getDocDataFromServerWithRestFallback(reqPath, 'follow_requests', forwardId).catch(
          () => ({ exists: false })
        );
        if (!existingReq.exists) {
          handleFirestoreError(writeErr, OperationType.CREATE, reqPath);
        }
      }
    }

    const notifId = `nf_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
    await setDoc(doc(db, 'users', targetUserId, 'notifications', notifId), {
      id: notifId,
      userId: targetUserId,
      actorId: userId,
      actorDisplayName: sanitizeOptionalStr(userMeta?.display_name, 80),
      actorUsername: sanitizeOptionalStr(userMeta?.username, 32),
      actorAvatarUrl: sanitizeOptionalStr(userMeta?.avatar_url, 1024),
      type: 'follow_request',
      title: 'Follow Request',
      message: `${actorName} wants to follow you.`,
      referenceId: userId,
      isRead: false,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    return {
      requested: true,
      isFollowing: false,
      isFollowedBy,
      isMutual: false,
      conversationId: null,
      conversation: null,
    };
  };

  // Private account & not already following -> send follow request
  if (isTargetPrivate && !alreadyFollowing) {
    return await createPrivateFollowRequest();
  }

  // Public account (or already following): direct follow and clean up any stale request
  try {
    if (!alreadyFollowing) {
      invalidatePublicFollowGraphCache();
      const followData = {
        id: forwardId,
        followerId: userId,
        followingId: targetUserId,
        isPublic: true,
      };
      try {
        await withFirestoreTimeout(
          setDoc(doc(db, 'follows', forwardId), {
            ...followData,
            createdAt: serverTimestamp(),
          }),
          6000
        );
      } catch (writeErr) {
        if (isOfflineOrUnavailableError(writeErr)) {
          await restCommitWrites([
            {
              type: 'set',
              path: followPath,
              data: followData,
              serverTimestampFields: ['createdAt'],
            },
          ]).catch(async (restErr) => {
            if (isPermissionDeniedError(restErr)) {
              const recheck = await fetchTargetAccountPrivacyFs(targetUserId).catch(() => null);
              if (recheck?.exists && recheck.isPrivate) {
                throw Object.assign(new Error('__TARGET_BECAME_PRIVATE__'), { isPrivateSwitch: true });
              }
            }
            throw restErr;
          });
        } else if (isPermissionDeniedError(writeErr)) {
          const existingFollow = await getDocDataFromServerWithRestFallback(followPath, 'follows', forwardId).catch(
            () => ({ exists: false })
          );
          if (!existingFollow.exists) {
            const recheck = await fetchTargetAccountPrivacyFs(targetUserId).catch(() => null);
            if (recheck?.exists && recheck.isPrivate) {
              return await createPrivateFollowRequest();
            }
            throw writeErr;
          }
        } else {
          throw writeErr;
        }
      }
    }

    // Remove any stale follow_requests doc if this target was previously private
    if (fr?.exists) {
      await deleteDocWithRestFallback(reqPath, 'follow_requests', forwardId);
    }
    void sweepStrayFollowRequestsForPairFs(userId, targetUserId);

    const notifId = `nf_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
    const notifType = isFollowedBy ? 'follow_back' : 'follow';
    await setDoc(doc(db, 'users', targetUserId, 'notifications', notifId), {
      id: notifId,
      userId: targetUserId,
      actorId: userId,
      actorDisplayName: sanitizeOptionalStr(userMeta?.display_name, 80),
      actorUsername: sanitizeOptionalStr(userMeta?.username, 32),
      actorAvatarUrl: sanitizeOptionalStr(userMeta?.avatar_url, 1024),
      type: notifType,
      title: isFollowedBy ? 'Mutual Follow!' : 'New Follower',
      message: isFollowedBy
        ? `${actorName} followed you back! You can now message and call each other.`
        : `${actorName} started following you.`,
      referenceId: userId,
      isRead: false,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    let autoConv: Conversation | null = null;
    let convId: string | null = null;
    if (isFollowedBy) {
      convId = getDeterministicDirectConvId(userId, targetUserId);
      const nowIso = new Date().toISOString();
      const myProf: Profile =
        userMeta ||
        (await fetchPublicProfileFs(userId).catch(() => null)) || {
          id: userId,
          username: 'user',
          display_name: 'User',
          avatar_url: null,
          bio: null,
          is_online: true,
          last_seen: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
        };
      const peerProf: Profile =
        liveTargetProfile ||
        (await fetchPublicProfileFs(targetUserId, userId).catch(() => null)) || {
          id: targetUserId,
          username: 'user',
          display_name: 'User',
          avatar_url: null,
          bio: null,
          is_online: false,
          last_seen: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
        };
      autoConv = await createOrGetDirectConversationFs(convId, myProf, peerProf).catch(() => null);
    }

    return {
      requested: false,
      isFollowing: true,
      isFollowedBy,
      isMutual: isFollowedBy,
      conversationId: autoConv?.id || convId,
      conversation: autoConv,
    };
  } catch (err: any) {
    if (err?.isPrivateSwitch) {
      return await createPrivateFollowRequest();
    }
    handleFirestoreError(err, OperationType.CREATE, followPath);
  }
}

export async function cancelFollowRequestFs(requesterId: string, targetUserId: string): Promise<void> {
  if (!requesterId || !targetUserId) return;
  const reqId = `${requesterId}_${targetUserId}`;
  const reqPath = `follow_requests/${reqId}`;

  try {
    await withFirestoreTimeout(deleteDoc(doc(db, 'follow_requests', reqId)), 6000);
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites([{ type: 'delete', path: reqPath }]).catch(() => {});
    } else {
      const existing = await getDocDataFromServerWithRestFallback(reqPath, 'follow_requests', reqId).catch(() => ({
        exists: false,
      }));
      if (existing.exists) {
        handleFirestoreError(err, OperationType.DELETE, reqPath);
      }
    }
  }

  await sweepStrayFollowRequestsForPairFs(requesterId, targetUserId);
}

export async function respondFollowRequestFs(
  targetId: string,
  requesterId: string,
  action: 'accept' | 'reject',
  targetProfile?: Profile | null,
  requesterProfile?: Profile | null
): Promise<{
  isMutual: boolean;
  conversationId: string | null;
  conversation: Conversation | null;
}> {
  const reqId = `${requesterId}_${targetId}`;
  const reqPath = `follow_requests/${reqId}`;
  const followPath = `follows/${reqId}`;

  if (action === 'reject') {
    await deleteDocWithRestFallback(reqPath, 'follow_requests', reqId);
    return { isMutual: false, conversationId: null, conversation: null };
  }

  const existingFollow = await getDocDataFromServerWithRestFallback(followPath, 'follows', reqId).catch(() => ({
    exists: false,
  }));

  if (existingFollow.exists) {
    await deleteDocWithRestFallback(reqPath, 'follow_requests', reqId);
  } else {
    invalidatePublicFollowGraphCache();
    const batch = writeBatch(db);
    batch.set(doc(db, 'follows', reqId), {
      id: reqId,
      followerId: requesterId,
      followingId: targetId,
      isPublic: true,
      createdAt: serverTimestamp(),
    });
    batch.delete(doc(db, 'follow_requests', reqId));
    try {
      await withFirestoreTimeout(batch.commit(), 6000);
    } catch (err) {
      if (isOfflineOrUnavailableError(err)) {
        await restCommitWrites([
          {
            type: 'set',
            path: followPath,
            data: {
              id: reqId,
              followerId: requesterId,
              followingId: targetId,
              isPublic: true,
            },
            serverTimestampFields: ['createdAt'],
          },
          {
            type: 'delete',
            path: reqPath,
          },
        ]);
      } else {
        handleFirestoreError(err, OperationType.WRITE, followPath);
      }
    }
  }

  const reverseRes = await getDocDataFromServerWithRestFallback(
    `follows/${targetId}_${requesterId}`,
    'follows',
    `${targetId}_${requesterId}`
  ).catch(() => ({ exists: false }));
  const isMutual = Boolean(reverseRes.exists);

  const actorName = targetProfile?.display_name || targetProfile?.username || 'Someone';
  const notifId = `nf_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
  await setDoc(doc(db, 'users', requesterId, 'notifications', notifId), {
    id: notifId,
    userId: requesterId,
    actorId: targetId,
    actorDisplayName: sanitizeOptionalStr(targetProfile?.display_name, 80),
    actorUsername: sanitizeOptionalStr(targetProfile?.username, 32),
    actorAvatarUrl: sanitizeOptionalStr(targetProfile?.avatar_url, 1024),
    type: 'follow_request_accepted',
    title: 'Follow Request Accepted',
    message: `${actorName} accepted your follow request.`,
    referenceId: targetId,
    isRead: false,
    createdAt: serverTimestamp(),
  }).catch(() => {});

  let convId: string | null = null;
  let autoConv: Conversation | null = null;
  if (isMutual) {
    convId = getDeterministicDirectConvId(targetId, requesterId);
    const nowIso = new Date().toISOString();
    const myProf: Profile =
      targetProfile ||
      (await fetchPublicProfileFs(targetId).catch(() => null)) || {
        id: targetId,
        username: 'user',
        display_name: 'User',
        avatar_url: null,
        bio: null,
        is_online: true,
        last_seen: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      };
    const peerProf: Profile =
      requesterProfile ||
      (await fetchPublicProfileFs(requesterId, targetId).catch(() => null)) || {
        id: requesterId,
        username: 'user',
        display_name: 'User',
        avatar_url: null,
        bio: null,
        is_online: false,
        last_seen: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      };
    autoConv = await createOrGetDirectConversationFs(convId, myProf, peerProf).catch(() => null);
  }

  return {
    isMutual,
    conversationId: autoConv?.id || convId,
    conversation: autoConv,
  };
}

export async function autoAcceptAllFollowRequestsFs(
  targetId: string,
  targetProfile?: Profile | null
): Promise<void> {
  if (!targetId || !isValidFirestoreId(targetId)) return;
  try {
    const q = query(collection(db, 'follow_requests'), where('targetId', '==', targetId));
    const snap = await withFirestoreTimeout(getDocsFromServer(q), 6000).catch(() =>
      withFirestoreTimeout(getDocs(q), 4000)
    );
    const pendingDocs = snap.docs.filter((d) => (d.data()?.status ?? 'pending') === 'pending');
    if (pendingDocs.length === 0) return;

    await Promise.all(
      pendingDocs.map((d) => {
        const reqId = d.data()?.requesterId || String(d.id).split('_')[0];
        if (!reqId || reqId === targetId) return Promise.resolve();
        return respondFollowRequestFs(targetId, reqId, 'accept', targetProfile).catch(() => {});
      })
    );
  } catch {
    // Non-fatal
  }
}

export async function unfollowUserFs(userId: string, targetUserId: string): Promise<void> {
  if (!userId || !targetUserId) return;
  invalidatePublicFollowGraphCache();
  const followId = `${userId}_${targetUserId}`;
  const followPath = `follows/${followId}`;
  const reqPath = `follow_requests/${followId}`;

  try {
    await Promise.all([
      withFirestoreTimeout(deleteDoc(doc(db, 'follows', followId)), 6000),
      withFirestoreTimeout(deleteDoc(doc(db, 'follow_requests', followId)), 6000).catch(() => {}),
    ]);
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites([
        { type: 'delete', path: followPath },
        { type: 'delete', path: reqPath },
      ]);
    } else {
      const existing = await getDocDataFromServerWithRestFallback(followPath, 'follows', followId).catch(() => ({
        exists: true,
      }));
      if (existing.exists) {
        handleFirestoreError(err, OperationType.DELETE, followPath);
      }
    }
  }

  try {
    const [extraFollowsSnap, extraReqSnap] = await Promise.all([
      withFirestoreTimeout(
        getDocs(query(collection(db, 'follows'), where('followerId', '==', userId))),
        4000
      ).catch(() => null),
      withFirestoreTimeout(
        getDocs(query(collection(db, 'follow_requests'), where('requesterId', '==', userId))),
        4000
      ).catch(() => null),
    ]);

    const extraDeletes: Promise<void>[] = [];
    extraFollowsSnap?.docs.forEach((d) => {
      if (d.id !== followId && d.data()?.followingId === targetUserId) {
        extraDeletes.push(deleteDoc(d.ref).catch(() => {}));
      }
    });
    extraReqSnap?.docs.forEach((d) => {
      if (d.id !== followId && d.data()?.targetId === targetUserId) {
        extraDeletes.push(deleteDoc(d.ref).catch(() => {}));
      }
    });
    if (extraDeletes.length > 0) {
      await Promise.all(extraDeletes);
    }
  } catch {
    // Best-effort sweep
  }
}

export async function blockUserFs(
  userId: string,
  targetUserId: string
): Promise<void> {
  if (!userId || !targetUserId || userId === targetUserId) {
    throw new Error('You cannot block yourself.');
  }
  const blockId = `${userId}_${targetUserId}`;
  const path = `blocks/${blockId}`;

  try {
    const batch = writeBatch(db);
    // Deterministic document ID {blockerId}_{blockedId} prevents duplicate entries
    batch.set(doc(db, 'blocks', blockId), {
      id: blockId,
      blockerId: userId,
      blockedId: targetUserId,
      createdAt: serverTimestamp(),
    });
    // Atomically remove both follow directions and any pending follow requests between A and B without notifying B
    batch.delete(doc(db, 'follows', `${userId}_${targetUserId}`));
    batch.delete(doc(db, 'follows', `${targetUserId}_${userId}`));
    batch.delete(doc(db, 'follow_requests', `${userId}_${targetUserId}`));
    batch.delete(doc(db, 'follow_requests', `${targetUserId}_${userId}`));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function unblockUserFs(userId: string, targetUserId: string): Promise<void> {
  if (!userId || !targetUserId || userId === targetUserId) return;
  const blockId = `${userId}_${targetUserId}`;
  const path = `blocks/${blockId}`;
  try {
    // Only deletes the block entry; old follow connections are never restored
    await deleteDoc(doc(db, 'blocks', blockId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ============================================================================
// CONVERSATIONS
// ============================================================================

async function upsertPeerInboxOnMessage(
  peerId: string,
  convId: string,
  senderId: string,
  lastMessageId: string,
  lastMessageContent: string,
  inboxCreateExtras: {
    otherMemberId?: string;
    otherDisplayName?: string | null;
    otherUsername?: string | null;
    otherAvatarUrl?: string | null;
  },
  options?: { skipUnreadIncrement?: boolean }
) {
  const inboxPath = `users/${peerId}/inbox/${convId}`;
  const inboxRef = doc(db, 'users', peerId, 'inbox', convId);
  const preview = sanitizeStr(lastMessageContent, FIREBASE_CONSTRAINTS.MAX_LAST_MESSAGE_PREVIEW);
  const skipUnread = Boolean(options?.skipUnreadIncrement);

  const createPayload = {
    id: convId,
    ownerId: peerId,
    type: 'direct',
    ...(inboxCreateExtras.otherMemberId ? { otherMemberId: inboxCreateExtras.otherMemberId } : {}),
    ...(inboxCreateExtras.otherDisplayName !== undefined
      ? { otherDisplayName: sanitizeOptionalStr(inboxCreateExtras.otherDisplayName, 80) }
      : {}),
    ...(inboxCreateExtras.otherUsername !== undefined
      ? { otherUsername: sanitizeOptionalStr(inboxCreateExtras.otherUsername, 32) }
      : {}),
    ...(inboxCreateExtras.otherAvatarUrl !== undefined
      ? { otherAvatarUrl: sanitizeOptionalStr(inboxCreateExtras.otherAvatarUrl, 1024) }
      : {}),
    lastMessageId,
    lastMessageContent: preview,
    lastMessageSenderId: senderId,
    unreadCount: skipUnread || peerId === senderId ? 0 : 1,
    isRemoved: false,
  };

  try {
    const updatePayload: Record<string, any> = {
      lastMessageId,
      lastMessageContent: preview,
      lastMessageSenderId: senderId,
      lastMessageAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!skipUnread) {
      updatePayload.unreadCount = peerId === senderId ? 0 : increment(1);
    }
    await updateDoc(inboxRef, updatePayload);
  } catch (err: any) {
    const code = err?.code || '';
    const msg = String(err?.message || '');
    if (code === 'not-found' || msg.includes('No document to update')) {
      try {
        await setDoc(inboxRef, {
          ...createPayload,
          lastMessageAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (setErr) {
        if (isOfflineOrUnavailableError(setErr)) {
          await restCommitWrites([
            {
              type: 'set',
              path: inboxPath,
              data: createPayload,
              serverTimestampFields: ['lastMessageAt', 'createdAt', 'updatedAt'],
            },
          ]);
        } else {
          throw setErr;
        }
      }
    } else if (isOfflineOrUnavailableError(err)) {
      const existingRest = await restGetDocument(inboxPath).catch(() => ({ exists: false, data: undefined }));
      if (existingRest.exists) {
        const nextUnread = skipUnread
          ? Number(existingRest.data?.unreadCount || 0)
          : peerId === senderId
            ? 0
            : Number(existingRest.data?.unreadCount || 0) + 1;
        await restCommitWrites([
          {
            type: 'update',
            path: inboxPath,
            data: {
              lastMessageId,
              lastMessageContent: preview,
              lastMessageSenderId: senderId,
              ...(skipUnread ? {} : { unreadCount: nextUnread }),
            },
            updateMaskFields: [
              'lastMessageId',
              'lastMessageContent',
              'lastMessageSenderId',
              'lastMessageAt',
              ...(skipUnread ? [] : ['unreadCount']),
              'updatedAt',
            ],
            serverTimestampFields: ['lastMessageAt', 'updatedAt'],
          },
        ]);
      } else {
        await restCommitWrites([
          {
            type: 'set',
            path: inboxPath,
            data: createPayload,
            serverTimestampFields: ['lastMessageAt', 'createdAt', 'updatedAt'],
          },
        ]);
      }
    } else {
      throw err;
    }
  }
}

export async function createOrGetDirectConversationFs(
  convId: string,
  currentUserProfile: Profile,
  targetProfile: Profile,
  options?: { skipRelationCheck?: boolean }
): Promise<Conversation> {
  const userId = currentUserProfile.id;
  const targetUserId = targetProfile.id;
  const isSelf = userId === targetUserId;

  if (!isSelf && !options?.skipRelationCheck) {
    const rel = await fetchRelationStatusFs(userId, targetUserId);
    if (rel.isBlocked) {
      throw new Error('Cannot start conversation with a blocked user.');
    }
  }

  const convRef = doc(db, 'conversations', convId);
  const existingConv = await getDocDataWithRestFallback(`conversations/${convId}`, 'conversations', convId).catch(
    () => ({ exists: false })
  );
  const convExists = Boolean(existingConv.exists);

  if (!convExists) {
    const memberRoles: Record<string, 'admin' | 'member'> = isSelf
      ? { [userId]: 'admin' }
      : { [userId]: 'admin', [targetUserId]: 'member' };

    const convData = {
      id: convId,
      type: 'direct',
      ownerId: userId,
      memberRoles,
    };
    const myMemberData = {
      userId,
      conversationId: convId,
      role: 'admin',
      displayName: sanitizeOptionalStr(currentUserProfile.display_name, 80),
      username: sanitizeOptionalStr(currentUserProfile.username, 32),
      avatarUrl: sanitizeOptionalStr(currentUserProfile.avatar_url, 1024),
    };
    const targetMemberData = {
      userId: targetUserId,
      conversationId: convId,
      role: 'member',
      displayName: sanitizeOptionalStr(targetProfile.display_name, 80),
      username: sanitizeOptionalStr(targetProfile.username, 32),
      avatarUrl: sanitizeOptionalStr(targetProfile.avatar_url, 1024),
    };
    const myInboxData = {
      id: convId,
      ownerId: userId,
      type: 'direct',
      otherMemberId: targetUserId,
      otherDisplayName: sanitizeOptionalStr(targetProfile.display_name, 80),
      otherUsername: sanitizeOptionalStr(targetProfile.username, 32),
      otherAvatarUrl: sanitizeOptionalStr(targetProfile.avatar_url, 1024),
      unreadCount: 0,
      isRemoved: false,
    };
    const targetInboxData = {
      id: convId,
      ownerId: targetUserId,
      type: 'direct',
      otherMemberId: userId,
      otherDisplayName: sanitizeOptionalStr(currentUserProfile.display_name, 80),
      otherUsername: sanitizeOptionalStr(currentUserProfile.username, 32),
      otherAvatarUrl: sanitizeOptionalStr(currentUserProfile.avatar_url, 1024),
      unreadCount: 0,
      isRemoved: false,
    };

    const batch = writeBatch(db);
    const restOps: RestWriteOperation[] = [];

    batch.set(convRef, {
      ...convData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `conversations/${convId}`,
      data: convData,
      serverTimestampFields: ['createdAt', 'updatedAt'],
    });

    batch.set(doc(db, 'conversations', convId, 'members', userId), {
      ...myMemberData,
      joinedAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `conversations/${convId}/members/${userId}`,
      data: myMemberData,
      serverTimestampFields: ['joinedAt'],
    });

    if (!isSelf) {
      batch.set(doc(db, 'conversations', convId, 'members', targetUserId), {
        ...targetMemberData,
        joinedAt: serverTimestamp(),
      });
      restOps.push({
        type: 'set',
        path: `conversations/${convId}/members/${targetUserId}`,
        data: targetMemberData,
        serverTimestampFields: ['joinedAt'],
      });
    }

    batch.set(doc(db, 'users', userId, 'inbox', convId), {
      ...myInboxData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    restOps.push({
      type: 'set',
      path: `users/${userId}/inbox/${convId}`,
      data: myInboxData,
      serverTimestampFields: ['createdAt', 'updatedAt'],
    });

    if (!isSelf) {
      batch.set(doc(db, 'users', targetUserId, 'inbox', convId), {
        ...targetInboxData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      restOps.push({
        type: 'set',
        path: `users/${targetUserId}/inbox/${convId}`,
        data: targetInboxData,
        serverTimestampFields: ['createdAt', 'updatedAt'],
      });
    }

    try {
      await batch.commit();
    } catch (err) {
      if (isOfflineOrUnavailableError(err)) {
        await restCommitWrites(restOps);
      } else {
        handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
      }
    }
  } else {
    // Ensure both participants have their inbox entries restored if previously deleted or missing
    const ensureInboxEntry = async (
      inboxOwnerId: string,
      peerProfile: Profile
    ) => {
      const inboxPath = `users/${inboxOwnerId}/inbox/${convId}`;
      const inboxRef = doc(db, 'users', inboxOwnerId, 'inbox', convId);
      const snap = await getDoc(inboxRef).catch(() => null);
      let exists = Boolean(snap && snap.exists());
      if (!exists) {
        const restInbox = await restGetDocument(inboxPath).catch(() => ({ exists: false }));
        exists = Boolean(restInbox.exists);
      }

      if (!exists) {
        const restoreData = {
          id: convId,
          ownerId: inboxOwnerId,
          type: 'direct',
          otherMemberId: peerProfile.id,
          otherDisplayName: sanitizeOptionalStr(peerProfile.display_name, 80),
          otherUsername: sanitizeOptionalStr(peerProfile.username, 32),
          otherAvatarUrl: sanitizeOptionalStr(peerProfile.avatar_url, 1024),
          unreadCount: 0,
          isRemoved: false,
        };
        try {
          await setDoc(inboxRef, {
            ...restoreData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          if (isOfflineOrUnavailableError(err)) {
            await restCommitWrites([
              {
                type: 'set',
                path: inboxPath,
                data: restoreData,
                serverTimestampFields: ['createdAt', 'updatedAt'],
              },
            ]);
          } else {
            throw err;
          }
        }
      }
    };

    await ensureInboxEntry(userId, targetProfile);
    if (!isSelf) {
      await ensureInboxEntry(targetUserId, currentUserProfile).catch(() => {});
    }
  }

  const existingConvData = 'data' in existingConv ? existingConv.data : undefined;
  const rawConvTheme =
    typeof existingConvData?.themeId === 'string' && existingConvData.themeId
      ? existingConvData.themeId
      : 'default';
  const resolvedThemeId = CHAT_THEME_MAP[rawConvTheme] ? rawConvTheme : 'default';

  const nowIso = new Date().toISOString();
  return {
    id: convId,
    type: 'direct',
    created_at: nowIso,
    updated_at: nowIso,
    other_member: targetProfile,
    unread_count: 0,
    member_ids: isSelf ? [userId] : [userId, targetUserId],
    theme_id: resolvedThemeId,
    disappearing_seconds: Number(existingConvData?.disappearingSeconds || 0),
    pinned_message_id: (existingConvData?.pinnedMessageId as string | null) || null,
  };
}

// ============================================================================
// MESSAGING
// ============================================================================

export async function sendMessageToFirestoreFs(params: {
  messageId?: string;
  conversationId: string;
  content: string;
  senderProfile: Profile;
  receiverId?: string;
  receiverProfile?: Profile;
  replyToMessageId?: string | null;
  mentions?: string[];
  mediaType?: string | null;
  cloudinaryPublicId?: string | null;
  b2FileId?: string | null;
  b2FileName?: string | null;
  allowSystem?: boolean;
}): Promise<Message> {
  const {
    messageId = generateUUID(),
    conversationId,
    content,
    senderProfile,
    receiverId,
    receiverProfile,
    replyToMessageId,
    mentions,
    mediaType,
    cloudinaryPublicId,
    b2FileId,
    b2FileName,
    allowSystem = false,
  } = params;

  const senderId = senderProfile.id;
  const cleanContent = sanitizeStr(content, FIREBASE_CONSTRAINTS.MAX_MESSAGE_CONTENT);
  if (!cleanContent) throw new Error('Message content cannot be empty.');
  const isSystemMsg = mediaType === 'system';
  if (isSystemMsg && !allowSystem) {
    throw new Error('System messages cannot be created directly.');
  }

  const isPeerChat = Boolean(receiverId && receiverId !== senderId);

  // Parallelize relation verification, conversation metadata lookup, and peer profile lookup
  const [rel, convLookup, resolvedPeerProf] = await Promise.all([
    isPeerChat && receiverId && !isSystemMsg ? fetchRelationStatusFs(senderId, receiverId) : Promise.resolve(null),
    getDocDataWithRestFallback(`conversations/${conversationId}`, 'conversations', conversationId).catch(() => ({
      exists: false,
      data: undefined,
    })),
    isPeerChat && receiverId
      ? receiverProfile
        ? Promise.resolve(receiverProfile)
        : fetchPublicProfileFs(receiverId)
      : Promise.resolve(senderProfile),
  ]);

  if (isPeerChat && rel && !isSystemMsg) {
    if (rel.isBlocked) {
      throw new Error('Messaging is unavailable because one of you has blocked the other.');
    }
    if (!rel.isMutual) {
      throw new Error('Follow each other to start messaging.');
    }
  }

  if (isPeerChat && !resolvedPeerProf) {
    throw new Error('Recipient profile not found.');
  }

  let convData: Record<string, any> | undefined = convLookup.exists ? convLookup.data : undefined;

  if (!convLookup.exists) {
    await createOrGetDirectConversationFs(
      conversationId,
      senderProfile,
      resolvedPeerProf || senderProfile,
      { skipRelationCheck: true }
    );
    convData = {
      id: conversationId,
      type: 'direct',
      ownerId: senderId,
      disappearingSeconds: 0,
      memberRoles:
        isPeerChat && receiverId
          ? { [senderId]: 'admin', [receiverId]: 'member' }
          : { [senderId]: 'admin' },
    };
  }

  const defaultRoles: Record<string, 'admin' | 'member'> =
    receiverId && receiverId !== senderId
      ? { [senderId]: 'admin', [receiverId]: 'member' }
      : { [senderId]: 'admin' };
  const memberRoles: Record<string, 'admin' | 'member'> = convData?.memberRoles || defaultRoles;
  const memberIds = Object.keys(memberRoles);
  if (!memberIds.includes(senderId)) {
    throw new Error('You are no longer a member of this conversation.');
  }

  const disappearingSeconds = Number(convData?.disappearingSeconds || 0);
  const expiresAtIso =
    !isSystemMsg && disappearingSeconds > 0
      ? new Date(Date.now() + disappearingSeconds * 1000).toISOString()
      : null;

  // 1. Write message to each participant's inbox subcollection in one atomic batch
  const msgBatch = writeBatch(db);
  const msgRestOps: RestWriteOperation[] = [];
  const cleanMentions = Array.isArray(mentions)
    ? mentions.filter((m): m is string => typeof m === 'string').slice(0, 20)
    : [];

  const plainTextEligible = isPlainTextMessageForBubble({
    content: cleanContent,
    media_type: mediaType,
    isSystemMessage: isSystemMsg,
  });
  const resolvedBubbleStyle = plainTextEligible
    ? await fetchMyBubbleStyle(senderId, null, senderProfile.bubble_style)
    : null;

  memberIds.forEach((mUid) => {
    const msgData: Record<string, any> = {
      id: messageId,
      conversationId,
      senderId,
      senderDisplayName: sanitizeOptionalStr(senderProfile.display_name, 80),
      senderUsername: sanitizeOptionalStr(senderProfile.username, 32),
      senderAvatarUrl: sanitizeOptionalStr(senderProfile.avatar_url, 1024),
      content: cleanContent,
      replyToMessageId: isSystemMsg ? null : sanitizeOptionalStr(replyToMessageId, 128),
      reactions: {},
      mentions: cleanMentions,
      mediaType: sanitizeOptionalStr(mediaType, 32),
      cloudinaryPublicId: sanitizeOptionalStr(cloudinaryPublicId, 256),
      b2FileId: sanitizeOptionalStr(b2FileId, 256),
      b2FileName: sanitizeOptionalStr(b2FileName, 256),
      bubbleStyle: resolvedBubbleStyle,
      expiresAt: expiresAtIso,
      isRead: isSystemMsg ? true : !isPeerChat && mUid === senderId,
    };

    msgBatch.set(doc(db, 'users', mUid, 'inbox', conversationId, 'messages', messageId), {
      ...msgData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    msgRestOps.push({
      type: 'set',
      path: `users/${mUid}/inbox/${conversationId}/messages/${messageId}`,
      data: msgData,
      serverTimestampFields: ['createdAt', 'updatedAt'],
    });
  });

  msgBatch.update(doc(db, 'conversations', conversationId), {
    updatedAt: serverTimestamp(),
  });
  msgRestOps.push({
    type: 'update',
    path: `conversations/${conversationId}`,
    data: {},
    updateMaskFields: ['updatedAt'],
    serverTimestampFields: ['updatedAt'],
  });

  try {
    await msgBatch.commit();
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites(msgRestOps);
    } else {
      handleFirestoreError(err, OperationType.WRITE, `users/${senderId}/inbox/${conversationId}/messages/${messageId}`);
    }
  }

  // 2 & 3. Update inbox previews & dispatch recipient notifications in parallel without delaying send return
  const postSendTasks: Promise<unknown>[] = memberIds.map((mUid) =>
    upsertPeerInboxOnMessage(
      mUid,
      conversationId,
      senderId,
      messageId,
      cleanContent,
      {
        otherMemberId: mUid === senderId ? receiverId || senderId : senderId,
        otherDisplayName: mUid !== senderId ? senderProfile.display_name : resolvedPeerProf?.display_name,
        otherUsername: mUid !== senderId ? senderProfile.username : resolvedPeerProf?.username,
        otherAvatarUrl: mUid !== senderId ? senderProfile.avatar_url : resolvedPeerProf?.avatar_url,
      },
      { skipUnreadIncrement: isSystemMsg }
    ).catch(() => {})
  );

  if (!isSystemMsg && !cleanContent.startsWith('[CALL_LOG:')) {
    const senderName = senderProfile.display_name || senderProfile.username || 'Someone';
    memberIds
      .filter((mUid) => mUid !== senderId)
      .forEach((mUid) => {
        const notifId = `nm_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
        postSendTasks.push(
          setDoc(doc(db, 'users', mUid, 'notifications', notifId), {
            id: notifId,
            userId: mUid,
            actorId: senderId,
            actorDisplayName: sanitizeOptionalStr(senderProfile.display_name, 80),
            actorUsername: sanitizeOptionalStr(senderProfile.username, 32),
            actorAvatarUrl: sanitizeOptionalStr(senderProfile.avatar_url, 1024),
            type: 'message',
            title: `Message from ${senderName}`,
            message: cleanContent.slice(0, 200),
            referenceId: conversationId,
            isRead: false,
            createdAt: serverTimestamp(),
          }).catch(() => {})
        );
      });
  }

  void Promise.all(postSendTasks);

  const nowIso = new Date().toISOString();
  return {
    id: messageId,
    conversation_id: conversationId,
    sender_id: senderId,
    content: cleanContent,
    created_at: nowIso,
    updated_at: nowIso,
    sender: isSystemMsg ? undefined : senderProfile,
    media_type: mediaType || null,
    bubble_style: resolvedBubbleStyle,
    expires_at: expiresAtIso,
    is_read: isSystemMsg,
    reply_to_message_id: isSystemMsg ? null : replyToMessageId || null,
    mentions,
  };
}

export async function toggleMessageReactionFs(
  conversationId: string,
  messageId: string,
  emoji: string,
  userId: string,
  memberIds?: string[]
): Promise<Record<string, string[]>> {
  const myMsgRef = doc(db, 'users', userId, 'inbox', conversationId, 'messages', messageId);
  const mySnap = await getDoc(myMsgRef);
  if (!mySnap.exists()) return {};

  const existingReactions: Record<string, string[]> = { ...(mySnap.data().reactions || {}) };
  const currentUsers = Array.isArray(existingReactions[emoji]) ? [...existingReactions[emoji]] : [];
  if (currentUsers.includes(userId)) {
    const filtered = currentUsers.filter((id) => id !== userId);
    if (filtered.length > 0) {
      existingReactions[emoji] = filtered;
    } else {
      delete existingReactions[emoji];
    }
  } else {
    existingReactions[emoji] = [...currentUsers, userId];
  }

  let targets = memberIds && memberIds.length > 0 ? memberIds : [userId];
  if (!memberIds || memberIds.length === 0) {
    const convSnap = await getDoc(doc(db, 'conversations', conversationId)).catch(() => null);
    if (convSnap?.exists()) {
      targets = Object.keys(convSnap.data().memberRoles || {});
    }
  }

  const batch = writeBatch(db);
  targets.forEach((uid) => {
    batch.update(doc(db, 'users', uid, 'inbox', conversationId, 'messages', messageId), {
      reactions: existingReactions,
      updatedAt: serverTimestamp(),
    });
  });

  await batch.commit().catch(() => {
    // Fallback to updating own copy if a peer already deleted theirs
    return updateDoc(myMsgRef, {
      reactions: existingReactions,
      updatedAt: serverTimestamp(),
    });
  });

  return existingReactions;
}

export async function deleteMessageForAllFs(conversationId: string, messageId: string): Promise<void> {
  const convSnap = await getDoc(doc(db, 'conversations', conversationId)).catch(() => null);
  const memberIds = convSnap?.exists()
    ? Object.keys(convSnap.data().memberRoles || {})
    : auth.currentUser
    ? [auth.currentUser.uid]
    : [];

  await Promise.all(
    memberIds.map((uid) =>
      deleteDoc(doc(db, 'users', uid, 'inbox', conversationId, 'messages', messageId)).catch(() => {})
    )
  );
}

export async function clearUserInboxMessagesFs(
  conversationId: string,
  userId: string,
  clearedAtIso?: string
): Promise<void> {
  const path = `users/${userId}/inbox/${conversationId}/messages`;
  const nowIso = clearedAtIso || new Date().toISOString();
  try {
    const snap = await getDocs(collection(db, 'users', userId, 'inbox', conversationId, 'messages'));
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await updateDoc(doc(db, 'users', userId, 'inbox', conversationId), {
      lastMessageId: null,
      lastMessageContent: null,
      lastMessageSenderId: null,
      lastMessageAt: null,
      unreadCount: 0,
      clearedAt: nowIso,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateInboxPinBatchFs(
  userId: string,
  updates: Array<{ id: string; isPinned: boolean; pinnedAt: string | null }>
): Promise<void> {
  if (!userId || !updates.length) return;
  for (let i = 0; i < updates.length; i += 400) {
    const batch = writeBatch(db);
    updates.slice(i, i + 400).forEach((item) => {
      batch.update(doc(db, 'users', userId, 'inbox', item.id), {
        isPinned: item.isPinned,
        pinnedAt: item.pinnedAt,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit().catch(() => {});
  }
}

export async function updateInboxMuteBatchFs(
  userId: string,
  conversationIds: string[],
  isMutedAlways: boolean,
  mutedUntil: string | null
): Promise<void> {
  if (!userId || !conversationIds.length) return;
  for (let i = 0; i < conversationIds.length; i += 400) {
    const batch = writeBatch(db);
    conversationIds.slice(i, i + 400).forEach((convId) => {
      batch.update(doc(db, 'users', userId, 'inbox', convId), {
        isMutedAlways,
        mutedUntil,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit().catch(() => {});
  }
}

export async function clearUserInboxBatchFs(
  userId: string,
  conversationIds: string[],
  clearedAtIso?: string
): Promise<void> {
  if (!userId || !conversationIds.length) return;
  const ts = clearedAtIso || new Date().toISOString();
  await Promise.all(
    conversationIds.map((convId) => clearUserInboxMessagesFs(convId, userId, ts).catch(() => {}))
  );
}

export async function deleteUserInboxBatchFs(
  userId: string,
  conversationIds: string[]
): Promise<void> {
  if (!userId || !conversationIds.length) return;
  for (let i = 0; i < conversationIds.length; i += 400) {
    const batch = writeBatch(db);
    conversationIds.slice(i, i + 400).forEach((convId) => {
      batch.delete(doc(db, 'users', userId, 'inbox', convId));
    });
    await batch.commit().catch(() => {});
  }
}

export async function pinConversationMessageFs(
  conversationId: string,
  messageId: string | null
): Promise<void> {
  if (!conversationId || !isValidFirestoreId(conversationId)) return;
  const path = `conversations/${conversationId}`;
  const cleanPinnedId = messageId ? sanitizeOptionalStr(messageId, 128) : null;

  try {
    await updateDoc(doc(db, 'conversations', conversationId), {
      pinnedMessageId: cleanPinnedId,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites([
          {
            type: 'update',
            path,
            data: { pinnedMessageId: cleanPinnedId },
            updateMaskFields: ['pinnedMessageId', 'updatedAt'],
            serverTimestampFields: ['updatedAt'],
          },
        ]);
      } catch (restErr) {
        handleFirestoreError(restErr, OperationType.UPDATE, path);
      }
    } else {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }
}

export async function markMessagesAsReadFs(conversationId: string, readerId: string): Promise<void> {
  try {
    // Zero out own inbox unread counter
    await updateDoc(doc(db, 'users', readerId, 'inbox', conversationId), {
      unreadCount: 0,
      updatedAt: serverTimestamp(),
    }).catch(() => {});

    // Mark unread incoming messages as read in reader's inbox & notify senders' inboxes
    const unreadQuery = query(
      collection(db, 'users', readerId, 'inbox', conversationId, 'messages'),
      where('isRead', '==', false)
    );
    const snap = await getDocs(unreadQuery);
    const unreadFromPeers = snap.docs.filter((d) => d.data().senderId !== readerId);
    if (unreadFromPeers.length === 0) return;

    const readerBatch = writeBatch(db);
    const convSnap = await getDoc(doc(db, 'conversations', conversationId)).catch(() => null);
    const memberIds = convSnap?.exists() ? Object.keys(convSnap.data().memberRoles || {}) : [readerId];
    const senderUpdates: Promise<unknown>[] = [];

    unreadFromPeers.slice(0, 150).forEach((d) => {
      const senderId = d.data().senderId;
      readerBatch.update(d.ref, { isRead: true, updatedAt: serverTimestamp() });
      if (senderId && senderId !== readerId && memberIds.includes(senderId)) {
        senderUpdates.push(
          updateDoc(doc(db, 'users', senderId, 'inbox', conversationId, 'messages', d.id), {
            isRead: true,
            updatedAt: serverTimestamp(),
          }).catch(() => {})
        );
      }
    });

    await Promise.all([
      readerBatch.commit().catch(() => {}),
      ...senderUpdates,
    ]);
  } catch {
    // Silent read-receipt update
  }
}

// ============================================================================
// SUPPORT REPORTS & ACCOUNT DELETION
// ============================================================================

export async function submitProblemReportFs(
  userId: string,
  category: string,
  description: string
): Promise<string> {
  const reportId = `rep_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
  const path = `problem_reports/${reportId}`;
  try {
    await setDoc(doc(db, 'problem_reports', reportId), {
      id: reportId,
      userId,
      category: sanitizeStr(category, FIREBASE_CONSTRAINTS.MAX_REPORT_CATEGORY) || 'other',
      description: sanitizeStr(description, FIREBASE_CONSTRAINTS.MAX_REPORT_DESC) || 'No details provided',
      status: 'submitted',
      createdAt: serverTimestamp(),
    });
    return reportId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function submitUserReportFs(params: {
  reportId?: string;
  reporterId: string;
  reportedUserId: string;
  reportedUsername?: string | null;
  reportedDisplayName?: string | null;
  category: string;
  details?: string | null;
  source: 'profile' | 'chat' | 'search' | 'call' | 'family_chat' | 'family_profile';
  conversationId?: string | null;
  familyId?: string | null;
  familyName?: string | null;
  reportedMessageId?: string | null;
  reportedMessageContent?: string | null;
  reportedMessageMediaUrl?: string | null;
  alsoBlocked?: boolean;
}): Promise<{ reportId: string; skippedMissingPublicProfile?: boolean }> {
  const reportId =
    params.reportId && isValidFirestoreId(params.reportId)
      ? params.reportId
      : `urep_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
  const path = `user_reports/${reportId}`;

  try {
    // Check if target user's public profile exists in Firestore before enforcing exists() rule
    const targetSnap = await getDoc(doc(db, 'public_profiles', params.reportedUserId)).catch(() => null);
    if (!targetSnap || !targetSnap.exists()) {
      return { reportId, skippedMissingPublicProfile: true };
    }

    const payload: Record<string, any> = {
      id: reportId,
      reporterId: params.reporterId,
      reportedUserId: params.reportedUserId,
      category: sanitizeStr(params.category, 64) || 'other',
      source: params.source || 'profile',
      alsoBlocked: Boolean(params.alsoBlocked),
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const cleanUsername = sanitizeOptionalStr(params.reportedUsername, 32);
    if (cleanUsername) payload.reportedUsername = cleanUsername;

    const cleanDisplayName = sanitizeOptionalStr(params.reportedDisplayName, 80);
    if (cleanDisplayName) payload.reportedDisplayName = cleanDisplayName;

    const cleanDetails = sanitizeOptionalStr(params.details, 1000);
    if (cleanDetails) payload.details = cleanDetails;

    const cleanConvId = sanitizeOptionalStr(params.conversationId, 128);
    if (cleanConvId) payload.conversationId = cleanConvId;

    const cleanFamilyId = sanitizeOptionalStr(params.familyId, 128);
    if (cleanFamilyId) payload.familyId = cleanFamilyId;

    const cleanFamilyName = sanitizeOptionalStr(params.familyName, 120);
    if (cleanFamilyName) payload.familyName = cleanFamilyName;

    const cleanReportedMsgId = sanitizeOptionalStr(params.reportedMessageId, 128);
    if (cleanReportedMsgId) payload.reportedMessageId = cleanReportedMsgId;

    const cleanReportedMsgContent = sanitizeOptionalStr(params.reportedMessageContent, 1500);
    if (cleanReportedMsgContent) payload.reportedMessageContent = cleanReportedMsgContent;

    const cleanReportedMsgMediaUrl = sanitizeOptionalStr(params.reportedMessageMediaUrl, 1024);
    if (cleanReportedMsgMediaUrl) payload.reportedMessageMediaUrl = cleanReportedMsgMediaUrl;

    await setDoc(doc(db, 'user_reports', reportId), payload);
    return { reportId };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchMyUserReportsFs(reporterId: string): Promise<any[]> {
  const path = 'user_reports';
  try {
    const q = query(
      collection(db, 'user_reports'),
      where('reporterId', '==', reporterId),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function deleteFirebaseAccountDataFs(userId: string): Promise<void> {
  const path = `public_profiles/${userId}`;
  try {
    const [profSnap, privSnap] = await Promise.all([
      getDoc(doc(db, 'public_profiles', userId)).catch(() => null),
      getDoc(doc(db, 'users', userId, 'private', 'info')).catch(() => null),
    ]);
    const username = profSnap?.data()?.username;
    const phoneHash = privSnap?.data()?.phoneHash;

    const batch = writeBatch(db);
    if (username) {
      batch.delete(doc(db, 'usernames', username));
    }
    if (phoneHash) {
      batch.delete(doc(db, 'phone_claims', String(phoneHash)));
    }
    batch.delete(doc(db, 'public_profiles', userId));
    batch.delete(doc(db, 'users', userId, 'private', 'info'));
    batch.delete(doc(db, 'users', userId, 'security', 'two_step'));
    await batch.commit();

    // Clean up user notifications
    const notifSnap = await getDocs(collection(db, 'users', userId, 'notifications')).catch(() => null);
    if (notifSnap && !notifSnap.empty) {
      const nBatch = writeBatch(db);
      notifSnap.docs.forEach((d) => nBatch.delete(d.ref));
      await nBatch.commit().catch(() => {});
    }

    // Clean up pending follow requests involving this user
    const [reqOutSnap, reqInSnap] = await Promise.all([
      getDocs(query(collection(db, 'follow_requests'), where('requesterId', '==', userId))).catch(() => null),
      getDocs(query(collection(db, 'follow_requests'), where('targetId', '==', userId))).catch(() => null),
    ]);
    const frDocs = [...(reqOutSnap?.docs || []), ...(reqInSnap?.docs || [])];
    if (frDocs.length > 0) {
      const frBatch = writeBatch(db);
      frDocs.forEach((d) => frBatch.delete(d.ref));
      await frBatch.commit().catch(() => {});
    }

    if (auth.currentUser && auth.currentUser.uid === userId) {
      await deleteUser(auth.currentUser).catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function setDisappearingMessagesFs(params: {
  conversationId: string;
  senderProfile: Profile;
  receiverProfile?: Profile;
  seconds: number;
}): Promise<Message> {
  const { conversationId, senderProfile, receiverProfile, seconds } = params;
  const validDurations = new Set([0, 86400, 604800, 7776000]);
  if (!validDurations.has(seconds)) {
    throw new Error('Invalid disappearing duration.');
  }

  const convRef = doc(db, 'conversations', conversationId);
  const existingConv = await getDoc(convRef).catch(() => null);
  if (!existingConv || !existingConv.exists()) {
    await createOrGetDirectConversationFs(
      conversationId,
      senderProfile,
      receiverProfile || senderProfile,
      { skipRelationCheck: true }
    );
  }

  await updateDoc(convRef, {
    disappearingSeconds: seconds,
    updatedAt: serverTimestamp(),
  });

  const actorName = senderProfile.display_name || senderProfile.username || 'User';
  const sysContent =
    seconds > 0
      ? `${actorName} turned on disappearing messages: ${formatDisappearingDurationLabel(seconds)}`
      : `${actorName} turned off disappearing messages`;

  return await sendMessageToFirestoreFs({
    messageId: `sys_${generateUUID()}`,
    conversationId,
    content: sysContent,
    senderProfile,
    receiverId: receiverProfile?.id,
    receiverProfile,
    mediaType: 'system',
    allowSystem: true,
  });
}

export async function setChatThemeFs(params: {
  conversationId: string;
  senderProfile: Profile;
  receiverProfile?: Profile;
  themeId: string;
}): Promise<string> {
  const { conversationId, senderProfile, receiverProfile, themeId } = params;
  const cleanTheme = sanitizeStr(themeId, 32) || 'default';
  if (!CHAT_THEME_MAP[cleanTheme]) {
    throw new Error('Invalid chat theme ID.');
  }
  if (!conversationId || !senderProfile?.id) {
    throw new Error('Conversation and user are required.');
  }

  const convRef = doc(db, 'conversations', conversationId);
  const inboxRef = doc(db, 'users', senderProfile.id, 'inbox', conversationId);
  const convLookup = await getDocDataWithRestFallback(
    `conversations/${conversationId}`,
    'conversations',
    conversationId
  ).catch(() => ({ exists: false }));
  if (!convLookup.exists) {
    await createOrGetDirectConversationFs(
      conversationId,
      senderProfile,
      receiverProfile || senderProfile,
      { skipRelationCheck: true }
    );
  }

  // Write to the shared conversations/{conversationId} doc so both participants stay synced
  try {
    await withFirestoreTimeout(
      updateDoc(convRef, {
        themeId: cleanTheme,
        updatedAt: serverTimestamp(),
      }),
      6000
    );
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites([
        {
          type: 'update',
          path: `conversations/${conversationId}`,
          data: { themeId: cleanTheme },
          updateMaskFields: ['themeId', 'updatedAt'],
          serverTimestampFields: ['updatedAt'],
        },
      ]);
    } else {
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${conversationId}`);
    }
  }

  // Best-effort mirror to sender's own inbox entry for list display
  await updateDoc(inboxRef, {
    themeId: cleanTheme,
    updatedAt: serverTimestamp(),
  }).catch(() => {});

  return cleanTheme;
}

export async function deleteExpiredInboxMessagesFs(
  conversationId: string,
  userId: string,
  messageIds: string[]
): Promise<void> {
  if (!conversationId || !userId || !messageIds.length) return;
  await Promise.all(
    messageIds.slice(0, 100).map((msgId) =>
      deleteDoc(doc(db, 'users', userId, 'inbox', conversationId, 'messages', msgId)).catch(() => {})
    )
  );
}

export async function searchMessagesFs(params: {
  conversationId: string;
  userId: string;
  queryStr: string;
  clearedAtIso?: string | null;
  page?: number;
  limitCount?: number;
}): Promise<{ matches: Message[]; total: number; page: number; limit: number; hasMore: boolean }> {
  const { conversationId, userId, queryStr, clearedAtIso, page = 1, limitCount = 30 } = params;
  const cleanQuery = queryStr.trim().toLowerCase();
  if (!cleanQuery) {
    return { matches: [], total: 0, page: 1, limit: limitCount, hasMore: false };
  }

  const snap = await getDocs(
    query(
      collection(db, 'users', userId, 'inbox', conversationId, 'messages'),
      orderBy('createdAt', 'desc')
    )
  );

  const clearedMs = clearedAtIso ? new Date(clearedAtIso).getTime() : 0;
  const nowMs = Date.now();
  const matched: Message[] = [];

  snap.forEach((docSnap) => {
    const mapped = inboxMessageDocToMessage(docSnap.data());
    if (mapped.media_type === 'system') return;
    if (isMessageExpired(mapped, nowMs)) return;
    const createdMs = new Date(mapped.created_at || 0).getTime();
    if (clearedMs && Number.isFinite(createdMs) && createdMs <= clearedMs) return;
    const searchable = stripMessageContentForSearch(mapped.content).toLowerCase();
    if (searchable.includes(cleanQuery)) {
      matched.push(mapped);
    }
  });

  const safePage = Math.max(1, page);
  const safeLimit = Math.min(Math.max(limitCount, 1), 100);
  const start = (safePage - 1) * safeLimit;
  const paged = matched.slice(start, start + safeLimit);
  return {
    matches: paged,
    total: matched.length,
    page: safePage,
    limit: safeLimit,
    hasMore: start + paged.length < matched.length,
  };
}

export async function fetchSharedMediaFs(params: {
  conversationId: string;
  userId: string;
  type: SharedMediaTabType;
  clearedAtIso?: string | null;
  page?: number;
  limitCount?: number;
}): Promise<{ items: SharedMediaItem[]; total: number; page: number; limit: number; hasMore: boolean }> {
  const { conversationId, userId, type, clearedAtIso, page = 1, limitCount = 36 } = params;
  const snap = await getDocs(
    query(
      collection(db, 'users', userId, 'inbox', conversationId, 'messages'),
      orderBy('createdAt', 'desc')
    )
  );

  const clearedMs = clearedAtIso ? new Date(clearedAtIso).getTime() : 0;
  const nowMs = Date.now();
  const items: SharedMediaItem[] = [];

  snap.forEach((docSnap) => {
    const raw = docSnap.data();
    const mapped = inboxMessageDocToMessage(raw);
    if (mapped.media_type === 'system') return;
    if (isMessageExpired(mapped, nowMs)) return;
    const createdMs = new Date(mapped.created_at || 0).getTime();
    if (clearedMs && Number.isFinite(createdMs) && createdMs <= clearedMs) return;
    const content = mapped.content || '';
    const senderName = mapped.sender?.display_name || mapped.sender?.username || raw.senderDisplayName || 'User';

    if (type === 'media') {
      const img = parseMediaBracket(content, '[IMAGE:');
      if (img && img.url) {
        items.push({
          id: `${mapped.id}_img`,
          messageId: mapped.id,
          kind: 'image',
          url: img.url,
          caption: img.caption,
          senderId: mapped.sender_id,
          senderName,
          createdAt: mapped.created_at,
        });
        return;
      }
      const vid = parseMediaBracket(content, '[VIDEO:');
      if (vid && vid.url) {
        items.push({
          id: `${mapped.id}_vid`,
          messageId: mapped.id,
          kind: 'video',
          url: vid.url,
          caption: vid.caption,
          senderId: mapped.sender_id,
          senderName,
          createdAt: mapped.created_at,
        });
      }
    } else if (type === 'links') {
      const text = stripMessageContentForSearch(content);
      const links = extractLinksFromText(text);
      links.forEach((lnk, idx) => {
        items.push({
          id: `${mapped.id}_lnk_${idx}`,
          messageId: mapped.id,
          url: lnk.url,
          domain: lnk.domain,
          snippet: text,
          senderId: mapped.sender_id,
          senderName,
          createdAt: mapped.created_at,
        });
      });
    } else if (type === 'docs') {
      const docBracket = parseDocBracket(content);
      if (docBracket && docBracket.url) {
        items.push({
          id: `${mapped.id}_doc`,
          messageId: mapped.id,
          url: docBracket.url,
          fileName: raw.b2FileName || docBracket.fileName || 'Document',
          senderId: mapped.sender_id,
          senderName,
          createdAt: mapped.created_at,
        });
        return;
      }
      if ((raw.mediaType === 'file' || raw.mediaType === 'doc') && raw.b2FileId) {
        items.push({
          id: `${mapped.id}_b2doc`,
          messageId: mapped.id,
          url: resolveServerUrl(`/api/media/file/${encodeURIComponent(raw.b2FileId)}`),
          fileName: raw.b2FileName || raw.b2FileId || 'Document',
          senderId: mapped.sender_id,
          senderName,
          createdAt: mapped.created_at,
        });
        return;
      }
      const text = stripMessageContentForSearch(content);
      const links = extractLinksFromText(text);
      links.forEach((lnk, idx) => {
        if (isDocUrl(lnk.url)) {
          try {
            const parsed = new URL(lnk.url);
            const segs = parsed.pathname.split('/').filter(Boolean);
            const fileName = decodeURIComponent(segs[segs.length - 1] || 'Document');
            items.push({
              id: `${mapped.id}_urldoc_${idx}`,
              messageId: mapped.id,
              url: lnk.url,
              fileName,
              senderId: mapped.sender_id,
              senderName,
              createdAt: mapped.created_at,
            });
          } catch {}
        }
      });
    }
  });

  const safePage = Math.max(1, page);
  const safeLimit = Math.min(Math.max(limitCount, 1), 100);
  const start = (safePage - 1) * safeLimit;
  const paged = items.slice(start, start + safeLimit);
  return {
    items: paged,
    total: items.length,
    page: safePage,
    limit: safeLimit,
    hasMore: start + paged.length < items.length,
  };
}

export interface TwoStepFirestorePayload {
  userId: string;
  enabled: boolean;
  method: string | null;
  totpSecretEnc: string | null;
  backupCodeHashes: string[];
  backupCodesEnc: string | null;
}

export async function saveTwoStepConfigFs(
  userId: string,
  payload: TwoStepFirestorePayload,
  overrideIdToken?: string | null
): Promise<boolean> {
  const cleanPayload = {
    userId,
    enabled: Boolean(payload.enabled),
    method: payload.enabled ? payload.method || 'email' : null,
    totpSecretEnc: payload.enabled ? payload.totpSecretEnc || null : null,
    backupCodeHashes: payload.enabled && Array.isArray(payload.backupCodeHashes) ? payload.backupCodeHashes.slice(0, 10) : [],
    backupCodesEnc: payload.enabled ? payload.backupCodesEnc || null : null,
  };
  const path = `users/${userId}/security/two_step`;

  if (overrideIdToken && overrideIdToken.trim()) {
    try {
      await restCommitWrites(
        [
          {
            type: 'set',
            path,
            data: cleanPayload,
            serverTimestampFields: ['updatedAt'],
          },
        ],
        overrideIdToken.trim()
      );
      return true;
    } catch {
      return false;
    }
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return false;
  }

  try {
    await setDoc(doc(db, 'users', userId, 'security', 'two_step'), {
      ...cleanPayload,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites([
          {
            type: 'set',
            path,
            data: cleanPayload,
            serverTimestampFields: ['updatedAt'],
          },
        ]);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export interface UserCredentialsFirestorePayload {
  userId: string;
  passwordHashEnc: string | null;
  passwordUpdatedAt: string | null;
  passkeysEnc: string | null;
  passkeysCount: number;
}

export async function saveUserCredentialsConfigFs(
  userId: string,
  payload: UserCredentialsFirestorePayload,
  overrideIdToken?: string | null
): Promise<boolean> {
  const cleanPayload = {
    userId,
    passwordHashEnc: payload.passwordHashEnc || null,
    passwordUpdatedAt: payload.passwordUpdatedAt || null,
    passkeysEnc: payload.passkeysEnc || null,
    passkeysCount: Math.max(0, Math.min(20, Number(payload.passkeysCount || 0))),
  };
  const path = `users/${userId}/security/credentials`;

  if (overrideIdToken && overrideIdToken.trim()) {
    try {
      await restCommitWrites(
        [
          {
            type: 'set',
            path,
            data: cleanPayload,
            serverTimestampFields: ['updatedAt'],
          },
        ],
        overrideIdToken.trim()
      );
      return true;
    } catch {
      return false;
    }
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return false;
  }

  try {
    await setDoc(doc(db, 'users', userId, 'security', 'credentials'), {
      ...cleanPayload,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        await restCommitWrites([
          {
            type: 'set',
            path,
            data: cleanPayload,
            serverTimestampFields: ['updatedAt'],
          },
        ]);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}
