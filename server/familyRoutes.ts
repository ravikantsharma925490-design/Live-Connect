import express from 'express';
import crypto from 'crypto';
import {
  db,
  generateId,
  findUserById,
  getProfileById,
  getProfileBubbleStyle,
  findMatchedBannedWords,
  recordActivityEvent,
  DbUserRow,
} from './db';
import { deleteAssetFromCloudinary } from './cloudinaryService';
import { isValidBubbleId } from '../src/lib/chatBubbles';
import { getCachedUserFirebaseToken } from './securityRoutes';
import {
  fsRestListCollection,
  fsRestGetDoc,
  fsRestGetDocWithStatus,
  fsRestSetOrPatchDoc,
  fsRestDeleteDoc,
  fsRestCommitBatchWrites,
  isUsableFirebaseIdToken,
} from './firestoreRest';

const MAX_MEMBERS = 5000;
const LARGE_FAMILY_THRESHOLD = 50;
const MAX_INVITE_BATCH = 10;
const MAX_DAILY_INVITES = 50;
const MAX_PINNED_MESSAGES = 3;

const VALID_MUTE_DURATIONS = new Set(['1h', '8h', '1w', 'always', 'off']);

// Sliding-window rate limiter for Family message sends (max 20 msgs per 10 seconds per user)
const familyMsgRateBuckets = new Map<string, number[]>();

function checkFamilyMessageRateLimit(userId: string): boolean {
  const now = Date.now();
  const cutoff = now - 10_000;
  const recent = (familyMsgRateBuckets.get(userId) || []).filter((ts) => ts > cutoff);
  if (recent.length >= 20) {
    familyMsgRateBuckets.set(userId, recent);
    return false;
  }
  recent.push(now);
  familyMsgRateBuckets.set(userId, recent);
  return true;
}

function generateInviteCode(): string {
  return `fam_${crypto.randomBytes(6).toString('hex')}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatFamilyRow(row: any, includePendingCount = false) {
  if (!row) return null;
  let pendingRequestsCount: number | undefined;
  if (includePendingCount) {
    const cnt = db
      .prepare("SELECT COUNT(*) as cnt FROM family_requests WHERE family_id = ? AND status = 'pending'")
      .get(row.id) as { cnt: number };
    pendingRequestsCount = Number(cnt?.cnt || 0);
  }
  return {
    id: row.id,
    name: row.name,
    photoUrl: row.photo_url || null,
    ownerId: row.owner_id,
    memberCount: Number(row.member_count || 0),
    maxMembers: Number(row.max_members || MAX_MEMBERS),
    joinApprovalRequired: Boolean(row.join_approval_required),
    onlyAdminsCanSend: Boolean(row.only_admins_can_send),
    inviteCode: row.invite_link_enabled ? row.invite_code || null : null,
    inviteLinkEnabled: Boolean(row.invite_link_enabled),
    pinnedMessages: safeJsonParse(row.pinned_messages_json, []),
    lastMessageId: row.last_message_id || null,
    lastMessageText: row.last_message_text || null,
    lastMessageSenderId: row.last_message_sender_id || null,
    lastMessageSenderName: row.last_message_sender_name || null,
    lastMessageAt: row.last_message_at || null,
    pendingRequestsCount,
    isSuspended: Boolean(row.is_suspended),
    suspendedReason: row.suspended_reason || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatMemberRow(row: any, hidePresence: boolean) {
  return {
    userId: row.user_id,
    familyId: row.family_id,
    role: row.role,
    status: row.status,
    relationTag: row.relation_tag || null,
    displayName: row.live_display_name || row.display_name || row.username || 'User',
    username: row.live_username || row.username || 'user',
    avatarUrl: row.live_avatar_url !== undefined ? row.live_avatar_url : row.avatar_url || null,
    isVerified: Boolean(row.live_is_verified),
    isOnline: hidePresence ? false : Boolean(row.live_is_online),
    lastSeen: hidePresence ? null : row.live_last_seen || null,
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
    removedAt: row.removed_at || null,
    removedBy: row.removed_by || null,
  };
}

function computeUnreadCount(familyId: string, userId: string, lastReadAt: string | null, clearedAt: string | null, joinedAt: string): number {
  const baseline = [lastReadAt, clearedAt, joinedAt]
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop() || joinedAt;

  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM family_messages
       WHERE family_id = ? AND created_at > ? AND sender_id != ? AND is_deleted = 0`
    )
    .get(familyId, baseline, userId) as { cnt: number };
  return Number(row?.cnt || 0);
}

function resolveReqFbToken(req: express.Request, userId?: string): string | undefined {
  const headerTok = (req as any).firebaseAuthToken as string | undefined;
  if (isUsableFirebaseIdToken(headerTok)) return headerTok;
  const rawFbHeader = req.headers['x-firebase-token'];
  const fbHeaderTok = typeof rawFbHeader === 'string' ? rawFbHeader.trim() : '';
  if (isUsableFirebaseIdToken(fbHeaderTok)) return fbHeaderTok;
  if (userId) {
    const cached = getCachedUserFirebaseToken(userId)?.idToken;
    if (isUsableFirebaseIdToken(cached)) return cached;
  }
  return undefined;
}

const hydratedFamilyUserMap = new Map<string, number>();
const hydratedFamilySubMap = new Map<string, number>();

function upsertFamilyRowFromFs(famId: string, d: Record<string, any>) {
  if (!d || typeof d !== 'object') return;
  const nowIso = new Date().toISOString();
  const createdIso = String(d.createdAt || d.updatedAt || nowIso);
  const updatedIso = String(d.updatedAt || createdIso);
  db.prepare(`
    INSERT INTO families (
      id, name, photo_url, owner_id, member_count, max_members,
      join_approval_required, only_admins_can_send, invite_code, invite_link_enabled,
      pinned_messages_json, last_message_id, last_message_text, last_message_sender_id,
      last_message_sender_name, last_message_at, is_suspended, suspended_reason,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      photo_url = excluded.photo_url,
      owner_id = excluded.owner_id,
      member_count = excluded.member_count,
      max_members = excluded.max_members,
      join_approval_required = excluded.join_approval_required,
      only_admins_can_send = excluded.only_admins_can_send,
      invite_code = excluded.invite_code,
      invite_link_enabled = excluded.invite_link_enabled,
      pinned_messages_json = excluded.pinned_messages_json,
      last_message_id = COALESCE(excluded.last_message_id, families.last_message_id),
      last_message_text = COALESCE(excluded.last_message_text, families.last_message_text),
      last_message_sender_id = COALESCE(excluded.last_message_sender_id, families.last_message_sender_id),
      last_message_sender_name = COALESCE(excluded.last_message_sender_name, families.last_message_sender_name),
      last_message_at = COALESCE(excluded.last_message_at, families.last_message_at),
      is_suspended = excluded.is_suspended,
      suspended_reason = excluded.suspended_reason,
      updated_at = excluded.updated_at
  `).run(
    famId,
    String(d.name || 'Family').slice(0, 80),
    d.photoUrl || null,
    String(d.ownerId || ''),
    Number(d.memberCount || 0),
    Number(d.maxMembers || MAX_MEMBERS),
    d.joinApprovalRequired ? 1 : 0,
    d.onlyAdminsCanSend ? 1 : 0,
    d.inviteCode || null,
    d.inviteLinkEnabled === false ? 0 : 1,
    JSON.stringify(Array.isArray(d.pinnedMessages) ? d.pinnedMessages : []),
    d.lastMessageId || null,
    d.lastMessageText || null,
    d.lastMessageSenderId || null,
    d.lastMessageSenderName || null,
    d.lastMessageAt || null,
    d.isSuspended ? 1 : 0,
    d.suspendedReason || null,
    createdIso,
    updatedIso
  );
}

function upsertFamilyMemberRowFromFs(familyId: string, uid: string, d: Record<string, any>, userMemDoc?: Record<string, any> | null) {
  if (!d && !userMemDoc) return;
  const nowIso = new Date().toISOString();
  const joinedIso = String(d?.joinedAt || userMemDoc?.joinedAt || nowIso);
  const updatedIso = String(d?.updatedAt || userMemDoc?.updatedAt || joinedIso);
  const profile = getProfileById(uid);
  const displayName = String(d?.displayName || profile?.display_name || profile?.username || 'Member');
  const username = String(d?.username || profile?.username || 'user');
  const avatarUrl = d?.avatarUrl !== undefined ? d.avatarUrl : profile?.avatar_url || null;
  db.prepare(`
    INSERT INTO family_members (
      family_id, user_id, role, status, relation_tag, display_name, username, avatar_url,
      muted_until, is_muted_always, last_read_at, cleared_at, removed_at, removed_by, joined_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(family_id, user_id) DO UPDATE SET
      role = excluded.role,
      status = excluded.status,
      relation_tag = COALESCE(excluded.relation_tag, family_members.relation_tag),
      display_name = excluded.display_name,
      username = excluded.username,
      avatar_url = COALESCE(excluded.avatar_url, family_members.avatar_url),
      muted_until = COALESCE(excluded.muted_until, family_members.muted_until),
      is_muted_always = COALESCE(excluded.is_muted_always, family_members.is_muted_always),
      last_read_at = COALESCE(excluded.last_read_at, family_members.last_read_at),
      cleared_at = COALESCE(excluded.cleared_at, family_members.cleared_at),
      removed_at = excluded.removed_at,
      removed_by = excluded.removed_by,
      updated_at = excluded.updated_at
  `).run(
    familyId,
    uid,
    String(d?.role || userMemDoc?.role || 'member'),
    String(d?.status || userMemDoc?.status || 'active'),
    d?.relationTag ?? userMemDoc?.relationTag ?? null,
    displayName,
    username,
    avatarUrl,
    userMemDoc?.mutedUntil || null,
    userMemDoc?.isMutedAlways ? 1 : 0,
    userMemDoc?.lastReadAt || null,
    userMemDoc?.clearedAt || null,
    d?.removedAt || null,
    d?.removedBy || null,
    joinedIso,
    updatedIso
  );
}

async function hydrateUserFamiliesFromFirestoreIfNeeded(fbToken: string | undefined, userId: string): Promise<void> {
  if (!fbToken || !userId) return;
  const lastSync = hydratedFamilyUserMap.get(userId) || 0;
  const localCntRow = db
    .prepare("SELECT COUNT(*) as cnt FROM family_members WHERE user_id = ? AND status IN ('active', 'pending')")
    .get(userId) as { cnt: number } | undefined;
  const hasLocal = Number(localCntRow?.cnt || 0) > 0;
  if (hasLocal && Date.now() - lastSync < 20_000) return;
  hydratedFamilyUserMap.set(userId, Date.now());

  try {
    const [memDocs, invDocs] = await Promise.all([
      fsRestListCollection(fbToken, `users/${userId}/family_memberships`, 100),
      fsRestListCollection(fbToken, `users/${userId}/family_invites`, 50),
    ]);

    for (const invDoc of invDocs) {
      const d = invDoc.data || {};
      const invId = String(d.id || invDoc.id || '');
      if (!invId || !d.familyId) continue;
      db.prepare(`
        INSERT INTO family_invites (
          id, family_id, family_name, family_photo_url, inviter_id, inviter_name, invitee_id, status, created_at, responded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          responded_at = excluded.responded_at
      `).run(
        invId,
        String(d.familyId),
        String(d.familyName || 'Family'),
        d.familyPhotoUrl || null,
        String(d.inviterId || ''),
        String(d.inviterName || 'Someone'),
        String(d.inviteeId || userId),
        String(d.status || 'pending'),
        String(d.createdAt || new Date().toISOString()),
        d.respondedAt || null
      );
    }

    await Promise.all(
      memDocs.map(async (mDoc) => {
        const md = mDoc.data || {};
        const famId = String(md.familyId || mDoc.id || '');
        if (!famId) return;
        const [famData, famMemData] = await Promise.all([
          fsRestGetDoc(fbToken, `families/${famId}`),
          fsRestGetDoc(fbToken, `families/${famId}/members/${userId}`),
        ]);
        if (famData) upsertFamilyRowFromFs(famId, famData);
        if (famMemData || md) upsertFamilyMemberRowFromFs(famId, userId, famMemData || {}, md);
      })
    );
  } catch {
    // Non-blocking cold-start hydration
  }
}

async function hydrateSingleFamilyIfNeeded(fbToken: string | undefined, familyId: string, userId: string): Promise<void> {
  if (!fbToken || !familyId) return;
  const famExists = db.prepare('SELECT id FROM families WHERE id = ? LIMIT 1').get(familyId);
  const memExists = db.prepare('SELECT user_id FROM family_members WHERE family_id = ? AND user_id = ? LIMIT 1').get(familyId, userId);
  if (famExists && memExists) return;
  try {
    const [famData, famMemData, userMemData] = await Promise.all([
      fsRestGetDoc(fbToken, `families/${familyId}`),
      fsRestGetDoc(fbToken, `families/${familyId}/members/${userId}`),
      fsRestGetDoc(fbToken, `users/${userId}/family_memberships/${familyId}`),
    ]);
    if (famData) upsertFamilyRowFromFs(familyId, famData);
    if (famMemData || userMemData) upsertFamilyMemberRowFromFs(familyId, userId, famMemData || {}, userMemData);
  } catch {}
}

type FamilySubName = 'members' | 'requests' | 'messages' | 'polls' | 'events' | 'lists' | 'albums';

async function hydrateFamilySubcollectionIfNeeded(
  fbToken: string | undefined,
  familyId: string,
  sub: FamilySubName,
  forceIfEmpty = true
): Promise<void> {
  if (!fbToken || !familyId) return;
  const key = `${familyId}:${sub}`;
  const lastAt = hydratedFamilySubMap.get(key) || 0;
  let hasRows = false;
  if (forceIfEmpty) {
    const tbl =
      sub === 'members'
        ? 'family_members'
        : sub === 'requests'
          ? 'family_requests'
          : sub === 'messages'
            ? 'family_messages'
            : sub === 'polls'
              ? 'family_polls'
              : sub === 'events'
                ? 'family_events'
                : sub === 'lists'
                  ? 'family_lists'
                  : 'family_albums';
    const cnt = db.prepare(`SELECT COUNT(*) as cnt FROM ${tbl} WHERE family_id = ?`).get(familyId) as { cnt: number } | undefined;
    hasRows = Number(cnt?.cnt || 0) > 0;
  }
  if (hasRows && Date.now() - lastAt < 20_000) return;
  hydratedFamilySubMap.set(key, Date.now());

  try {
    const docs = await fsRestListCollection(fbToken, `families/${familyId}/${sub}`, 250);
    if (!docs.length) return;
    const nowIso = new Date().toISOString();

    if (sub === 'members') {
      for (const item of docs) {
        upsertFamilyMemberRowFromFs(familyId, String(item.data?.userId || item.id), item.data || {});
      }
    } else if (sub === 'requests') {
      const stmt = db.prepare(`
        INSERT INTO family_requests (family_id, user_id, display_name, username, avatar_url, status, invite_code, created_at, reviewed_at, reviewed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(family_id, user_id) DO UPDATE SET
          display_name = excluded.display_name,
          username = excluded.username,
          avatar_url = excluded.avatar_url,
          invite_code = COALESCE(excluded.invite_code, family_requests.invite_code),
          status = excluded.status,
          created_at = excluded.created_at,
          reviewed_at = excluded.reviewed_at,
          reviewed_by = excluded.reviewed_by
      `);
      for (const item of docs) {
        const d = item.data || {};
        const uid = String(d.userId || item.id);
        stmt.run(
          familyId,
          uid,
          String(d.displayName || 'User'),
          String(d.username || 'user'),
          d.avatarUrl || null,
          String(d.status || 'pending'),
          d.inviteCode || null,
          String(d.createdAt || nowIso),
          d.reviewedAt || null,
          d.reviewedBy || null
        );
      }
    } else if (sub === 'messages') {
      const stmt = db.prepare(`
        INSERT INTO family_messages (
          id, family_id, sender_id, sender_name, sender_username, sender_avatar, sender_role, sender_relation_tag,
          type, content, media_url, media_type, cloudinary_public_id, b2_file_id, b2_file_name, bubble_style,
          reply_to_message_id, reply_to_json, mentions_json, reactions_json, is_pinned, is_deleted,
          deleted_by, deleted_by_role, safe_checkin_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          content = excluded.content,
          reactions_json = excluded.reactions_json,
          is_pinned = excluded.is_pinned,
          is_deleted = excluded.is_deleted,
          deleted_by = excluded.deleted_by,
          deleted_by_role = excluded.deleted_by_role,
          updated_at = excluded.updated_at
      `);
      for (const item of docs) {
        const d = item.data || {};
        const msgId = String(d.id || item.id);
        if (!msgId) continue;
        stmt.run(
          msgId,
          familyId,
          String(d.senderId || 'system'),
          String(d.senderName || 'Member'),
          d.senderUsername || null,
          d.senderAvatar || null,
          d.senderRole || 'member',
          d.senderRelationTag || null,
          String(d.type || 'text'),
          String(d.content || ''),
          d.mediaUrl || null,
          d.mediaType || null,
          d.cloudinaryPublicId || null,
          d.b2FileId || null,
          d.b2FileName || null,
          d.bubbleStyle || null,
          d.replyToMessageId || null,
          d.replyToMessage ? JSON.stringify(d.replyToMessage) : null,
          JSON.stringify(Array.isArray(d.mentions) ? d.mentions : []),
          JSON.stringify(d.reactions && typeof d.reactions === 'object' ? d.reactions : {}),
          d.isPinned ? 1 : 0,
          d.isDeleted ? 1 : 0,
          d.deletedBy || null,
          d.deletedByRole || null,
          d.safeCheckInAt || null,
          String(d.createdAt || nowIso),
          String(d.updatedAt || d.createdAt || nowIso)
        );
      }
    } else if (sub === 'polls') {
      const stmt = db.prepare(`
        INSERT INTO family_polls (
          id, family_id, creator_id, creator_name, question, options_json, allow_multiple, votes_json, is_closed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          votes_json = excluded.votes_json,
          is_closed = excluded.is_closed,
          updated_at = excluded.updated_at
      `);
      for (const item of docs) {
        const d = item.data || {};
        const pid = String(d.id || item.id);
        if (!pid) continue;
        stmt.run(
          pid,
          familyId,
          String(d.creatorId || ''),
          String(d.creatorName || 'Member'),
          String(d.question || ''),
          JSON.stringify(Array.isArray(d.options) ? d.options : []),
          d.allowMultiple ? 1 : 0,
          JSON.stringify(d.votes && typeof d.votes === 'object' ? d.votes : {}),
          d.isClosed ? 1 : 0,
          String(d.createdAt || nowIso),
          String(d.updatedAt || d.createdAt || nowIso)
        );
      }
    } else if (sub === 'events') {
      const stmt = db.prepare(`
        INSERT INTO family_events (
          id, family_id, creator_id, creator_name, title, description, location, starts_at, rsvps_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          description = excluded.description,
          location = excluded.location,
          starts_at = excluded.starts_at,
          rsvps_json = excluded.rsvps_json,
          updated_at = excluded.updated_at
      `);
      for (const item of docs) {
        const d = item.data || {};
        const eid = String(d.id || item.id);
        if (!eid) continue;
        stmt.run(
          eid,
          familyId,
          String(d.creatorId || ''),
          String(d.creatorName || 'Member'),
          String(d.title || ''),
          String(d.description || ''),
          String(d.location || ''),
          String(d.startsAt || nowIso),
          JSON.stringify(d.rsvps && typeof d.rsvps === 'object' ? d.rsvps : {}),
          String(d.createdAt || nowIso),
          String(d.updatedAt || d.createdAt || nowIso)
        );
      }
    } else if (sub === 'lists') {
      const stmt = db.prepare(`
        INSERT INTO family_lists (
          id, family_id, creator_id, creator_name, title, items_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          items_json = excluded.items_json,
          updated_at = excluded.updated_at
      `);
      for (const item of docs) {
        const d = item.data || {};
        const lid = String(d.id || item.id);
        if (!lid) continue;
        stmt.run(
          lid,
          familyId,
          String(d.creatorId || ''),
          String(d.creatorName || 'Member'),
          String(d.title || ''),
          JSON.stringify(Array.isArray(d.items) ? d.items : []),
          String(d.createdAt || nowIso),
          String(d.updatedAt || d.createdAt || nowIso)
        );
      }
    } else if (sub === 'albums') {
      const stmt = db.prepare(`
        INSERT INTO family_albums (
          id, family_id, uploader_id, uploader_name, uploader_avatar_url, media_url, cloudinary_public_id, b2_file_id, caption, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `);
      for (const item of docs) {
        const d = item.data || {};
        const aid = String(d.id || item.id);
        if (!aid || !d.mediaUrl) continue;
        stmt.run(
          aid,
          familyId,
          String(d.uploaderId || ''),
          String(d.uploaderName || 'Member'),
          d.uploaderAvatarUrl || null,
          String(d.mediaUrl),
          d.cloudinaryPublicId || null,
          d.b2FileId || null,
          String(d.caption || ''),
          String(d.createdAt || nowIso)
        );
      }
    }
  } catch {}
}

function insertNotificationRow(params: {
  userId: string;
  actorId: string;
  type: string;
  title: string;
  message: string;
  referenceId?: string | null;
  fbToken?: string;
}) {
  const notifId = `fnotif_${generateId().replace(/-/g, '').slice(0, 20)}`;
  const nowIso = new Date().toISOString();
  const actor = params.actorId && params.actorId !== 'system' ? getProfileById(params.actorId) : null;
  db.prepare(`
    INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    notifId,
    params.userId,
    params.actorId,
    params.type,
    params.title.slice(0, 140),
    params.message.slice(0, 320),
    params.referenceId || null,
    actor ? JSON.stringify(actor) : null,
    nowIso
  );

  const effectiveTok =
    params.fbToken || (params.actorId !== 'system' ? getCachedUserFirebaseToken(params.actorId)?.idToken : undefined);
  if (effectiveTok) {
    const fsPayload: Record<string, any> = {
      id: notifId,
      userId: params.userId,
      actorId: params.actorId,
      type: params.type,
      title: params.title.slice(0, 160),
      message: params.message.slice(0, 1000),
      isRead: false,
      createdAt: nowIso,
    };
    if (params.referenceId) fsPayload.referenceId = params.referenceId;
    if (actor) {
      if (actor.display_name) fsPayload.actorDisplayName = actor.display_name.slice(0, 80);
      if (actor.username) fsPayload.actorUsername = actor.username.slice(0, 32);
      if (actor.avatar_url) fsPayload.actorAvatarUrl = actor.avatar_url.slice(0, 1024);
    }
    void fsRestSetOrPatchDoc(effectiveTok, `users/${params.userId}/notifications/${notifId}`, fsPayload, {
      createOnly: true,
      serverTimestampKeys: ['createdAt'],
    });
  }
}

function insertSystemMessage(familyId: string, text: string, fbToken?: string) {
  const nowIso = new Date().toISOString();
  const msgId = `fmsg_${generateId().replace(/-/g, '').slice(0, 20)}`;
  db.prepare(`
    INSERT INTO family_messages (
      id, family_id, sender_id, sender_name, type, content,
      mentions_json, reactions_json, is_pinned, is_deleted, created_at, updated_at
    ) VALUES (?, ?, 'system', 'System', 'system', ?, '[]', '{}', 0, 0, ?, ?)
  `).run(msgId, familyId, text, nowIso, nowIso);

  db.prepare(`
    UPDATE families SET
      last_message_id = ?,
      last_message_text = ?,
      last_message_sender_id = 'system',
      last_message_sender_name = 'System',
      last_message_at = ?,
      updated_at = ?
    WHERE id = ?
  `).run(msgId, text, nowIso, nowIso, familyId);

  if (fbToken) {
    void fsRestSetOrPatchDoc(
      fbToken,
      `families/${familyId}/messages/${msgId}`,
      {
        id: msgId,
        familyId,
        senderId: 'system',
        senderName: 'System',
        type: 'system',
        content: text.slice(0, 500),
        mentions: [],
        reactions: {},
        isPinned: false,
        isDeleted: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      { createOnly: true }
    );
    void fsRestSetOrPatchDoc(
      fbToken,
      `families/${familyId}`,
      {
        lastMessageId: msgId,
        lastMessageText: text.slice(0, 500),
        lastMessageSenderId: 'system',
        lastMessageSenderName: 'System',
        lastMessageAt: nowIso,
        updatedAt: nowIso,
      },
      {
        updateMask: [
          'lastMessageId',
          'lastMessageText',
          'lastMessageSenderId',
          'lastMessageSenderName',
          'lastMessageAt',
          'updatedAt',
        ],
        timestampKeys: ['lastMessageAt', 'updatedAt'],
      }
    );
  }

  return msgId;
}

function recalcFamilyMemberCount(familyId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM family_members WHERE family_id = ? AND status = 'active'")
    .get(familyId) as { cnt: number };
  const cnt = Number(row?.cnt || 0);
  db.prepare('UPDATE families SET member_count = ?, updated_at = ? WHERE id = ?').run(
    cnt,
    new Date().toISOString(),
    familyId
  );
  return cnt;
}

function formatMessageRow(row: any, seenCountMap?: Map<string, number>) {
  const replyTo = safeJsonParse<any>(row.reply_to_json, null);
  return {
    id: row.id,
    familyId: row.family_id,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderUsername: row.sender_username || null,
    senderAvatar: row.sender_avatar || null,
    senderVerified: Boolean(row.live_sender_verified),
    senderRole: row.sender_role || 'member',
    senderRelationTag: row.sender_relation_tag || null,
    type: row.type,
    content: row.is_deleted ? 'This message was deleted' : row.content,
    mediaUrl: row.is_deleted ? null : row.media_url || null,
    mediaType: row.is_deleted ? null : row.media_type || null,
    cloudinaryPublicId: row.is_deleted ? null : row.cloudinary_public_id || null,
    b2FileId: row.is_deleted ? null : row.b2_file_id || null,
    b2FileName: row.is_deleted ? null : row.b2_file_name || null,
    bubbleStyle: row.is_deleted
      ? null
      : row.bubble_style && isValidBubbleId(row.bubble_style)
        ? row.bubble_style
        : null,
    replyToMessageId: row.reply_to_message_id || null,
    replyToMessage: replyTo,
    mentions: safeJsonParse<string[]>(row.mentions_json, []),
    reactions: row.is_deleted ? {} : safeJsonParse<Record<string, string[]>>(row.reactions_json, {}),
    isPinned: Boolean(row.is_pinned),
    isDeleted: Boolean(row.is_deleted),
    deletedBy: row.deleted_by || null,
    deletedByRole: row.deleted_by_role || null,
    safeCheckInAt: row.safe_checkin_at || null,
    seenCount: seenCountMap ? Number(seenCountMap.get(row.id) || 0) : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createFamilyRouter(requireAuth: express.RequestHandler) {
  const router = express.Router();
  router.use(requireAuth);

  // Guard helper inside router: restricted accounts cannot perform write operations
  function rejectIfRestricted(req: express.Request, res: express.Response): boolean {
    const userRow = (req as any).authUserRow as DbUserRow | undefined;
    if (userRow?.status === 'restricted') {
      res.status(403).json({
        error: 'Your account is temporarily restricted from sending messages or managing Family groups.',
        code: 'ACCOUNT_RESTRICTED',
      });
      return true;
    }
    return false;
  }

  function getActiveMembership(familyId: string, userId: string) {
    return db
      .prepare('SELECT * FROM family_members WHERE family_id = ? AND user_id = ? LIMIT 1')
      .get(familyId, userId) as any;
  }

  // 1. List user's Families + pending invites
  router.get('/my', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateUserFamiliesFromFirestoreIfNeeded(fbToken, userId);
      const memberRows = db
        .prepare(`
          SELECT fm.*, f.id as f_id, f.name, f.photo_url, f.owner_id, f.member_count, f.max_members,
                 f.join_approval_required, f.only_admins_can_send, f.invite_code, f.invite_link_enabled,
                 f.pinned_messages_json, f.last_message_id, f.last_message_text, f.last_message_sender_id,
                 f.last_message_sender_name, f.last_message_at, f.is_suspended, f.suspended_reason,
                 f.created_at as f_created_at, f.updated_at as f_updated_at
          FROM family_members fm
          INNER JOIN families f ON f.id = fm.family_id
          WHERE fm.user_id = ? AND fm.status IN ('active', 'pending')
          ORDER BY COALESCE(f.last_message_at, f.updated_at) DESC
        `)
        .all(userId) as any[];

      const memberships = memberRows.map((row) => {
        const isPrivileged = row.status === 'active' && (row.role === 'owner' || row.role === 'admin');
        const unreadCount =
          row.status === 'active'
            ? computeUnreadCount(row.family_id, userId, row.last_read_at, row.cleared_at, row.joined_at)
            : 0;
        const familyObj = formatFamilyRow(
          {
            id: row.f_id,
            name: row.name,
            photo_url: row.photo_url,
            owner_id: row.owner_id,
            member_count: row.member_count,
            max_members: row.max_members,
            join_approval_required: row.join_approval_required,
            only_admins_can_send: row.only_admins_can_send,
            invite_code: row.invite_code,
            invite_link_enabled: row.invite_link_enabled,
            pinned_messages_json: row.pinned_messages_json,
            last_message_id: row.last_message_id,
            last_message_text: row.last_message_text,
            last_message_sender_id: row.last_message_sender_id,
            last_message_sender_name: row.last_message_sender_name,
            last_message_at: row.last_message_at,
            is_suspended: row.is_suspended,
            suspended_reason: row.suspended_reason,
            created_at: row.f_created_at,
            updated_at: row.f_updated_at,
          },
          isPrivileged
        );

        return {
          familyId: row.family_id,
          userId: row.user_id,
          role: row.role,
          status: row.status,
          relationTag: row.relation_tag || null,
          mutedUntil: row.muted_until || null,
          isMutedAlways: Boolean(row.is_muted_always),
          lastReadAt: row.last_read_at || null,
          clearedAt: row.cleared_at || null,
          unreadCount,
          joinedAt: row.joined_at,
          updatedAt: row.updated_at,
          family: familyObj,
        };
      });

      const invites = db
        .prepare(
          `SELECT * FROM family_invites
           WHERE invitee_id = ? AND status = 'pending'
           ORDER BY created_at DESC LIMIT 50`
        )
        .all(userId)
        .map((inv: any) => ({
          id: inv.id,
          familyId: inv.family_id,
          familyName: inv.family_name,
          familyPhotoUrl: inv.family_photo_url || null,
          inviterId: inv.inviter_id,
          inviterName: inv.inviter_name,
          inviteeId: inv.invitee_id,
          status: inv.status,
          createdAt: inv.created_at,
          respondedAt: inv.responded_at || null,
        }));

      return res.json({ memberships, invites });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load Families' });
    }
  });

  // 2. Create Family
  router.post('/', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { name, photoUrl, joinApprovalRequired, relationTag } = req.body || {};

      const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
      if (!cleanName) {
        return res.status(400).json({ error: 'Family name is required.' });
      }
      const matchedNameWords = findMatchedBannedWords(cleanName).filter((w) => w.action === 'block');
      if (matchedNameWords.length > 0) {
        return res.status(400).json({ error: 'Family name contains a restricted word.' });
      }
      const cleanPhoto = typeof photoUrl === 'string' && photoUrl.trim() ? photoUrl.trim().slice(0, 500) : null;
      const cleanRelation = typeof relationTag === 'string' && relationTag.trim() ? relationTag.trim().slice(0, 32) : null;
      const approvalFlag = joinApprovalRequired === undefined ? 1 : joinApprovalRequired ? 1 : 0;

      const profile = getProfileById(userId);
      const nowIso = new Date().toISOString();
      const familyId = `fam_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const inviteCode = generateInviteCode();
      const sysMsgId = `fmsg_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const ownerDisplay = profile?.display_name || profile?.username || 'Owner';
      const welcomeText = `${ownerDisplay} created "${cleanName}"`;

      db.exec('BEGIN');
      try {
        db.prepare(`
          INSERT INTO families (
            id, name, photo_url, owner_id, member_count, max_members,
            join_approval_required, only_admins_can_send, invite_code, invite_link_enabled,
            pinned_messages_json, last_message_id, last_message_text, last_message_sender_id,
            last_message_sender_name, last_message_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, 1, '[]', ?, ?, 'system', 'System', ?, ?, ?)
        `).run(
          familyId,
          cleanName,
          cleanPhoto,
          userId,
          MAX_MEMBERS,
          approvalFlag,
          inviteCode,
          sysMsgId,
          welcomeText,
          nowIso,
          nowIso,
          nowIso
        );

        db.prepare(`
          INSERT INTO family_members (
            family_id, user_id, role, status, relation_tag, display_name, username, avatar_url,
            muted_until, is_muted_always, last_read_at, joined_at, updated_at
          ) VALUES (?, ?, 'owner', 'active', ?, ?, ?, ?, NULL, 0, ?, ?, ?)
        `).run(
          familyId,
          userId,
          cleanRelation,
          ownerDisplay,
          profile?.username || 'user',
          profile?.avatar_url || null,
          nowIso,
          nowIso,
          nowIso
        );

        db.prepare(`
          INSERT INTO family_messages (
            id, family_id, sender_id, sender_name, type, content,
            mentions_json, reactions_json, is_pinned, is_deleted, created_at, updated_at
          ) VALUES (?, ?, 'system', 'System', 'system', ?, '[]', '{}', 0, 0, ?, ?)
        `).run(sysMsgId, familyId, welcomeText, nowIso, nowIso);

        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const famRow = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
      const memRow = db.prepare('SELECT * FROM family_members WHERE family_id = ? AND user_id = ?').get(familyId, userId) as any;

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        const committedCount = await fsRestCommitBatchWrites(fbToken, [
          {
            docPath: `families/${familyId}`,
            fields: {
              id: familyId,
              name: cleanName,
              photoUrl: cleanPhoto,
              ownerId: userId,
              memberCount: 1,
              maxMembers: MAX_MEMBERS,
              joinApprovalRequired: Boolean(approvalFlag),
              onlyAdminsCanSend: false,
              inviteCode,
              inviteLinkEnabled: true,
              pinnedMessages: [],
              lastMessageId: sysMsgId,
              lastMessageText: welcomeText,
              lastMessageSenderId: 'system',
              lastMessageSenderName: 'System',
              lastMessageAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['lastMessageAt', 'createdAt', 'updatedAt'],
          },
          {
            docPath: `families/${familyId}/members/${userId}`,
            fields: {
              userId,
              familyId,
              role: 'owner',
              status: 'active',
              relationTag: cleanRelation,
              displayName: ownerDisplay,
              displayNameLower: ownerDisplay.toLowerCase(),
              username: profile?.username || 'user',
              avatarUrl: profile?.avatar_url || null,
              isVerified: Boolean(profile?.is_verified),
              joinedAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['joinedAt', 'updatedAt'],
          },
          {
            docPath: `users/${userId}/family_memberships/${familyId}`,
            fields: {
              familyId,
              userId,
              role: 'owner',
              status: 'active',
              relationTag: cleanRelation,
              mutedUntil: null,
              isMutedAlways: false,
              lastReadAt: nowIso,
              clearedAt: null,
              joinedAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['lastReadAt', 'joinedAt', 'updatedAt'],
          },
          {
            docPath: `family_invite_links/${inviteCode}`,
            fields: {
              code: inviteCode,
              familyId,
              familyName: cleanName,
              photoUrl: cleanPhoto,
              memberCount: 1,
              maxMembers: MAX_MEMBERS,
              joinApprovalRequired: Boolean(approvalFlag),
              enabled: true,
              updatedAt: nowIso,
            },
            timestampKeys: ['updatedAt'],
          },
          {
            docPath: `families/${familyId}/messages/${sysMsgId}`,
            fields: {
              id: sysMsgId,
              familyId,
              senderId: 'system',
              senderName: 'System',
              type: 'system',
              content: welcomeText,
              mentions: [],
              reactions: {},
              isPinned: false,
              isDeleted: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['createdAt', 'updatedAt'],
          },
        ]);
        if (committedCount === 0) {
          console.warn(`[FamilyCreate] Firestore batch write returned 0 for family ${familyId}`);
        }
      }

      return res.json({
        family: formatFamilyRow(famRow, true),
        membership: {
          familyId,
          userId,
          role: 'owner',
          status: 'active',
          relationTag: cleanRelation,
          mutedUntil: null,
          isMutedAlways: false,
          lastReadAt: memRow?.last_read_at || nowIso,
          clearedAt: null,
          unreadCount: 0,
          joinedAt: nowIso,
          updatedAt: nowIso,
          family: formatFamilyRow(famRow, true),
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to create Family' });
    }
  });

  // 3. Lookup Family by Invite Code
  router.get('/by-invite/:code', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const code = String(req.params.code || '').trim();
      if (!code) return res.status(400).json({ error: 'Invite code is required.' });

      let fam = db
        .prepare('SELECT * FROM families WHERE invite_code = ? AND invite_link_enabled = 1 LIMIT 1')
        .get(code) as any;

      if (!fam) {
        const fbToken = resolveReqFbToken(req, userId);
        if (fbToken) {
          const linkDoc = await fsRestGetDoc(fbToken, `family_invite_links/${code}`);
          if (linkDoc?.enabled && linkDoc?.familyId) {
            const fsFam = await fsRestGetDoc(fbToken, `families/${String(linkDoc.familyId)}`);
            if (fsFam && fsFam.inviteLinkEnabled !== false && fsFam.inviteCode === code) {
              upsertFamilyRowFromFs(String(linkDoc.familyId), fsFam);
              const fsMem = await fsRestGetDoc(fbToken, `families/${String(linkDoc.familyId)}/members/${userId}`);
              if (fsMem) upsertFamilyMemberRowFromFs(String(linkDoc.familyId), userId, fsMem);
              fam = db.prepare('SELECT * FROM families WHERE id = ? LIMIT 1').get(String(linkDoc.familyId));
            }
          }
        }
      }

      if (!fam) {
        return res.status(404).json({ error: 'Invite link is invalid or has been disabled.' });
      }

      const mem = getActiveMembership(fam.id, userId);
      return res.json({
        family: {
          id: fam.id,
          name: fam.name,
          photoUrl: fam.photo_url || null,
          memberCount: Number(fam.member_count || 0),
          maxMembers: Number(fam.max_members || MAX_MEMBERS),
          joinApprovalRequired: Boolean(fam.join_approval_required),
        },
        membershipStatus: mem?.status || null,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to look up invite link' });
    }
  });

  // 4. Join via Invite Code
  router.post('/join-by-code', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const fbToken = resolveReqFbToken(req, userId);
      const code = String(req.body?.code || '').trim();
      if (!code) return res.status(400).json({ error: 'Invite code is required.' });

      let fam = db
        .prepare('SELECT * FROM families WHERE invite_code = ? AND invite_link_enabled = 1 LIMIT 1')
        .get(code) as any;

      if (!fam && fbToken) {
        const linkDoc = await fsRestGetDoc(fbToken, `family_invite_links/${code}`);
        if (linkDoc?.enabled && linkDoc?.familyId) {
          const fsFam = await fsRestGetDoc(fbToken, `families/${String(linkDoc.familyId)}`);
          if (fsFam && fsFam.inviteLinkEnabled !== false && fsFam.inviteCode === code) {
            upsertFamilyRowFromFs(String(linkDoc.familyId), fsFam);
            const fsMem = await fsRestGetDoc(fbToken, `families/${String(linkDoc.familyId)}/members/${userId}`);
            if (fsMem) upsertFamilyMemberRowFromFs(String(linkDoc.familyId), userId, fsMem);
            fam = db.prepare('SELECT * FROM families WHERE id = ? LIMIT 1').get(String(linkDoc.familyId));
          }
        }
      }

      if (!fam) {
        return res.status(404).json({ error: 'This invite link is invalid, reset, or disabled.' });
      }
      if (fam.is_suspended) {
        return res.status(403).json({
          error: fam.suspended_reason ? `This Family is suspended: ${fam.suspended_reason}` : 'This Family has been suspended by an administrator.',
          code: 'FAMILY_SUSPENDED',
        });
      }

      const existing = getActiveMembership(fam.id, userId);
      if (existing?.status === 'active') {
        return res.json({
          status: 'active',
          family: formatFamilyRow(fam, existing.role === 'owner' || existing.role === 'admin'),
        });
      }
      if (existing?.status === 'pending') {
        const reqRow = db
          .prepare("SELECT status FROM family_requests WHERE family_id = ? AND user_id = ? LIMIT 1")
          .get(fam.id, userId) as { status?: string } | undefined;
        if (reqRow?.status !== 'pending') {
          const prof = getProfileById(userId);
          const reqDisplayName = prof?.display_name || prof?.username || 'Member';
          const reqUsername = prof?.username || 'user';
          const reqAvatarUrl = prof?.avatar_url || null;
          const reqNowIso = new Date().toISOString();
          db.prepare(`
            INSERT INTO family_requests (family_id, user_id, display_name, username, avatar_url, status, invite_code, created_at)
            VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
            ON CONFLICT(family_id, user_id) DO UPDATE SET
              display_name = excluded.display_name,
              username = excluded.username,
              avatar_url = excluded.avatar_url,
              status = 'pending',
              invite_code = excluded.invite_code,
              created_at = excluded.created_at,
              reviewed_at = NULL,
              reviewed_by = NULL
          `).run(fam.id, userId, reqDisplayName, reqUsername, reqAvatarUrl, code, reqNowIso);

          const adminIds = new Set<string>(
            (
              db
                .prepare("SELECT user_id FROM family_members WHERE family_id = ? AND status = 'active' AND role IN ('owner', 'admin')")
                .all(fam.id) as Array<{ user_id: string }>
            ).map((a) => a.user_id)
          );
          if (fam.owner_id) adminIds.add(String(fam.owner_id));
          adminIds.delete(userId);
          for (const adminId of adminIds) {
            insertNotificationRow({
              userId: adminId,
              actorId: userId,
              type: 'family_join_request',
              title: `Join request: ${fam.name}`,
              message: `${reqDisplayName} (@${reqUsername}) requested to join ${fam.name}.`,
              referenceId: fam.id,
              fbToken,
            });
          }
        }
        return res.json({
          status: 'pending',
          familyId: fam.id,
          familyName: fam.name,
          family: formatFamilyRow(fam, false),
        });
      }
      if (existing?.status === 'removed') {
        return res.status(403).json({
          error: 'You were removed from this Family and cannot rejoin until an Owner or Admin allows you again.',
          code: 'FAMILY_REMOVED',
        });
      }

      if (Number(fam.member_count || 0) >= MAX_MEMBERS) {
        return res.status(400).json({ error: `This Family has reached the maximum of ${MAX_MEMBERS} members.` });
      }

      const profile = getProfileById(userId);
      const displayName = profile?.display_name || profile?.username || 'Member';
      const username = profile?.username || 'user';
      const avatarUrl = profile?.avatar_url || null;
      const nowIso = new Date().toISOString();

      if (fam.join_approval_required) {
        db.prepare(`
          INSERT INTO family_requests (family_id, user_id, display_name, username, avatar_url, status, invite_code, created_at)
          VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
          ON CONFLICT(family_id, user_id) DO UPDATE SET
            display_name = excluded.display_name,
            username = excluded.username,
            avatar_url = excluded.avatar_url,
            status = 'pending',
            invite_code = excluded.invite_code,
            created_at = excluded.created_at,
            reviewed_at = NULL,
            reviewed_by = NULL
        `).run(fam.id, userId, displayName, username, avatarUrl, code, nowIso);

        db.prepare(`
          INSERT INTO family_members (
            family_id, user_id, role, status, display_name, username, avatar_url, joined_at, updated_at
          ) VALUES (?, ?, 'member', 'pending', ?, ?, ?, ?, ?)
          ON CONFLICT(family_id, user_id) DO UPDATE SET
            status = 'pending',
            display_name = excluded.display_name,
            username = excluded.username,
            avatar_url = excluded.avatar_url,
            updated_at = excluded.updated_at
        `).run(fam.id, userId, displayName, username, avatarUrl, nowIso, nowIso);

        // Notify Owner & Admins
        const adminIds = new Set<string>(
          (
            db
              .prepare("SELECT user_id FROM family_members WHERE family_id = ? AND status = 'active' AND role IN ('owner', 'admin')")
              .all(fam.id) as Array<{ user_id: string }>
          ).map((a) => a.user_id)
        );
        if (fam.owner_id) adminIds.add(String(fam.owner_id));
        adminIds.delete(userId);
        for (const adminId of adminIds) {
          insertNotificationRow({
            userId: adminId,
            actorId: userId,
            type: 'family_join_request',
            title: `Join request: ${fam.name}`,
            message: `${displayName} (@${username}) requested to join ${fam.name}.`,
            referenceId: fam.id,
            fbToken,
          });
        }

        if (fbToken) {
          await fsRestCommitBatchWrites(fbToken, [
            {
              docPath: `families/${fam.id}/requests/${userId}`,
              fields: {
                userId,
                familyId: fam.id,
                displayName,
                username,
                avatarUrl,
                status: 'pending',
                inviteCode: code,
                createdAt: nowIso,
              },
              timestampKeys: ['createdAt'],
            },
            {
              docPath: `families/${fam.id}/members/${userId}`,
              fields: {
                userId,
                familyId: fam.id,
                role: 'member',
                status: 'pending',
                inviteCode: code,
                displayName,
                displayNameLower: displayName.toLowerCase(),
                username,
                avatarUrl,
                isVerified: Boolean(profile?.is_verified),
                joinedAt: nowIso,
                updatedAt: nowIso,
              },
              timestampKeys: ['joinedAt', 'updatedAt'],
            },
            {
              docPath: `users/${userId}/family_memberships/${fam.id}`,
              fields: {
                familyId: fam.id,
                userId,
                role: 'member',
                status: 'pending',
                isMutedAlways: Number(fam.member_count || 0) >= LARGE_FAMILY_THRESHOLD,
                joinedAt: nowIso,
                updatedAt: nowIso,
              },
              timestampKeys: ['joinedAt', 'updatedAt'],
            },
          ]).catch(() => 0);
        }

        return res.json({ status: 'pending', familyId: fam.id, familyName: fam.name });
      }

      // Direct join (Join approval OFF)
      const autoMute = Number(fam.member_count || 0) >= LARGE_FAMILY_THRESHOLD ? 1 : 0;
      db.prepare(`
        INSERT INTO family_members (
          family_id, user_id, role, status, display_name, username, avatar_url,
          muted_until, is_muted_always, last_read_at, joined_at, updated_at
        ) VALUES (?, ?, 'member', 'active', ?, ?, ?, NULL, ?, ?, ?, ?)
        ON CONFLICT(family_id, user_id) DO UPDATE SET
          role = 'member',
          status = 'active',
          display_name = excluded.display_name,
          username = excluded.username,
          avatar_url = excluded.avatar_url,
          is_muted_always = excluded.is_muted_always,
          last_read_at = excluded.last_read_at,
          joined_at = excluded.joined_at,
          updated_at = excluded.updated_at,
          removed_at = NULL,
          removed_by = NULL
      `).run(fam.id, userId, displayName, username, avatarUrl, autoMute, nowIso, nowIso, nowIso);

      const newCount = recalcFamilyMemberCount(fam.id);
      if (fbToken) {
        await fsRestCommitBatchWrites(fbToken, [
          {
            docPath: `families/${fam.id}/members/${userId}`,
            fields: {
              userId,
              familyId: fam.id,
              role: 'member',
              status: 'active',
              inviteCode: code,
              displayName,
              displayNameLower: displayName.toLowerCase(),
              username,
              avatarUrl,
              isVerified: Boolean(profile?.is_verified),
              joinedAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['joinedAt', 'updatedAt'],
          },
          {
            docPath: `users/${userId}/family_memberships/${fam.id}`,
            fields: {
              familyId: fam.id,
              userId,
              role: 'member',
              status: 'active',
              isMutedAlways: Boolean(autoMute),
              lastReadAt: nowIso,
              joinedAt: nowIso,
              updatedAt: nowIso,
            },
            timestampKeys: ['lastReadAt', 'joinedAt', 'updatedAt'],
          },
          {
            docPath: `families/${fam.id}`,
            fields: { updatedAt: nowIso },
            timestampKeys: ['updatedAt'],
            updateMask: ['updatedAt'],
            incrementFields: { memberCount: 1 },
          },
        ]).catch(() => 0);
      }
      insertSystemMessage(fam.id, `${displayName} joined via invite link`, fbToken);

      const updatedFam = db.prepare('SELECT * FROM families WHERE id = ?').get(fam.id);
      return res.json({ status: 'active', family: formatFamilyRow(updatedFam, false) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to join Family' });
    }
  });

  // 5. Respond to a direct Family Invite
  router.post('/invites/:inviteId/respond', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const fbToken = resolveReqFbToken(req, userId);
      const { inviteId } = req.params;
      const action = String(req.body?.action || '').trim().toLowerCase();
      if (action !== 'accept' && action !== 'decline') {
        return res.status(400).json({ error: 'action must be accept or decline.' });
      }
      if (action === 'accept' && rejectIfRestricted(req, res)) return;

      await hydrateUserFamiliesFromFirestoreIfNeeded(fbToken, userId);

      const invite = db
        .prepare('SELECT * FROM family_invites WHERE id = ? AND invitee_id = ? LIMIT 1')
        .get(inviteId, userId) as any;
      if (!invite) {
        return res.status(404).json({ error: 'Invite not found.' });
      }
      if (invite.status !== 'pending') {
        return res.json({ success: true, status: invite.status, familyId: invite.family_id });
      }

      const nowIso = new Date().toISOString();
      if (action === 'decline') {
        db.prepare("UPDATE family_invites SET status = 'declined', responded_at = ? WHERE id = ?").run(nowIso, inviteId);
        if (fbToken) {
          void fsRestSetOrPatchDoc(
            fbToken,
            `users/${userId}/family_invites/${inviteId}`,
            { status: 'declined', respondedAt: nowIso },
            { updateMask: ['status', 'respondedAt'] }
          );
        }
        return res.json({ success: true, status: 'declined' });
      }

      let fam = db.prepare('SELECT * FROM families WHERE id = ? LIMIT 1').get(invite.family_id) as any;
      if (!fam && fbToken) {
        const fsFam = await fsRestGetDoc(fbToken, `families/${invite.family_id}`);
        if (fsFam) {
          upsertFamilyRowFromFs(invite.family_id, fsFam);
          fam = db.prepare('SELECT * FROM families WHERE id = ? LIMIT 1').get(invite.family_id);
        }
      }
      if (!fam) {
        db.prepare("UPDATE family_invites SET status = 'declined', responded_at = ? WHERE id = ?").run(nowIso, inviteId);
        if (fbToken) {
          void fsRestSetOrPatchDoc(
            fbToken,
            `users/${userId}/family_invites/${inviteId}`,
            { status: 'declined', respondedAt: nowIso },
            { updateMask: ['status', 'respondedAt'] }
          );
        }
        return res.status(404).json({ error: 'This Family no longer exists.' });
      }

      const existing = getActiveMembership(fam.id, userId);
      if (existing?.status === 'pending') {
        return res.status(409).json({
          error: 'Your join request is still pending approval from an Owner or Admin.',
          code: 'FAMILY_REQUEST_PENDING',
        });
      }
      if (existing?.status === 'removed') {
        return res.status(403).json({
          error: 'You were removed from this Family and cannot join until an Owner or Admin allows you again.',
        });
      }

      if (existing?.status !== 'active' && Number(fam.member_count || 0) >= MAX_MEMBERS) {
        return res.status(400).json({ error: `This Family has reached the ${MAX_MEMBERS} member limit.` });
      }

      const profile = getProfileById(userId);
      const displayName = profile?.display_name || profile?.username || 'Member';
      const username = profile?.username || 'user';
      const autoMute = Number(fam.member_count || 0) >= LARGE_FAMILY_THRESHOLD ? 1 : 0;

      db.exec('BEGIN');
      try {
        db.prepare("UPDATE family_invites SET status = 'accepted', responded_at = ? WHERE id = ?").run(nowIso, inviteId);

        if (existing?.status !== 'active') {
          db.prepare(`
            INSERT INTO family_members (
              family_id, user_id, role, status, display_name, username, avatar_url,
              muted_until, is_muted_always, last_read_at, joined_at, updated_at
            ) VALUES (?, ?, 'member', 'active', ?, ?, ?, NULL, ?, ?, ?, ?)
            ON CONFLICT(family_id, user_id) DO UPDATE SET
              role = 'member',
              status = 'active',
              display_name = excluded.display_name,
              username = excluded.username,
              avatar_url = excluded.avatar_url,
              is_muted_always = excluded.is_muted_always,
              last_read_at = excluded.last_read_at,
              joined_at = excluded.joined_at,
              updated_at = excluded.updated_at,
              removed_at = NULL,
              removed_by = NULL
          `).run(fam.id, userId, displayName, username, profile?.avatar_url || null, autoMute, nowIso, nowIso, nowIso);

          db.prepare("DELETE FROM family_requests WHERE family_id = ? AND user_id = ?").run(fam.id, userId);
          recalcFamilyMemberCount(fam.id);
          insertSystemMessage(fam.id, `${invite.inviter_name} added ${displayName}`, fbToken);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const updatedFam = db.prepare('SELECT * FROM families WHERE id = ?').get(fam.id) as any;
      if (fbToken) {
        if (existing?.status !== 'active') {
          void fsRestCommitBatchWrites(fbToken, [
            {
              docPath: `users/${userId}/family_invites/${inviteId}`,
              fields: { status: 'accepted', respondedAt: nowIso },
              timestampKeys: ['respondedAt'],
              updateMask: ['status', 'respondedAt'],
            },
            {
              docPath: `families/${fam.id}/members/${userId}`,
              fields: {
                userId,
                familyId: fam.id,
                role: 'member',
                status: 'active',
                inviteId,
                displayName,
                displayNameLower: displayName.toLowerCase(),
                username,
                avatarUrl: profile?.avatar_url || null,
                isVerified: Boolean(profile?.is_verified),
                joinedAt: nowIso,
                updatedAt: nowIso,
              },
              timestampKeys: ['joinedAt', 'updatedAt'],
            },
            {
              docPath: `users/${userId}/family_memberships/${fam.id}`,
              fields: {
                familyId: fam.id,
                userId,
                role: 'member',
                status: 'active',
                isMutedAlways: Boolean(autoMute),
                lastReadAt: nowIso,
                joinedAt: nowIso,
                updatedAt: nowIso,
              },
              timestampKeys: ['lastReadAt', 'joinedAt', 'updatedAt'],
            },
            {
              docPath: `families/${fam.id}`,
              fields: { updatedAt: nowIso },
              timestampKeys: ['updatedAt'],
              updateMask: ['updatedAt'],
              incrementFields: { memberCount: 1 },
            },
          ]);
        } else {
          void fsRestSetOrPatchDoc(
            fbToken,
            `users/${userId}/family_invites/${inviteId}`,
            { status: 'accepted', respondedAt: nowIso },
            { updateMask: ['status', 'respondedAt'] }
          );
        }
      }
      return res.json({ success: true, status: 'accepted', familyId: fam.id, family: formatFamilyRow(updatedFam, false) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to respond to invite' });
    }
  });

  // 6. Get single Family detail + current user's membership
  router.get('/:familyId', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      const fam = db.prepare('SELECT * FROM families WHERE id = ? LIMIT 1').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });

      const mem = getActiveMembership(familyId, userId);
      if (!mem) return res.status(403).json({ error: 'You are not a member of this Family.' });
      if (mem.status === 'removed') {
        return res.status(403).json({
          error: 'You were removed from this Family.',
          code: 'FAMILY_REMOVED',
        });
      }

      if (mem.status === 'pending') {
        return res.json({
          family: {
            id: fam.id,
            name: fam.name,
            photoUrl: fam.photo_url || null,
            ownerId: fam.owner_id,
            memberCount: Number(fam.member_count || 0),
            maxMembers: Number(fam.max_members || MAX_MEMBERS),
            joinApprovalRequired: Boolean(fam.join_approval_required),
            onlyAdminsCanSend: Boolean(fam.only_admins_can_send),
            inviteLinkEnabled: Boolean(fam.invite_link_enabled),
            pinnedMessages: [],
            createdAt: fam.created_at,
            updatedAt: fam.updated_at,
          },
          membership: {
            familyId: mem.family_id,
            userId: mem.user_id,
            role: mem.role,
            status: 'pending',
            relationTag: mem.relation_tag || null,
            mutedUntil: mem.muted_until || null,
            isMutedAlways: Boolean(mem.is_muted_always),
            unreadCount: 0,
            joinedAt: mem.joined_at,
            updatedAt: mem.updated_at,
          },
        });
      }

      const isPrivileged = mem.role === 'owner' || mem.role === 'admin';
      return res.json({
        family: formatFamilyRow(fam, isPrivileged),
        membership: {
          familyId: mem.family_id,
          userId: mem.user_id,
          role: mem.role,
          status: mem.status,
          relationTag: mem.relation_tag || null,
          mutedUntil: mem.muted_until || null,
          isMutedAlways: Boolean(mem.is_muted_always),
          lastReadAt: mem.last_read_at || null,
          clearedAt: mem.cleared_at || null,
          unreadCount: computeUnreadCount(familyId, userId, mem.last_read_at, mem.cleared_at, mem.joined_at),
          joinedAt: mem.joined_at,
          updatedAt: mem.updated_at,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load Family' });
    }
  });

  // 7. Update Family name / photo / settings (Owner or Admin)
  router.patch('/:familyId', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can update Family settings.' });
      }
      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });
      if (fam.is_suspended) {
        return res.status(403).json({ error: 'This Family is suspended and cannot be edited.' });
      }

      const { name, photoUrl, joinApprovalRequired, onlyAdminsCanSend } = req.body || {};
      const actor = getProfileById(userId);
      const actorName = actor?.display_name || actor?.username || 'Admin';
      const nowIso = new Date().toISOString();

      const fbToken = resolveReqFbToken(req, userId);
      let nextName = fam.name;
      let nextPhoto = fam.photo_url;
      let nextJoinApproval = Boolean(fam.join_approval_required);
      let nextOnlyAdmins = Boolean(fam.only_admins_can_send);

      if (typeof name === 'string' && name.trim()) {
        const clean = name.trim().slice(0, 80);
        const blockedNameWords = findMatchedBannedWords(clean).filter((w) => w.action === 'block');
        if (blockedNameWords.length > 0) {
          return res.status(400).json({ error: 'Family name contains a restricted word.' });
        }
        if (clean !== fam.name) {
          nextName = clean;
          insertSystemMessage(familyId, `${actorName} renamed the Family to "${clean}"`, fbToken);
        }
      }
      if (photoUrl !== undefined) {
        const cleanPhoto = typeof photoUrl === 'string' && photoUrl.trim() ? photoUrl.trim().slice(0, 500) : null;
        if (cleanPhoto !== fam.photo_url) {
          nextPhoto = cleanPhoto;
          insertSystemMessage(familyId, `${actorName} updated the Family photo`, fbToken);
        }
      }
      if (typeof joinApprovalRequired === 'boolean') {
        // Switching ON -> OFF does NOT auto-approve existing pending requests
        nextJoinApproval = joinApprovalRequired;
      }
      if (typeof onlyAdminsCanSend === 'boolean' && onlyAdminsCanSend !== Boolean(fam.only_admins_can_send)) {
        nextOnlyAdmins = onlyAdminsCanSend;
        insertSystemMessage(
          familyId,
          onlyAdminsCanSend
            ? `${actorName} enabled "Only admins can send messages"`
            : `${actorName} allowed all members to send messages`,
          fbToken
        );
      }

      db.prepare(`
        UPDATE families SET
          name = ?,
          photo_url = ?,
          join_approval_required = ?,
          only_admins_can_send = ?,
          updated_at = ?
        WHERE id = ?
      `).run(nextName, nextPhoto, nextJoinApproval ? 1 : 0, nextOnlyAdmins ? 1 : 0, nowIso, familyId);

      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}`,
          {
            name: nextName,
            photoUrl: nextPhoto,
            joinApprovalRequired: nextJoinApproval,
            onlyAdminsCanSend: nextOnlyAdmins,
            updatedAt: nowIso,
          },
          { updateMask: ['name', 'photoUrl', 'joinApprovalRequired', 'onlyAdminsCanSend', 'updatedAt'] }
        );
        if (fam.invite_code) {
          void fsRestSetOrPatchDoc(
            fbToken,
            `family_invite_links/${fam.invite_code}`,
            {
              familyName: nextName,
              photoUrl: nextPhoto,
              joinApprovalRequired: nextJoinApproval,
              updatedAt: nowIso,
            },
            { updateMask: ['familyName', 'photoUrl', 'joinApprovalRequired', 'updatedAt'] }
          );
        }
      }

      const updated = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
      return res.json({ family: formatFamilyRow(updated, true) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update Family' });
    }
  });

  // 8. Manage Invite Link (create/reset/disable/enable)
  router.post('/:familyId/invite-link', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const fbToken = resolveReqFbToken(req, userId);
      const { familyId } = req.params;
      const action = String(req.body?.action || 'reset').trim().toLowerCase();
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can manage the invite link.' });
      }
      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });

      const nowIso = new Date().toISOString();
      if (action === 'disable') {
        db.prepare('UPDATE families SET invite_link_enabled = 0, updated_at = ? WHERE id = ?').run(nowIso, familyId);
        if (fbToken) {
          void fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { inviteLinkEnabled: false, updatedAt: nowIso }, { updateMask: ['inviteLinkEnabled', 'updatedAt'] });
          if (fam.invite_code) {
            void fsRestGetDocWithStatus(fbToken, `family_invite_links/${fam.invite_code}`).then((res) => {
              if (res.ok && !res.notFound) {
                void fsRestSetOrPatchDoc(fbToken, `family_invite_links/${fam.invite_code}`, { enabled: false, updatedAt: nowIso }, { updateMask: ['enabled', 'updatedAt'] });
              }
            });
          }
        }
      } else if (action === 'enable') {
        const code = fam.invite_code || generateInviteCode();
        db.prepare('UPDATE families SET invite_code = ?, invite_link_enabled = 1, updated_at = ? WHERE id = ?').run(
          code,
          nowIso,
          familyId
        );
        if (fbToken) {
          void fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { inviteCode: code, inviteLinkEnabled: true, updatedAt: nowIso }, { updateMask: ['inviteCode', 'inviteLinkEnabled', 'updatedAt'] });
          void fsRestSetOrPatchDoc(fbToken, `family_invite_links/${code}`, {
            code,
            familyId,
            familyName: fam.name,
            photoUrl: fam.photo_url || null,
            memberCount: Number(fam.member_count || 0),
            maxMembers: Number(fam.max_members || MAX_MEMBERS),
            joinApprovalRequired: Boolean(fam.join_approval_required),
            enabled: true,
            updatedAt: nowIso,
          });
        }
      } else {
        const newCode = generateInviteCode();
        db.prepare('UPDATE families SET invite_code = ?, invite_link_enabled = 1, updated_at = ? WHERE id = ?').run(
          newCode,
          nowIso,
          familyId
        );
        if (fbToken) {
          if (fam.invite_code) void fsRestDeleteDoc(fbToken, `family_invite_links/${fam.invite_code}`);
          void fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { inviteCode: newCode, inviteLinkEnabled: true, updatedAt: nowIso }, { updateMask: ['inviteCode', 'inviteLinkEnabled', 'updatedAt'] });
          void fsRestSetOrPatchDoc(fbToken, `family_invite_links/${newCode}`, {
            code: newCode,
            familyId,
            familyName: fam.name,
            photoUrl: fam.photo_url || null,
            memberCount: Number(fam.member_count || 0),
            maxMembers: Number(fam.max_members || MAX_MEMBERS),
            joinApprovalRequired: Boolean(fam.join_approval_required),
            enabled: true,
            updatedAt: nowIso,
          });
        }
      }

      const updated = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
      return res.json({ family: formatFamilyRow(updated, true) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update invite link' });
    }
  });

  // 9. Paged & Searchable Members (never returns all 5,000 at once)
  router.get('/:familyId/members', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'members', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required to view members.' });
      }

      const fam = db.prepare('SELECT member_count FROM families WHERE id = ?').get(familyId) as { member_count: number } | undefined;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });

      const requestedStatus = String(req.query.status || 'active').trim();
      const targetStatus =
        requestedStatus === 'removed' && (mem.role === 'owner' || mem.role === 'admin') ? 'removed' : 'active';

      const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || '30'), 10) || 30));
      const offset = Math.max(0, parseInt(String(req.query.offset || '0'), 10) || 0);
      const q = String(req.query.q || '').trim().toLowerCase();
      const hidePresence = Number(fam.member_count || 0) > LARGE_FAMILY_THRESHOLD;

      let rows: any[];
      let totalRow: { cnt: number };

      if (q) {
        const pattern = `%${q}%`;
        totalRow = db
          .prepare(`
            SELECT COUNT(*) as cnt FROM family_members fm
            LEFT JOIN profiles p ON p.id = fm.user_id
            WHERE fm.family_id = ? AND fm.status = ?
              AND (LOWER(COALESCE(p.display_name, fm.display_name)) LIKE ?
                   OR LOWER(COALESCE(p.username, fm.username)) LIKE ?
                   OR LOWER(COALESCE(fm.relation_tag, '')) LIKE ?)
          `)
          .get(familyId, targetStatus, pattern, pattern, pattern) as { cnt: number };

        rows = db
          .prepare(`
            SELECT fm.*, p.display_name as live_display_name, p.username as live_username,
                   p.avatar_url as live_avatar_url, p.is_online as live_is_online, p.last_seen as live_last_seen,
                   COALESCE(u.is_verified, p.is_verified, 0) as live_is_verified
            FROM family_members fm
            LEFT JOIN profiles p ON p.id = fm.user_id
            LEFT JOIN users u ON u.id = fm.user_id
            WHERE fm.family_id = ? AND fm.status = ?
              AND (LOWER(COALESCE(p.display_name, fm.display_name)) LIKE ?
                   OR LOWER(COALESCE(p.username, fm.username)) LIKE ?
                   OR LOWER(COALESCE(fm.relation_tag, '')) LIKE ?)
            ORDER BY
              CASE fm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
              LOWER(COALESCE(p.display_name, fm.display_name)) ASC
            LIMIT ? OFFSET ?
          `)
          .all(familyId, targetStatus, pattern, pattern, pattern, limit, offset);
      } else {
        totalRow = db
          .prepare('SELECT COUNT(*) as cnt FROM family_members WHERE family_id = ? AND status = ?')
          .get(familyId, targetStatus) as { cnt: number };

        rows = db
          .prepare(`
            SELECT fm.*, p.display_name as live_display_name, p.username as live_username,
                   p.avatar_url as live_avatar_url, p.is_online as live_is_online, p.last_seen as live_last_seen,
                   COALESCE(u.is_verified, p.is_verified, 0) as live_is_verified
            FROM family_members fm
            LEFT JOIN profiles p ON p.id = fm.user_id
            LEFT JOIN users u ON u.id = fm.user_id
            WHERE fm.family_id = ? AND fm.status = ?
            ORDER BY
              CASE fm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
              LOWER(COALESCE(p.display_name, fm.display_name)) ASC
            LIMIT ? OFFSET ?
          `)
          .all(familyId, targetStatus, limit, offset);
      }

      const total = Number(totalRow?.cnt || 0);
      return res.json({
        members: rows.map((r) => formatMemberRow(r, hidePresence)),
        total,
        hasMore: offset + rows.length < total,
        hidePresence,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load members' });
    }
  });

  // 10. Invite Members by User ID (max 10 at once, max 50/day per user)
  router.post('/:familyId/invite', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can invite members.' });
      }

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });
      if (fam.is_suspended) {
        return res.status(403).json({
          error: fam.suspended_reason ? `This Family is suspended: ${fam.suspended_reason}` : 'This Family is suspended and cannot send invites.',
          code: 'FAMILY_SUSPENDED',
        });
      }

      const rawIds = Array.isArray(req.body?.inviteeIds) ? req.body.inviteeIds : [];
      const inviteeIds: string[] = Array.from(
        new Set(rawIds.filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v !== userId))
      );

      if (inviteeIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one user to invite.' });
      }
      if (inviteeIds.length > MAX_INVITE_BATCH) {
        return res.status(400).json({ error: `You can invite up to ${MAX_INVITE_BATCH} users at a time.` });
      }

      const dayKey = new Date().toISOString().slice(0, 10);
      const limitRow = db
        .prepare('SELECT invite_count FROM family_invite_daily_limits WHERE user_id = ? AND day_key = ?')
        .get(userId, dayKey) as { invite_count: number } | undefined;
      const sentToday = Number(limitRow?.invite_count || 0);
      if (sentToday + inviteeIds.length > MAX_DAILY_INVITES) {
        return res.status(429).json({
          error: `Daily invite limit reached (${sentToday}/${MAX_DAILY_INVITES} invites sent today).`,
        });
      }

      const inviterProfile = getProfileById(userId);
      const inviterName = inviterProfile?.display_name || inviterProfile?.username || 'Someone';
      const nowIso = new Date().toISOString();
      let sentCount = 0;
      const skipped: Array<{ userId: string; reason: string }> = [];

      for (const targetId of inviteeIds) {
        const targetUser = findUserById(targetId);
        const targetProfile = getProfileById(targetId);
        if (!targetUser || !targetProfile) {
          skipped.push({ userId: targetId, reason: 'User not found' });
          continue;
        }
        if (targetUser.status === 'suspended' || targetUser.status === 'disabled' || targetUser.status === 'deactivated') {
          skipped.push({ userId: targetId, reason: 'User account unavailable' });
          continue;
        }

        // Check block relationship either direction
        const blockRow = db
          .prepare('SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1')
          .get(userId, targetId, targetId, userId);
        if (blockRow) {
          skipped.push({ userId: targetId, reason: 'Blocked relationship' });
          continue;
        }

        const targetMem = getActiveMembership(familyId, targetId);
        if (targetMem?.status === 'active') {
          skipped.push({ userId: targetId, reason: 'Already a member' });
          continue;
        }
        if (targetMem?.status === 'pending') {
          skipped.push({ userId: targetId, reason: 'Already requested — approve in Join Requests' });
          continue;
        }
        if (targetMem?.status === 'removed') {
          skipped.push({ userId: targetId, reason: 'Previously removed (allow rejoin first)' });
          continue;
        }

        const existingInvite = db
          .prepare("SELECT id FROM family_invites WHERE family_id = ? AND invitee_id = ? AND status = 'pending' LIMIT 1")
          .get(familyId, targetId);
        if (existingInvite) {
          skipped.push({ userId: targetId, reason: 'Invite already pending' });
          continue;
        }

        const inviteId = `finv_${generateId().replace(/-/g, '').slice(0, 20)}`;
        db.prepare(`
          INSERT INTO family_invites (
            id, family_id, family_name, family_photo_url, inviter_id, inviter_name, invitee_id, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(inviteId, familyId, fam.name, fam.photo_url || null, userId, inviterName, targetId, nowIso);

        const fbToken = resolveReqFbToken(req, userId);
        insertNotificationRow({
          userId: targetId,
          actorId: userId,
          type: 'family_invite',
          title: `Family Invite: ${fam.name}`,
          message: `${inviterName} invited you to join "${fam.name}".`,
          referenceId: inviteId,
          fbToken,
        });
        if (fbToken) {
          void fsRestSetOrPatchDoc(
            fbToken,
            `users/${targetId}/family_invites/${inviteId}`,
            {
              id: inviteId,
              familyId,
              familyName: fam.name,
              familyPhotoUrl: fam.photo_url || null,
              inviterId: userId,
              inviterName,
              inviteeId: targetId,
              status: 'pending',
              createdAt: nowIso,
            },
            { createOnly: true }
          );
        }
        sentCount++;
      }

      if (sentCount > 0) {
        db.prepare(`
          INSERT INTO family_invite_daily_limits (user_id, day_key, invite_count)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id, day_key) DO UPDATE SET invite_count = invite_count + excluded.invite_count
        `).run(userId, dayKey, sentCount);
        const fbToken = resolveReqFbToken(req, userId);
        if (fbToken) {
          void fsRestSetOrPatchDoc(fbToken, `users/${userId}/family_daily_invites/${dayKey}`, {
            count: sentToday + sentCount,
            updatedAt: nowIso,
          });
        }
      }

      return res.json({
        sentCount,
        skipped,
        dailyRemaining: Math.max(0, MAX_DAILY_INVITES - (sentToday + sentCount)),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send invites' });
    }
  });

  // 11. List Pending Join Requests (Owner / Admin)
  router.get('/:familyId/requests', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      let mem = getActiveMembership(familyId, userId);
      if (!mem && fbToken) {
        await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
        mem = getActiveMembership(familyId, userId);
      }
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can review join requests.' });
      }
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'requests', false);

      const rows = db
        .prepare(`
          SELECT fr.*, p.display_name as live_display_name, p.username as live_username, p.avatar_url as live_avatar_url
          FROM family_requests fr
          LEFT JOIN profiles p ON p.id = fr.user_id
          WHERE fr.family_id = ? AND fr.status = 'pending'
          ORDER BY fr.created_at DESC
          LIMIT 200
        `)
        .all(familyId) as any[];

      return res.json({
        requests: rows.map((r) => ({
          userId: r.user_id,
          familyId: r.family_id,
          displayName: r.live_display_name || r.display_name || 'User',
          username: r.live_username || r.username || 'user',
          avatarUrl: r.live_avatar_url !== undefined ? r.live_avatar_url : r.avatar_url || null,
          status: r.status,
          inviteCode: r.invite_code || null,
          createdAt: r.created_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load join requests' });
    }
  });

  // 12. Approve / Reject Join Requests (single or bulk)
  router.post('/:familyId/requests/action', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      let mem = getActiveMembership(familyId, userId);
      if (!mem && fbToken) {
        await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
        mem = getActiveMembership(familyId, userId);
      }
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can approve or reject requests.' });
      }

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });

      const action = String(req.body?.action || '').trim().toLowerCase();
      const targetUserIds = Array.isArray(req.body?.userIds)
        ? req.body.userIds.filter((v: unknown): v is string => typeof v === 'string')
        : [];

      let pendingRows: any[];
      const queryPending = () => {
        if (action === 'approve_all' || action === 'reject_all') {
          return db
            .prepare("SELECT * FROM family_requests WHERE family_id = ? AND status = 'pending'")
            .all(familyId) as any[];
        }
        if ((action === 'approve' || action === 'reject') && targetUserIds.length > 0) {
          const placeholders = targetUserIds.map(() => '?').join(',');
          return db
            .prepare(`SELECT * FROM family_requests WHERE family_id = ? AND status = 'pending' AND user_id IN (${placeholders})`)
            .all(familyId, ...targetUserIds) as any[];
        }
        return null;
      };

      const initialRows = queryPending();
      if (initialRows === null) {
        return res.status(400).json({ error: 'Invalid join request action.' });
      }
      pendingRows = initialRows;
      if (pendingRows.length === 0 && fbToken) {
        await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'requests', false);
        pendingRows = queryPending() || [];
      }

      const isApprove = action === 'approve' || action === 'approve_all';
      if (isApprove && fam.is_suspended) {
        return res.status(403).json({
          error: fam.suspended_reason ? `This Family is suspended: ${fam.suspended_reason}` : 'This Family is suspended and cannot approve new members.',
          code: 'FAMILY_SUSPENDED',
        });
      }
      if (isApprove && Number(fam.member_count || 0) + pendingRows.length > MAX_MEMBERS) {
        return res.status(400).json({ error: `Approving these requests would exceed the ${MAX_MEMBERS} member limit.` });
      }

      const nowIso = new Date().toISOString();
      const actor = getProfileById(userId);
      const actorName = actor?.display_name || actor?.username || 'Admin';

      const fsSyncQueue: Array<{
        type: 'approve' | 'reject';
        targetUserId: string;
        displayName: string;
        username: string;
        avatarUrl: string | null;
        isVerified: boolean;
        autoMute: boolean;
      }> = [];
      let newCountAfterApprove = Number(fam.member_count || 0);

      db.exec('BEGIN');
      try {
        for (const reqRow of pendingRows) {
          if (isApprove) {
            const targetUser = findUserById(reqRow.user_id);
            const targetProfile = getProfileById(reqRow.user_id);
            const displayName = String(targetProfile?.display_name || reqRow.display_name || targetProfile?.username || reqRow.username || 'Member');
            const username = String(targetProfile?.username || reqRow.username || 'user');
            const avatarUrl = (targetProfile?.avatar_url !== undefined ? targetProfile.avatar_url : reqRow.avatar_url) || null;
            const isVerified = Boolean(targetProfile?.is_verified || targetUser?.is_verified);

            if (!targetUser || targetUser.status === 'suspended' || targetUser.status === 'disabled' || targetUser.status === 'deactivated') {
              db.prepare("UPDATE family_requests SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE family_id = ? AND user_id = ?").run(
                nowIso,
                userId,
                familyId,
                reqRow.user_id
              );
              db.prepare("DELETE FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'pending'").run(
                familyId,
                reqRow.user_id
              );
              fsSyncQueue.push({
                type: 'reject',
                targetUserId: reqRow.user_id,
                displayName,
                username,
                avatarUrl,
                isVerified,
                autoMute: false,
              });
              continue;
            }
            const autoMute = Number(fam.member_count || 0) >= LARGE_FAMILY_THRESHOLD ? 1 : 0;
            db.prepare("UPDATE family_requests SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE family_id = ? AND user_id = ?").run(
              nowIso,
              userId,
              familyId,
              reqRow.user_id
            );
            db.prepare(`
              INSERT INTO family_members (
                family_id, user_id, role, status, display_name, username, avatar_url,
                muted_until, is_muted_always, last_read_at, joined_at, updated_at
              ) VALUES (?, ?, 'member', 'active', ?, ?, ?, NULL, ?, ?, ?, ?)
              ON CONFLICT(family_id, user_id) DO UPDATE SET
                status = 'active',
                role = CASE WHEN family_members.role IN ('owner', 'admin') AND family_members.status = 'active' THEN family_members.role ELSE 'member' END,
                display_name = excluded.display_name,
                username = excluded.username,
                avatar_url = excluded.avatar_url,
                is_muted_always = excluded.is_muted_always,
                last_read_at = excluded.last_read_at,
                joined_at = excluded.joined_at,
                updated_at = excluded.updated_at,
                removed_at = NULL,
                removed_by = NULL
            `).run(familyId, reqRow.user_id, displayName, username, avatarUrl, autoMute, nowIso, nowIso, nowIso);

            insertNotificationRow({
              userId: reqRow.user_id,
              actorId: userId,
              type: 'family_join_approved',
              title: `Approved: ${fam.name}`,
              message: `${actorName} approved your request to join "${fam.name}".`,
              referenceId: familyId,
              fbToken,
            });
            fsSyncQueue.push({
              type: 'approve',
              targetUserId: reqRow.user_id,
              displayName,
              username,
              avatarUrl,
              isVerified,
              autoMute: Boolean(autoMute),
            });
          } else {
            db.prepare("UPDATE family_requests SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE family_id = ? AND user_id = ?").run(
              nowIso,
              userId,
              familyId,
              reqRow.user_id
            );
            db.prepare("DELETE FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'pending'").run(
              familyId,
              reqRow.user_id
            );
            insertNotificationRow({
              userId: reqRow.user_id,
              actorId: userId,
              type: 'family_join_rejected',
              title: `Join request declined`,
              message: `Your request to join "${fam.name}" was declined.`,
              referenceId: familyId,
              fbToken,
            });
            fsSyncQueue.push({
              type: 'reject',
              targetUserId: reqRow.user_id,
              displayName: String(reqRow.display_name || 'Member'),
              username: String(reqRow.username || 'user'),
              avatarUrl: reqRow.avatar_url || null,
              isVerified: false,
              autoMute: false,
            });
          }
        }
        if (isApprove && pendingRows.length > 0) {
          newCountAfterApprove = recalcFamilyMemberCount(familyId);
          if (pendingRows.length === 1) {
            insertSystemMessage(familyId, `${pendingRows[0].display_name || 'Member'} joined the Family`, fbToken);
          } else {
            insertSystemMessage(familyId, `${pendingRows.length} new members joined the Family`, fbToken);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      // Sync changes to Firestore after SQLite commit (only PATCH requests doc if it exists in Firestore; upsert FULL member doc)
      if (fbToken && fsSyncQueue.length > 0) {
        for (const item of fsSyncQueue) {
          const reqPath = `families/${familyId}/requests/${item.targetUserId}`;
          const existingReq = await fsRestGetDocWithStatus(fbToken, reqPath);
          if (existingReq.ok && !existingReq.notFound) {
            await fsRestSetOrPatchDoc(
              fbToken,
              reqPath,
              { status: item.type === 'approve' ? 'approved' : 'rejected', reviewedAt: nowIso, reviewedBy: userId },
              { updateMask: ['status', 'reviewedAt', 'reviewedBy'] }
            );
          }
          if (item.type === 'approve') {
            await fsRestSetOrPatchDoc(
              fbToken,
              `families/${familyId}/members/${item.targetUserId}`,
              {
                userId: item.targetUserId,
                familyId,
                role: 'member',
                status: 'active',
                displayName: item.displayName,
                displayNameLower: item.displayName.toLowerCase(),
                username: item.username,
                avatarUrl: item.avatarUrl,
                isVerified: item.isVerified,
                joinedAt: nowIso,
                updatedAt: nowIso,
              }
            );
            await fsRestSetOrPatchDoc(
              fbToken,
              `users/${item.targetUserId}/family_memberships/${familyId}`,
              {
                familyId,
                userId: item.targetUserId,
                role: 'member',
                status: 'active',
                isMutedAlways: item.autoMute,
                lastReadAt: nowIso,
                joinedAt: nowIso,
                updatedAt: nowIso,
              }
            );
          } else {
            await fsRestDeleteDoc(fbToken, `families/${familyId}/members/${item.targetUserId}`);
            await fsRestDeleteDoc(fbToken, `users/${item.targetUserId}/family_memberships/${familyId}`);
          }
        }
        if (isApprove && fsSyncQueue.some((i) => i.type === 'approve')) {
          await fsRestSetOrPatchDoc(
            fbToken,
            `families/${familyId}`,
            { memberCount: newCountAfterApprove, updatedAt: nowIso },
            { updateMask: ['memberCount', 'updatedAt'] }
          );
        }
      }

      const updatedFam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
      return res.json({ processed: pendingRows.length, family: formatFamilyRow(updatedFam, true) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to process join requests' });
    }
  });

  // 13. Update Relation Tag (member updates own tag; Owner/Admin updates anyone's)
  router.patch('/:familyId/members/:targetUserId/relation-tag', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, targetUserId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const isSelf = userId === targetUserId;
      const isPrivileged = mem.role === 'owner' || mem.role === 'admin';
      if (!isSelf && !isPrivileged) {
        return res.status(403).json({ error: 'Only the Owner or Admins can change other members\' relation tags.' });
      }

      const targetMem = getActiveMembership(familyId, targetUserId);
      if (!targetMem || targetMem.status !== 'active') {
        return res.status(404).json({ error: 'Target member not found.' });
      }

      const rawTag = req.body?.relationTag;
      const cleanTag = typeof rawTag === 'string' && rawTag.trim() ? rawTag.trim().slice(0, 32) : null;
      const nowIso = new Date().toISOString();

      db.prepare('UPDATE family_members SET relation_tag = ?, updated_at = ? WHERE family_id = ? AND user_id = ?').run(
        cleanTag,
        nowIso,
        familyId,
        targetUserId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        const targetProfile = getProfileById(targetUserId);
        const displayName = String(targetProfile?.display_name || targetMem?.display_name || targetProfile?.username || 'Member');
        const username = String(targetProfile?.username || targetMem?.username || 'user');
        const existingFsMem = await fsRestGetDocWithStatus(fbToken, `families/${familyId}/members/${targetUserId}`);
        if (existingFsMem.ok && !existingFsMem.notFound) {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, { relationTag: cleanTag, updatedAt: nowIso }, { updateMask: ['relationTag', 'updatedAt'] });
        } else {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, {
            userId: targetUserId,
            familyId,
            role: String(targetMem?.role || 'member'),
            status: String(targetMem?.status || 'active'),
            relationTag: cleanTag,
            displayName,
            displayNameLower: displayName.toLowerCase(),
            username,
            avatarUrl: targetProfile?.avatar_url || targetMem?.avatar_url || null,
            isVerified: Boolean(targetProfile?.is_verified),
            joinedAt: String(targetMem?.joined_at || nowIso),
            updatedAt: nowIso,
          });
        }
        await fsRestSetOrPatchDoc(fbToken, `users/${targetUserId}/family_memberships/${familyId}`, {
          familyId,
          userId: targetUserId,
          role: String(targetMem?.role || 'member'),
          status: String(targetMem?.status || 'active'),
          relationTag: cleanTag,
          updatedAt: nowIso,
        });
      }

      return res.json({ success: true, userId: targetUserId, relationTag: cleanTag });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update relation tag' });
    }
  });

  // 14. Make / Remove Admin (OWNER ONLY)
  router.patch('/:familyId/members/:targetUserId/role', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, targetUserId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      let mem = getActiveMembership(familyId, userId);
      if (!mem && fbToken) {
        await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
        mem = getActiveMembership(familyId, userId);
      }
      if (!mem || mem.status !== 'active' || mem.role !== 'owner') {
        return res.status(403).json({ error: 'Only the Family Owner can assign or remove Admins.' });
      }
      if (targetUserId === userId) {
        return res.status(400).json({ error: 'Owner role cannot be changed directly. Use Transfer Ownership instead.' });
      }

      const targetRole = String(req.body?.role || '').trim().toLowerCase();
      if (targetRole !== 'admin' && targetRole !== 'member') {
        return res.status(400).json({ error: 'role must be admin or member.' });
      }

      let targetMem = getActiveMembership(familyId, targetUserId);
      if ((!targetMem || targetMem.status !== 'active') && fbToken) {
        await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'members', false);
        targetMem = getActiveMembership(familyId, targetUserId);
      }
      if (!targetMem || targetMem.status !== 'active') {
        return res.status(404).json({ error: 'Member not found.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_members SET role = ?, updated_at = ? WHERE family_id = ? AND user_id = ?').run(
        targetRole,
        nowIso,
        familyId,
        targetUserId
      );

      if (fbToken) {
        const targetProfile = getProfileById(targetUserId);
        const displayName = String(targetProfile?.display_name || targetMem.display_name || targetProfile?.username || targetMem.username || 'Member');
        const username = String(targetProfile?.username || targetMem.username || 'user');
        const existingFsMem = await fsRestGetDocWithStatus(fbToken, `families/${familyId}/members/${targetUserId}`);
        if (existingFsMem.ok && !existingFsMem.notFound) {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, { role: targetRole, updatedAt: nowIso }, { updateMask: ['role', 'updatedAt'] });
        } else {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, {
            userId: targetUserId,
            familyId,
            role: targetRole,
            status: 'active',
            displayName,
            displayNameLower: displayName.toLowerCase(),
            username,
            avatarUrl: targetProfile?.avatar_url || targetMem.avatar_url || null,
            isVerified: Boolean(targetProfile?.is_verified),
            joinedAt: String(targetMem.joined_at || nowIso),
            updatedAt: nowIso,
          });
        }
        await fsRestSetOrPatchDoc(fbToken, `users/${targetUserId}/family_memberships/${familyId}`, {
          familyId,
          userId: targetUserId,
          role: targetRole,
          status: 'active',
          updatedAt: nowIso,
        });
      }

      const targetName = targetMem.display_name || targetMem.username || 'Member';
      insertSystemMessage(
        familyId,
        targetRole === 'admin' ? `${targetName} is now an Admin` : `${targetName} is no longer an Admin`,
        fbToken
      );

      return res.json({ success: true, userId: targetUserId, role: targetRole });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update member role' });
    }
  });

  // 15. Remove Member (Owner removes Admin/Member; Admin removes normal Member only)
  router.post('/:familyId/members/:targetUserId/remove', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, targetUserId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      let mem = getActiveMembership(familyId, userId);
      if (!mem && fbToken) {
        await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
        mem = getActiveMembership(familyId, userId);
      }
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can remove members.' });
      }
      if (targetUserId === userId) {
        return res.status(400).json({ error: 'Use Leave Family instead of removing yourself.' });
      }

      const targetMem = getActiveMembership(familyId, targetUserId);
      if (!targetMem || targetMem.status !== 'active') {
        return res.status(404).json({ error: 'Active member not found.' });
      }
      if (targetMem.role === 'owner') {
        return res.status(403).json({ error: 'The Family Owner cannot be removed.' });
      }
      if (mem.role === 'admin' && targetMem.role === 'admin') {
        return res.status(403).json({ error: 'Admins cannot remove other Admins.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE family_members SET
          status = 'removed',
          role = 'member',
          removed_at = ?,
          removed_by = ?,
          updated_at = ?
        WHERE family_id = ? AND user_id = ?
      `).run(nowIso, userId, nowIso, familyId, targetUserId);

      const newCount = recalcFamilyMemberCount(familyId);
      if (fbToken) {
        const existingFsMem = await fsRestGetDocWithStatus(fbToken, `families/${familyId}/members/${targetUserId}`);
        if (existingFsMem.ok && !existingFsMem.notFound) {
          await fsRestSetOrPatchDoc(
            fbToken,
            `families/${familyId}/members/${targetUserId}`,
            { status: 'removed', role: 'member', removedAt: nowIso, removedBy: userId, updatedAt: nowIso },
            { updateMask: ['status', 'role', 'removedAt', 'removedBy', 'updatedAt'], timestampKeys: ['removedAt', 'updatedAt'] }
          );
        }
        await fsRestDeleteDoc(fbToken, `users/${targetUserId}/family_memberships/${familyId}`);
        await fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { memberCount: newCount, updatedAt: nowIso }, { updateMask: ['memberCount', 'updatedAt'] });
      }
      const actor = getProfileById(userId);
      const actorName = actor?.display_name || actor?.username || 'Admin';
      const targetName = targetMem.display_name || targetMem.username || 'Member';
      insertSystemMessage(familyId, `${actorName} removed ${targetName}`, fbToken);

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to remove member' });
    }
  });

  // 16. Allow a Removed Member to Rejoin (Owner or Admin)
  router.post('/:familyId/members/:targetUserId/allow-rejoin', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, targetUserId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can allow a removed member to rejoin.' });
      }

      const targetMem = getActiveMembership(familyId, targetUserId);
      if (!targetMem || targetMem.status !== 'removed') {
        return res.status(404).json({ error: 'Removed member record not found.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        "UPDATE family_members SET status = 'left', removed_at = NULL, removed_by = NULL, updated_at = ? WHERE family_id = ? AND user_id = ?"
      ).run(nowIso, familyId, targetUserId);

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/members/${targetUserId}`,
          { status: 'left', removedAt: null, removedBy: null, updatedAt: nowIso },
          { updateMask: ['status', 'removedAt', 'removedBy', 'updatedAt'] }
        );
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to allow rejoin' });
    }
  });

  // 17. Transfer Ownership (OWNER ONLY)
  router.post('/:familyId/transfer-ownership', async (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const targetUserId = String(req.body?.targetUserId || '').trim();
      if (!targetUserId) return res.status(400).json({ error: 'targetUserId is required.' });

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || mem.role !== 'owner') {
        return res.status(403).json({ error: 'Only the Family Owner can transfer ownership.' });
      }
      if (targetUserId === userId) {
        return res.status(400).json({ error: 'You are already the Owner.' });
      }

      const targetMem = getActiveMembership(familyId, targetUserId);
      if (!targetMem || targetMem.status !== 'active') {
        return res.status(404).json({ error: 'Target user must be an active Family member.' });
      }

      const nowIso = new Date().toISOString();
      db.exec('BEGIN');
      try {
        db.prepare("UPDATE family_members SET role = 'admin', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
          nowIso,
          familyId,
          userId
        );
        db.prepare("UPDATE family_members SET role = 'owner', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
          nowIso,
          familyId,
          targetUserId
        );
        db.prepare('UPDATE families SET owner_id = ?, updated_at = ? WHERE id = ?').run(targetUserId, nowIso, familyId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const fbToken = resolveReqFbToken(req, userId);
      const targetName = targetMem.display_name || targetMem.username || 'Member';
      const oldName = mem.display_name || mem.username || 'Owner';
      insertSystemMessage(familyId, `${oldName} transferred Family ownership to ${targetName}`, fbToken);

      if (fbToken) {
        const targetProfile = getProfileById(targetUserId);
        const tDisplayName = String(targetProfile?.display_name || targetMem.display_name || targetProfile?.username || targetMem.username || 'Member');
        const tUsername = String(targetProfile?.username || targetMem.username || 'user');
        await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${userId}`, { role: 'admin', updatedAt: nowIso }, { updateMask: ['role', 'updatedAt'] });
        const existingTarget = await fsRestGetDocWithStatus(fbToken, `families/${familyId}/members/${targetUserId}`);
        if (existingTarget.ok && !existingTarget.notFound) {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, { role: 'owner', status: 'active', updatedAt: nowIso }, { updateMask: ['role', 'status', 'updatedAt'] });
        } else {
          await fsRestSetOrPatchDoc(fbToken, `families/${familyId}/members/${targetUserId}`, {
            userId: targetUserId,
            familyId,
            role: 'owner',
            status: 'active',
            displayName: tDisplayName,
            displayNameLower: tDisplayName.toLowerCase(),
            username: tUsername,
            avatarUrl: targetProfile?.avatar_url || targetMem.avatar_url || null,
            isVerified: Boolean(targetProfile?.is_verified),
            joinedAt: String(targetMem.joined_at || nowIso),
            updatedAt: nowIso,
          });
        }
        await fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { ownerId: targetUserId, updatedAt: nowIso }, { updateMask: ['ownerId', 'updatedAt'] });
        await fsRestSetOrPatchDoc(fbToken, `users/${userId}/family_memberships/${familyId}`, {
          familyId,
          userId,
          role: 'admin',
          status: 'active',
          updatedAt: nowIso,
        });
        await fsRestSetOrPatchDoc(fbToken, `users/${targetUserId}/family_memberships/${familyId}`, {
          familyId,
          userId: targetUserId,
          role: 'owner',
          status: 'active',
          updatedAt: nowIso,
        });
      }

      const updatedFam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
      return res.json({ success: true, family: formatFamilyRow(updatedFam, true) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to transfer ownership' });
    }
  });

  // 18. Mute / Unmute Family
  router.post('/:familyId/mute', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const duration = String(req.body?.duration || 'off').trim();
      if (!VALID_MUTE_DURATIONS.has(duration)) {
        return res.status(400).json({ error: 'Invalid mute duration.' });
      }

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      let isMutedAlways = 0;
      let mutedUntil: string | null = null;
      if (duration === 'always') isMutedAlways = 1;
      else if (duration === '1h') mutedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      else if (duration === '8h') mutedUntil = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
      else if (duration === '1w') mutedUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      const nowIso = new Date().toISOString();
      db.prepare(
        'UPDATE family_members SET is_muted_always = ?, muted_until = ?, updated_at = ? WHERE family_id = ? AND user_id = ?'
      ).run(isMutedAlways, mutedUntil, nowIso, familyId, userId);

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `users/${userId}/family_memberships/${familyId}`,
          { isMutedAlways: Boolean(isMutedAlways), mutedUntil, updatedAt: nowIso },
          { updateMask: ['isMutedAlways', 'mutedUntil', 'updatedAt'], timestampKeys: ['mutedUntil', 'updatedAt'] }
        );
      }

      return res.json({ success: true, isMutedAlways: Boolean(isMutedAlways), mutedUntil });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update mute preference' });
    }
  });

  // 19. Clear Chat for Self Only
  router.post('/:familyId/clear-chat', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        'UPDATE family_members SET cleared_at = ?, last_read_at = ?, updated_at = ? WHERE family_id = ? AND user_id = ?'
      ).run(nowIso, nowIso, nowIso, familyId, userId);

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `users/${userId}/family_memberships/${familyId}`,
          { clearedAt: nowIso, lastReadAt: nowIso, updatedAt: nowIso },
          { updateMask: ['clearedAt', 'lastReadAt', 'updatedAt'], timestampKeys: ['clearedAt', 'lastReadAt', 'updatedAt'] }
        );
      }

      return res.json({ success: true, clearedAt: nowIso });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to clear chat' });
    }
  });

  // 20. Leave Family (Owner cannot leave until transferring ownership)
  router.post('/:familyId/leave', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'You are not an active member of this Family.' });
      }
      if (mem.role === 'owner') {
        return res.status(400).json({
          error: 'As Owner, please transfer ownership to another member before leaving, or delete the Family.',
        });
      }

      const nowIso = new Date().toISOString();
      db.prepare("UPDATE family_members SET status = 'left', role = 'member', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
        nowIso,
        familyId,
        userId
      );
      const newCount = recalcFamilyMemberCount(familyId);

      const fbToken = resolveReqFbToken(req, userId);
      const profile = getProfileById(userId);
      insertSystemMessage(familyId, `${profile?.display_name || mem.display_name || 'Member'} left`, fbToken);

      if (fbToken) {
        void fsRestCommitBatchWrites(fbToken, [
          {
            docPath: `families/${familyId}/members/${userId}`,
            fields: { status: 'left', role: 'member', updatedAt: nowIso },
            timestampKeys: ['updatedAt'],
            updateMask: ['status', 'role', 'updatedAt'],
          },
          {
            docPath: `users/${userId}/family_memberships/${familyId}`,
            delete: true,
          },
          {
            docPath: `families/${familyId}`,
            fields: { updatedAt: nowIso },
            timestampKeys: ['updatedAt'],
            updateMask: ['updatedAt'],
            incrementFields: { memberCount: -1 },
          },
        ]);
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to leave Family' });
    }
  });

  // 21. Delete Family (OWNER ONLY -> notifies all active members)
  router.delete('/:familyId', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || mem.role !== 'owner') {
        return res.status(403).json({ error: 'Only the Family Owner can delete this Family.' });
      }

      const ownerProfile = getProfileById(userId);
      const ownerName = ownerProfile?.display_name || ownerProfile?.username || 'Owner';
      const fbToken = resolveReqFbToken(req, userId);

      // Collect active members to notify
      const activeMembers = db
        .prepare("SELECT user_id FROM family_members WHERE family_id = ? AND status = 'active' AND user_id != ?")
        .all(familyId, userId) as Array<{ user_id: string }>;

      // Best-effort media cleanup for Family messages & albums
      const mediaMessages = db
        .prepare(
          'SELECT cloudinary_public_id, b2_file_id, media_type FROM family_messages WHERE family_id = ? AND (cloudinary_public_id IS NOT NULL OR b2_file_id IS NOT NULL)'
        )
        .all(familyId) as Array<{ cloudinary_public_id?: string | null; b2_file_id?: string | null; media_type?: string | null }>;
      const albumItems = db
        .prepare(
          'SELECT cloudinary_public_id, b2_file_id FROM family_albums WHERE family_id = ? AND (cloudinary_public_id IS NOT NULL OR b2_file_id IS NOT NULL)'
        )
        .all(familyId) as Array<{ cloudinary_public_id?: string | null; b2_file_id?: string | null }>;

      db.exec('BEGIN');
      try {
        for (const m of activeMembers) {
          insertNotificationRow({
            userId: m.user_id,
            actorId: userId,
            type: 'family_deleted',
            title: `Family Deleted: ${fam.name}`,
            message: `${ownerName} deleted the Family "${fam.name}".`,
            referenceId: familyId,
            fbToken,
          });
        }
        db.prepare('DELETE FROM family_message_reads WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_typing_status WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_polls WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_events WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_lists WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_albums WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_messages WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_requests WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_invites WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_members WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM families WHERE id = ?').run(familyId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      if (fbToken) {
        void (async () => {
          await Promise.all([
            ...activeMembers.map((m) => fsRestDeleteDoc(fbToken, `users/${m.user_id}/family_memberships/${familyId}`)),
            fsRestDeleteDoc(fbToken, `users/${userId}/family_memberships/${familyId}`),
            fam.invite_code ? fsRestDeleteDoc(fbToken, `family_invite_links/${fam.invite_code}`) : Promise.resolve(true),
          ]);
          await fsRestDeleteDoc(fbToken, `families/${familyId}`);
        })();
      }

      for (const item of mediaMessages) {
        const pid = item.cloudinary_public_id || item.b2_file_id;
        if (pid) {
          const rType = item.media_type === 'voice' ? 'raw' : 'image';
          deleteAssetFromCloudinary(pid, rType).catch(() => {});
        }
      }
      for (const item of albumItems) {
        const pid = item.cloudinary_public_id || item.b2_file_id;
        if (pid) {
          deleteAssetFromCloudinary(pid, 'image').catch(() => {});
        }
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete Family' });
    }
  });

  // 22. Fetch Messages (1 shared collection per Family; paged)
  router.get('/:familyId/messages', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'messages', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Only active Family members can read chat messages.' });
      }

      const limit = Math.min(80, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));
      const before = typeof req.query.before === 'string' && req.query.before.trim() ? req.query.before.trim() : null;
      const clearedAt = mem.cleared_at || null;

      let query = `
        SELECT fm_msg.*, COALESCE(u.is_verified, p.is_verified, 0) as live_sender_verified
        FROM family_messages fm_msg
        LEFT JOIN users u ON u.id = fm_msg.sender_id
        LEFT JOIN profiles p ON p.id = fm_msg.sender_id
        WHERE fm_msg.family_id = ?
      `;
      const params: any[] = [familyId];

      if (clearedAt) {
        query += ' AND fm_msg.created_at > ?';
        params.push(clearedAt);
      }
      if (before) {
        query += ' AND fm_msg.created_at < ?';
        params.push(before);
      }
      query += ' ORDER BY fm_msg.created_at DESC LIMIT ?';
      params.push(limit);

      const rows = (db.prepare(query).all(...params) as any[]).reverse();
      const msgIds = rows.map((r) => r.id);
      const seenCountMap = new Map<string, number>();

      if (msgIds.length > 0) {
        const placeholders = msgIds.map(() => '?').join(',');
        const counts = db
          .prepare(
            `SELECT message_id, COUNT(*) as cnt FROM family_message_reads
             WHERE family_id = ? AND message_id IN (${placeholders})
             GROUP BY message_id`
          )
          .all(familyId, ...msgIds) as Array<{ message_id: string; cnt: number }>;
        for (const c of counts) {
          seenCountMap.set(c.message_id, Number(c.cnt || 0));
        }
      }

      return res.json({
        messages: rows.map((r) => formatMessageRow(r, seenCountMap)),
        hasMore: rows.length === limit,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load Family messages' });
    }
  });

  // 23. Send Message (1 write per message regardless of 5,000 members!)
  router.post('/:familyId/messages', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;

      if (!checkFamilyMessageRateLimit(userId)) {
        return res.status(429).json({ error: 'Slow down! You are sending messages too quickly.' });
      }

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found.' });
      if (fam.is_suspended) {
        return res.status(403).json({
          error: fam.suspended_reason ? `This Family is suspended: ${fam.suspended_reason}` : 'This Family is currently suspended by an administrator.',
          code: 'FAMILY_SUSPENDED',
        });
      }

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Only active Family members can send messages.' });
      }
      if (fam.only_admins_can_send && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the Owner and Admins can send messages in this Family.' });
      }

      const {
        type = 'text',
        content,
        mediaUrl,
        mediaType,
        cloudinaryPublicId,
        b2FileId,
        b2FileName,
        replyToMessageId,
        mentions,
      } = req.body || {};

      const allowedTypes = new Set(['text', 'image', 'voice', 'sticker', 'safe_checkin']);
      const msgType = allowedTypes.has(String(type)) ? String(type) : 'text';
      const cleanContent = typeof content === 'string' ? content.trim().slice(0, 4000) : '';
      if (!cleanContent && msgType === 'text') {
        return res.status(400).json({ error: 'Message content cannot be empty.' });
      }

      if (msgType === 'text') {
        const blockedWords = findMatchedBannedWords(cleanContent).filter((w) => w.action === 'block');
        if (blockedWords.length > 0) {
          return res.status(400).json({ error: 'Message contains a restricted word and could not be sent.' });
        }
      }

      const finalContent =
        msgType === 'safe_checkin'
          ? cleanContent || "I'm safe"
          : cleanContent;

      const profile = getProfileById(userId);
      const senderName = profile?.display_name || mem.display_name || 'Member';
      const senderUsername = profile?.username || mem.username || 'user';
      const senderAvatar = profile?.avatar_url || mem.avatar_url || null;

      let replySnapshot: any = null;
      let validReplyId: string | null = null;
      if (typeof replyToMessageId === 'string' && replyToMessageId.trim()) {
        const parent = db
          .prepare('SELECT id, sender_id, sender_name, content, is_deleted, bubble_style FROM family_messages WHERE id = ? AND family_id = ? LIMIT 1')
          .get(replyToMessageId.trim(), familyId) as any;
        if (parent) {
          validReplyId = parent.id;
          replySnapshot = {
            id: parent.id,
            senderId: parent.sender_id,
            senderName: parent.sender_name,
            content: parent.is_deleted ? 'This message was deleted' : String(parent.content || '').slice(0, 140),
            bubbleStyle: parent.is_deleted ? null : (parent.bubble_style && isValidBubbleId(parent.bubble_style) ? parent.bubble_style : null),
          };
        }
      }

      const finalContentNoReply = finalContent.replace(/^\[REPLY:[^\]]+\]\s*/i, '').trim();
      const isPlainTextForBubble =
        msgType === 'text' &&
        (!mediaType || mediaType === 'text') &&
        Boolean(finalContentNoReply) &&
        !/^\[(IMAGE|VOICE|VIDEO|STICKER|FILE|DOC|CALL_LOG):/i.test(finalContentNoReply);
      const senderBubbleStyle = isPlainTextForBubble ? getProfileBubbleStyle(userId) : null;

      // Valid individual mentions only (never @everyone)
      const mentionIds: string[] = Array.isArray(mentions)
        ? Array.from(new Set(mentions.filter((m: unknown): m is string => typeof m === 'string' && m.trim().length > 0 && m !== 'everyone'))).slice(0, 20)
        : [];

      const nowIso = new Date().toISOString();
      const msgId = `fmsg_${generateId().replace(/-/g, '').slice(0, 20)}`;

      const previewText =
        msgType === 'image' || finalContent.startsWith('[IMAGE:')
          ? 'Sent a photo'
          : msgType === 'voice' || finalContent.startsWith('[VOICE:')
            ? 'Sent a voice message'
            : msgType === 'sticker' || finalContent.startsWith('[STICKER:')
              ? 'Sent a sticker'
              : msgType === 'safe_checkin'
                ? "I'm Safe check-in"
                : finalContent.slice(0, 160);

      const resolvedMediaType =
        mediaType || (msgType === 'image' ? 'image' : msgType === 'voice' ? 'voice' : null);
      let resolvedMediaUrl = typeof mediaUrl === 'string' && mediaUrl.trim() ? mediaUrl.trim().slice(0, 1024) : null;
      if (!resolvedMediaUrl && finalContent.startsWith('[IMAGE:') && finalContent.endsWith(']')) {
        const inside = finalContent.slice(7, -1);
        if (inside.startsWith('http://') || inside.startsWith('https://')) {
          const slashIdx = inside.indexOf('/', 8);
          const nextColon = slashIdx !== -1 ? inside.indexOf(':', slashIdx) : -1;
          resolvedMediaUrl = (nextColon !== -1 ? inside.slice(0, nextColon) : inside).slice(0, 1024);
        } else if (inside.startsWith('/')) {
          const colonIdx = inside.indexOf(':');
          resolvedMediaUrl = (colonIdx !== -1 ? inside.slice(0, colonIdx) : inside).slice(0, 1024);
        }
      } else if (!resolvedMediaUrl && finalContent.startsWith('[VOICE:') && finalContent.endsWith(']')) {
        const tokens = finalContent.slice(7, -1);
        const colonIdx = tokens.indexOf(':');
        if (colonIdx !== -1) {
          resolvedMediaUrl = tokens.slice(colonIdx + 1).slice(0, 1024);
        }
      }

      db.exec('BEGIN');
      try {
        db.prepare(`
          INSERT INTO family_messages (
            id, family_id, sender_id, sender_name, sender_username, sender_avatar, sender_role, sender_relation_tag,
            type, content, media_url, media_type, cloudinary_public_id, b2_file_id, b2_file_name,
            bubble_style, reply_to_message_id, reply_to_json, mentions_json, reactions_json, is_pinned, is_deleted,
            safe_checkin_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 0, 0, ?, ?, ?)
        `).run(
          msgId,
          familyId,
          userId,
          senderName,
          senderUsername,
          senderAvatar,
          mem.role,
          mem.relation_tag || null,
          msgType,
          finalContent,
          resolvedMediaUrl,
          resolvedMediaType,
          cloudinaryPublicId || null,
          b2FileId || null,
          b2FileName || null,
          senderBubbleStyle,
          validReplyId,
          replySnapshot ? JSON.stringify(replySnapshot) : null,
          JSON.stringify(mentionIds),
          msgType === 'safe_checkin' ? nowIso : null,
          nowIso,
          nowIso
        );

        db.prepare(`
          UPDATE families SET
            last_message_id = ?,
            last_message_text = ?,
            last_message_sender_id = ?,
            last_message_sender_name = ?,
            last_message_at = ?,
            updated_at = ?
          WHERE id = ?
        `).run(msgId, previewText, userId, senderName, nowIso, nowIso, familyId);

        db.prepare('UPDATE family_members SET last_read_at = ?, updated_at = ? WHERE family_id = ? AND user_id = ?').run(
          nowIso,
          nowIso,
          familyId,
          userId
        );

        db.prepare('DELETE FROM family_typing_status WHERE family_id = ? AND user_id = ?').run(familyId, userId);

        const fbToken = resolveReqFbToken(req, userId);
        // Notify @mentioned active members even if they muted the Family
        for (const targetUid of mentionIds) {
          if (targetUid === userId) continue;
          const targetMem = getActiveMembership(familyId, targetUid);
          if (targetMem?.status === 'active') {
            insertNotificationRow({
              userId: targetUid,
              actorId: userId,
              type: 'family_mention',
              title: `${senderName} mentioned you in ${fam.name}`,
              message: previewText,
              referenceId: familyId,
              fbToken,
            });
          }
        }

        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const inserted = db.prepare('SELECT * FROM family_messages WHERE id = ?').get(msgId) as any;
      recordActivityEvent({ eventType: 'family_msg_sent', userId, familyId });

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/messages/${msgId}`,
          {
            id: msgId,
            familyId,
            senderId: userId,
            senderName,
            senderUsername,
            senderAvatar,
            senderRole: mem.role,
            senderVerified: Boolean(profile?.is_verified),
            senderRelationTag: mem.relation_tag || null,
            type: msgType,
            content: finalContent,
            mediaUrl: resolvedMediaUrl,
            mediaType: resolvedMediaType,
            bubbleStyle: senderBubbleStyle,
            cloudinaryPublicId: cloudinaryPublicId || null,
            b2FileId: b2FileId || null,
            b2FileName: b2FileName || null,
            replyToMessageId: validReplyId,
            replyToMessage: replySnapshot,
            mentions: mentionIds,
            reactions: {},
            isPinned: false,
            isDeleted: false,
            seenCount: 0,
            safeCheckInAt: msgType === 'safe_checkin' ? nowIso : null,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          { createOnly: true, timestampKeys: ['createdAt', 'updatedAt', 'safeCheckInAt'] }
        );
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}`,
          {
            lastMessageId: msgId,
            lastMessageText: previewText,
            lastMessageSenderId: userId,
            lastMessageSenderName: senderName,
            lastMessageAt: nowIso,
            updatedAt: nowIso,
          },
          {
            updateMask: ['lastMessageId', 'lastMessageText', 'lastMessageSenderId', 'lastMessageSenderName', 'lastMessageAt', 'updatedAt'],
            timestampKeys: ['lastMessageAt', 'updatedAt'],
          }
        );
        void fsRestSetOrPatchDoc(
          fbToken,
          `users/${userId}/family_memberships/${familyId}`,
          { lastReadAt: nowIso, updatedAt: nowIso },
          { updateMask: ['lastReadAt', 'updatedAt'], timestampKeys: ['lastReadAt', 'updatedAt'] }
        );
      }

      return res.json({
        message: formatMessageRow({
          ...inserted,
          live_sender_verified: profile?.is_verified ? 1 : 0,
        }),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send message' });
    }
  });

  // 24. Toggle Reaction on a Family Message (single shared message update)
  router.post('/:familyId/messages/:messageId/react', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, messageId } = req.params;
      const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim().slice(0, 16) : '';
      if (!emoji) return res.status(400).json({ error: 'emoji is required.' });

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Only active Family members can react to messages.' });
      }

      const msg = db
        .prepare('SELECT * FROM family_messages WHERE id = ? AND family_id = ? LIMIT 1')
        .get(messageId, familyId) as any;
      if (!msg || msg.is_deleted) {
        return res.status(404).json({ error: 'Message not found.' });
      }

      const reactions = safeJsonParse<Record<string, string[]>>(msg.reactions_json, {});
      const list = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
      const idx = list.indexOf(userId);
      if (idx >= 0) {
        list.splice(idx, 1);
      } else {
        list.push(userId);
      }
      if (list.length === 0) {
        delete reactions[emoji];
      } else {
        reactions[emoji] = list;
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_messages SET reactions_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(reactions),
        nowIso,
        messageId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/messages/${messageId}`,
          { reactions, updatedAt: nowIso },
          { updateMask: ['reactions', 'updatedAt'] }
        );
      }

      return res.json({ success: true, reactions });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update reaction' });
    }
  });

  // 25. Pin / Unpin Family Message (Owner or Admin, max 3 FIFO)
  router.post('/:familyId/messages/:messageId/pin', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, messageId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active' || (mem.role !== 'owner' && mem.role !== 'admin')) {
        return res.status(403).json({ error: 'Only the Owner or Admins can pin or unpin messages.' });
      }

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      const msg = db.prepare('SELECT * FROM family_messages WHERE id = ? AND family_id = ?').get(messageId, familyId) as any;
      if (!fam || !msg || msg.is_deleted) {
        return res.status(404).json({ error: 'Message not found.' });
      }

      const currentPins = safeJsonParse<any[]>(fam.pinned_messages_json, []);
      const alreadyIdx = currentPins.findIndex((p) => p.messageId === messageId);
      const nowIso = new Date().toISOString();
      const actor = getProfileById(userId);
      const actorName = actor?.display_name || actor?.username || 'Admin';
      const fbToken = resolveReqFbToken(req, userId);

      let nextPins = [...currentPins];
      let nextIsPinned = 0;

      if (alreadyIdx >= 0) {
        // Unpin
        nextPins.splice(alreadyIdx, 1);
        nextIsPinned = 0;
      } else {
        // Enforce max 3: unpin oldest FIFO
        while (nextPins.length >= MAX_PINNED_MESSAGES) {
          const evicted = nextPins.shift();
          if (evicted?.messageId) {
            db.prepare('UPDATE family_messages SET is_pinned = 0, updated_at = ? WHERE id = ? AND family_id = ?').run(
              nowIso,
              evicted.messageId,
              familyId
            );
            if (fbToken) {
              void fsRestSetOrPatchDoc(
                fbToken,
                `families/${familyId}/messages/${evicted.messageId}`,
                { isPinned: false, updatedAt: nowIso },
                { updateMask: ['isPinned', 'updatedAt'] }
              );
            }
          }
        }
        nextPins.push({
          messageId: msg.id,
          content: String(msg.content || '').slice(0, 180),
          senderId: msg.sender_id,
          senderName: msg.sender_name,
          pinnedById: userId,
          pinnedByName: actorName,
          pinnedAt: nowIso,
        });
        nextIsPinned = 1;
      }

      db.prepare('UPDATE family_messages SET is_pinned = ?, updated_at = ? WHERE id = ?').run(
        nextIsPinned,
        nowIso,
        messageId
      );
      db.prepare('UPDATE families SET pinned_messages_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(nextPins),
        nowIso,
        familyId
      );

      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/messages/${messageId}`,
          { isPinned: Boolean(nextIsPinned), updatedAt: nowIso },
          { updateMask: ['isPinned', 'updatedAt'] }
        );
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}`,
          { pinnedMessages: nextPins, updatedAt: nowIso },
          { updateMask: ['pinnedMessages', 'updatedAt'] }
        );
      }

      return res.json({ success: true, isPinned: Boolean(nextIsPinned), pinnedMessages: nextPins });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update pinned message' });
    }
  });

  // 26. Delete Family Message (Sender or Owner/Admin -> tombstone + deletes attached media)
  router.delete('/:familyId/messages/:messageId', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, messageId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      const msg = db.prepare('SELECT * FROM family_messages WHERE id = ? AND family_id = ?').get(messageId, familyId) as any;
      if (!fam || !msg) return res.status(404).json({ error: 'Message not found.' });

      const isSelf = msg.sender_id === userId;
      const isPrivileged = mem.role === 'owner' || mem.role === 'admin';
      if (!isSelf && !isPrivileged) {
        return res.status(403).json({ error: 'You can only delete your own messages unless you are Owner or Admin.' });
      }

      const nowIso = new Date().toISOString();
      const publicId = msg.cloudinary_public_id || msg.b2_file_id;
      const mediaType = msg.media_type;

      // Remove from pinnedMessages if pinned
      const currentPins = safeJsonParse<any[]>(fam.pinned_messages_json, []);
      const filteredPins = currentPins.filter((p) => p.messageId !== messageId);

      db.prepare(`
        UPDATE family_messages SET
          is_deleted = 1,
          is_pinned = 0,
          content = 'This message was deleted',
          media_url = NULL,
          cloudinary_public_id = NULL,
          b2_file_id = NULL,
          b2_file_name = NULL,
          reactions_json = '{}',
          deleted_by = ?,
          deleted_by_role = ?,
          updated_at = ?
        WHERE id = ? AND family_id = ?
      `).run(userId, mem.role, nowIso, messageId, familyId);

      if (filteredPins.length !== currentPins.length) {
        db.prepare('UPDATE families SET pinned_messages_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(filteredPins),
          nowIso,
          familyId
        );
      }

      if (fam.last_message_id === messageId) {
        db.prepare("UPDATE families SET last_message_text = 'This message was deleted', updated_at = ? WHERE id = ?").run(
          nowIso,
          familyId
        );
      }

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/messages/${messageId}`,
          {
            isDeleted: true,
            isPinned: false,
            content: 'This message was deleted',
            mediaUrl: null,
            cloudinaryPublicId: null,
            b2FileId: null,
            b2FileName: null,
            reactions: {},
            deletedBy: userId,
            deletedByRole: mem.role,
            updatedAt: nowIso,
          },
          {
            updateMask: [
              'isDeleted',
              'isPinned',
              'content',
              'mediaUrl',
              'cloudinaryPublicId',
              'b2FileId',
              'b2FileName',
              'reactions',
              'deletedBy',
              'deletedByRole',
              'updatedAt',
            ],
          }
        );
        if (filteredPins.length !== currentPins.length) {
          void fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { pinnedMessages: filteredPins, updatedAt: nowIso }, { updateMask: ['pinnedMessages', 'updatedAt'] });
        }
        if (fam.last_message_id === messageId) {
          void fsRestSetOrPatchDoc(fbToken, `families/${familyId}`, { lastMessageText: 'This message was deleted', updatedAt: nowIso }, { updateMask: ['lastMessageText', 'updatedAt'] });
        }
      }

      if (publicId) {
        const resType = mediaType === 'voice' ? 'raw' : 'image';
        deleteAssetFromCloudinary(publicId, resType).catch(() => {});
      }

      return res.json({ success: true, pinnedMessages: filteredPins });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete message' });
    }
  });

  // 27. Mark Read & Seen Count (<=50 includes readers; >50 returns aggregate count only)
  router.post('/:familyId/read', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const messageIds: string[] = Array.isArray(req.body?.messageIds)
        ? req.body.messageIds.filter((v: unknown): v is string => typeof v === 'string').slice(-50)
        : [];
      const nowIso = new Date().toISOString();
      const profile = getProfileById(userId);
      const displayName = profile?.display_name || mem.display_name || 'Member';

      db.prepare('UPDATE family_members SET last_read_at = ?, updated_at = ? WHERE family_id = ? AND user_id = ?').run(
        nowIso,
        nowIso,
        familyId,
        userId
      );

      if (messageIds.length > 0) {
        const stmt = db.prepare(`
          INSERT OR IGNORE INTO family_message_reads (message_id, family_id, user_id, display_name, read_at)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const mid of messageIds) {
          stmt.run(mid, familyId, userId, displayName, nowIso);
        }
      }

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `users/${userId}/family_memberships/${familyId}`,
          { lastReadAt: nowIso, updatedAt: nowIso },
          { updateMask: ['lastReadAt', 'updatedAt'], timestampKeys: ['lastReadAt', 'updatedAt'] }
        );
        const recentIds = messageIds.slice(-15);
        if (recentIds.length > 0) {
          void fsRestCommitBatchWrites(
            fbToken,
            recentIds.map((mid) => ({
              docPath: `families/${familyId}/reads/${mid}_${userId}`,
              fields: { id: `${mid}_${userId}`, messageId: mid, userId, displayName, readAt: nowIso },
              timestampKeys: ['readAt'],
            }))
          );
        }
      }

      return res.json({ success: true, lastReadAt: nowIso });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to mark messages read' });
    }
  });

  router.get('/:familyId/messages/:messageId/seen', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, messageId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const fam = db.prepare('SELECT member_count FROM families WHERE id = ?').get(familyId) as { member_count: number } | undefined;
      const countRow = db
        .prepare('SELECT COUNT(*) as cnt FROM family_message_reads WHERE family_id = ? AND message_id = ?')
        .get(familyId, messageId) as { cnt: number };
      const count = Number(countRow?.cnt || 0);
      const largeFamily = Number(fam?.member_count || 0) > LARGE_FAMILY_THRESHOLD;

      if (largeFamily) {
        return res.json({ count, readers: [], isLargeFamily: true });
      }

      const readers = db
        .prepare(
          `SELECT user_id as userId, display_name as displayName, read_at as readAt
           FROM family_message_reads
           WHERE family_id = ? AND message_id = ?
           ORDER BY read_at DESC LIMIT 50`
        )
        .all(familyId, messageId);

      return res.json({ count, readers, isLargeFamily: false });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load seen info' });
    }
  });

  // 28. Typing Indicator (Active ONLY for Families <= 50 members)
  router.post('/:familyId/typing', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const isTyping = Boolean(req.body?.isTyping);
      const fam = db.prepare('SELECT member_count FROM families WHERE id = ?').get(familyId) as { member_count: number } | undefined;
      if (!fam || Number(fam.member_count || 0) > LARGE_FAMILY_THRESHOLD) {
        return res.json({ success: true, disabledForLargeFamily: true });
      }

      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      if (isTyping) {
        const profile = getProfileById(userId);
        const name = profile?.display_name || mem.display_name || 'Member';
        db.prepare(`
          INSERT INTO family_typing_status (family_id, user_id, display_name, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(family_id, user_id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at
        `).run(familyId, userId, name, new Date().toISOString());
      } else {
        db.prepare('DELETE FROM family_typing_status WHERE family_id = ? AND user_id = ?').run(familyId, userId);
      }

      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'Failed to update typing status' });
    }
  });

  router.get('/:familyId/typing', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fam = db.prepare('SELECT member_count FROM families WHERE id = ?').get(familyId) as { member_count: number } | undefined;
      if (!fam || Number(fam.member_count || 0) > LARGE_FAMILY_THRESHOLD) {
        return res.json({ typingUsers: [], disabledForLargeFamily: true });
      }

      const cutoff = new Date(Date.now() - 5500).toISOString();
      const rows = db
        .prepare(
          `SELECT user_id as userId, display_name as displayName
           FROM family_typing_status
           WHERE family_id = ? AND user_id != ? AND updated_at > ?
           ORDER BY updated_at DESC LIMIT 10`
        )
        .all(familyId, userId, cutoff);

      return res.json({ typingUsers: rows, disabledForLargeFamily: false });
    } catch {
      return res.json({ typingUsers: [] });
    }
  });

  // =========================================================================
  // 29. FAMILY POLLS (SQLite + Firestore)
  // =========================================================================
  router.get('/:familyId/polls', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'polls', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }
      const rows = db
        .prepare('SELECT * FROM family_polls WHERE family_id = ? ORDER BY created_at DESC LIMIT 100')
        .all(familyId) as any[];
      return res.json({
        polls: rows.map((r) => ({
          id: r.id,
          familyId: r.family_id,
          creatorId: r.creator_id,
          creatorName: r.creator_name || 'Member',
          question: r.question,
          options: safeJsonParse(r.options_json, []),
          allowMultiple: Boolean(r.allow_multiple),
          votes: safeJsonParse(r.votes_json, {}),
          isClosed: Boolean(r.is_closed),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load polls' });
    }
  });

  router.post('/:familyId/polls', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const question = String(req.body?.question || '').trim().slice(0, 240);
      const rawOptions = Array.isArray(req.body?.options) ? req.body.options : [];
      const cleanOptions = rawOptions
        .map((opt: any, idx: number) => ({
          id: typeof opt?.id === 'string' && opt.id.trim() ? opt.id.trim().slice(0, 32) : `opt_${idx + 1}`,
          text: String(typeof opt === 'string' ? opt : opt?.text || '').trim().slice(0, 100),
        }))
        .filter((o: { id: string; text: string }) => o.text.length > 0)
        .slice(0, 10);

      if (!question || cleanOptions.length < 2) {
        return res.status(400).json({ error: 'Poll question and at least 2 options are required.' });
      }

      const allowMultiple = Boolean(req.body?.allowMultiple);
      const profile = getProfileById(userId);
      const creatorName = profile?.display_name || mem.display_name || 'Member';
      const pollId = `fpoll_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO family_polls (
          id, family_id, creator_id, creator_name, question, options_json, allow_multiple, votes_json, is_closed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 0, ?, ?)
      `).run(pollId, familyId, userId, creatorName, question, JSON.stringify(cleanOptions), allowMultiple ? 1 : 0, nowIso, nowIso);

      const pollObj = {
        id: pollId,
        familyId,
        creatorId: userId,
        creatorName,
        question,
        options: cleanOptions,
        allowMultiple,
        votes: {},
        isClosed: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(fbToken, `families/${familyId}/polls/${pollId}`, pollObj, { createOnly: true, timestampKeys: [] });
      }
      insertSystemMessage(familyId, `${creatorName} created a poll: "${question.slice(0, 80)}"`, fbToken);

      return res.json({ poll: pollObj });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to create poll' });
    }
  });

  router.post('/:familyId/polls/:pollId/vote', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, pollId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') {
        return res.status(403).json({ error: 'Active Family membership required.' });
      }

      const row = db.prepare('SELECT * FROM family_polls WHERE id = ? AND family_id = ? LIMIT 1').get(pollId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Poll not found.' });
      if (row.is_closed) return res.status(400).json({ error: 'This poll is closed.' });

      const options = safeJsonParse<Array<{ id: string; text: string }>>(row.options_json, []);
      const validIds = new Set(options.map((o) => o.id));
      const optionId = String(req.body?.optionId || '').trim();
      if (!validIds.has(optionId)) {
        return res.status(400).json({ error: 'Invalid poll option.' });
      }

      const votes = safeJsonParse<Record<string, string[]>>(row.votes_json, {});
      const currentlySelected = Array.isArray(votes[optionId]) && votes[optionId].includes(userId);
      if (!row.allow_multiple) {
        for (const key of Object.keys(votes)) {
          votes[key] = (votes[key] || []).filter((uid) => uid !== userId);
        }
        if (!currentlySelected) {
          votes[optionId] = [...(votes[optionId] || []), userId];
        }
      } else {
        const list = Array.isArray(votes[optionId]) ? [...votes[optionId]] : [];
        if (currentlySelected) {
          votes[optionId] = list.filter((uid) => uid !== userId);
        } else {
          votes[optionId] = [...list, userId];
        }
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_polls SET votes_json = ?, updated_at = ? WHERE id = ? AND family_id = ?').run(
        JSON.stringify(votes),
        nowIso,
        pollId,
        familyId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/polls/${pollId}`,
          { votes, updatedAt: nowIso },
          { updateMask: ['votes', 'updatedAt'], timestampKeys: [] }
        );
      }

      return res.json({ success: true, votes });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to record vote' });
    }
  });

  router.post('/:familyId/polls/:pollId/close', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, pollId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_polls WHERE id = ? AND family_id = ? LIMIT 1').get(pollId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Poll not found.' });
      if (row.creator_id !== userId && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the creator, Owner, or Admins can close this poll.' });
      }

      const nextClosed = req.body?.isClosed !== undefined ? Boolean(req.body.isClosed) : !Boolean(row.is_closed);
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_polls SET is_closed = ?, updated_at = ? WHERE id = ? AND family_id = ?').run(
        nextClosed ? 1 : 0,
        nowIso,
        pollId,
        familyId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/polls/${pollId}`,
          { isClosed: nextClosed, updatedAt: nowIso },
          { updateMask: ['isClosed', 'updatedAt'], timestampKeys: [] }
        );
      }

      return res.json({ success: true, isClosed: nextClosed });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update poll' });
    }
  });

  router.delete('/:familyId/polls/:pollId', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, pollId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_polls WHERE id = ? AND family_id = ? LIMIT 1').get(pollId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Poll not found.' });
      if (row.creator_id !== userId && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the creator, Owner, or Admins can delete this poll.' });
      }

      db.prepare('DELETE FROM family_polls WHERE id = ? AND family_id = ?').run(pollId, familyId);
      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestDeleteDoc(fbToken, `families/${familyId}/polls/${pollId}`);
      }
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete poll' });
    }
  });

  // =========================================================================
  // 30. FAMILY EVENTS (SQLite + Firestore)
  // =========================================================================
  router.get('/:familyId/events', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'events', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const rows = db
        .prepare('SELECT * FROM family_events WHERE family_id = ? ORDER BY starts_at ASC LIMIT 100')
        .all(familyId) as any[];
      return res.json({
        events: rows.map((r) => ({
          id: r.id,
          familyId: r.family_id,
          creatorId: r.creator_id,
          creatorName: r.creator_name || 'Member',
          title: r.title,
          description: r.description || '',
          location: r.location || '',
          startsAt: r.starts_at,
          rsvps: safeJsonParse(r.rsvps_json, {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load events' });
    }
  });

  router.post('/:familyId/events', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const title = String(req.body?.title || '').trim().slice(0, 140);
      const description = String(req.body?.description || '').trim().slice(0, 600);
      const location = String(req.body?.location || '').trim().slice(0, 200);
      const startsAt = String(req.body?.startsAt || '').trim().slice(0, 64);
      if (!title || !startsAt) {
        return res.status(400).json({ error: 'Event title and date/time are required.' });
      }

      const profile = getProfileById(userId);
      const creatorName = profile?.display_name || mem.display_name || 'Member';
      const eventId = `fevt_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const nowIso = new Date().toISOString();
      const initialRsvps: Record<string, string> = { [userId]: 'going' };

      db.prepare(`
        INSERT INTO family_events (
          id, family_id, creator_id, creator_name, title, description, location, starts_at, rsvps_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(eventId, familyId, userId, creatorName, title, description, location, startsAt, JSON.stringify(initialRsvps), nowIso, nowIso);

      const eventObj = {
        id: eventId,
        familyId,
        creatorId: userId,
        creatorName,
        title,
        description,
        location,
        startsAt,
        rsvps: initialRsvps,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(fbToken, `families/${familyId}/events/${eventId}`, eventObj, { createOnly: true, timestampKeys: [] });
      }
      insertSystemMessage(familyId, `${creatorName} scheduled an event: "${title.slice(0, 80)}"`, fbToken);

      return res.json({ event: eventObj });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to create event' });
    }
  });

  router.post('/:familyId/events/:eventId/rsvp', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, eventId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const status = String(req.body?.status || 'going').trim();
      if (!['going', 'maybe', 'not_going', 'none'].includes(status)) {
        return res.status(400).json({ error: 'Invalid RSVP status.' });
      }

      const row = db.prepare('SELECT * FROM family_events WHERE id = ? AND family_id = ? LIMIT 1').get(eventId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Event not found.' });

      const rsvps = safeJsonParse<Record<string, string>>(row.rsvps_json, {});
      if (status === 'none') {
        delete rsvps[userId];
      } else {
        rsvps[userId] = status;
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_events SET rsvps_json = ?, updated_at = ? WHERE id = ? AND family_id = ?').run(
        JSON.stringify(rsvps),
        nowIso,
        eventId,
        familyId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/events/${eventId}`,
          { rsvps, updatedAt: nowIso },
          { updateMask: ['rsvps', 'updatedAt'], timestampKeys: [] }
        );
      }

      return res.json({ success: true, rsvps });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update RSVP' });
    }
  });

  router.delete('/:familyId/events/:eventId', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, eventId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_events WHERE id = ? AND family_id = ? LIMIT 1').get(eventId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Event not found.' });
      if (row.creator_id !== userId && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the creator, Owner, or Admins can delete this event.' });
      }

      db.prepare('DELETE FROM family_events WHERE id = ? AND family_id = ?').run(eventId, familyId);
      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestDeleteDoc(fbToken, `families/${familyId}/events/${eventId}`);
      }
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete event' });
    }
  });

  // =========================================================================
  // 31. FAMILY SHARED LISTS (SQLite + Firestore)
  // =========================================================================
  router.get('/:familyId/lists', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'lists', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const rows = db
        .prepare('SELECT * FROM family_lists WHERE family_id = ? ORDER BY updated_at DESC LIMIT 100')
        .all(familyId) as any[];
      return res.json({
        lists: rows.map((r) => ({
          id: r.id,
          familyId: r.family_id,
          creatorId: r.creator_id,
          creatorName: r.creator_name || 'Member',
          title: r.title,
          items: safeJsonParse(r.items_json, []),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load shared lists' });
    }
  });

  router.post('/:familyId/lists', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const title = String(req.body?.title || '').trim().slice(0, 120);
      if (!title) return res.status(400).json({ error: 'List title is required.' });

      const profile = getProfileById(userId);
      const creatorName = profile?.display_name || mem.display_name || 'Member';
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items = rawItems
        .map((it: any, idx: number) => ({
          id: typeof it?.id === 'string' && it.id.trim() ? it.id.trim().slice(0, 32) : `item_${Date.now()}_${idx}`,
          text: String(typeof it === 'string' ? it : it?.text || '').trim().slice(0, 160),
          done: Boolean(it?.done),
          addedByName: String(it?.addedByName || creatorName).slice(0, 60),
        }))
        .filter((it: { text: string }) => it.text.length > 0)
        .slice(0, 100);

      const listId = `flist_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO family_lists (
          id, family_id, creator_id, creator_name, title, items_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(listId, familyId, userId, creatorName, title, JSON.stringify(items), nowIso, nowIso);

      const listObj = {
        id: listId,
        familyId,
        creatorId: userId,
        creatorName,
        title,
        items,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(fbToken, `families/${familyId}/lists/${listId}`, listObj, { createOnly: true, timestampKeys: [] });
      }

      return res.json({ list: listObj });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to create list' });
    }
  });

  router.patch('/:familyId/lists/:listId', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId, listId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_lists WHERE id = ? AND family_id = ? LIMIT 1').get(listId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Shared list not found.' });

      const nextTitle =
        typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : row.title;
      const nextItems = Array.isArray(req.body?.items)
        ? req.body.items
            .map((it: any, idx: number) => ({
              id: typeof it?.id === 'string' && it.id.trim() ? it.id.trim().slice(0, 32) : `item_${Date.now()}_${idx}`,
              text: String(it?.text || '').trim().slice(0, 160),
              done: Boolean(it?.done),
              addedByName: typeof it?.addedByName === 'string' ? it.addedByName.slice(0, 60) : undefined,
            }))
            .filter((it: { text: string }) => it.text.length > 0)
            .slice(0, 100)
        : safeJsonParse(row.items_json, []);

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE family_lists SET title = ?, items_json = ?, updated_at = ? WHERE id = ? AND family_id = ?').run(
        nextTitle,
        JSON.stringify(nextItems),
        nowIso,
        listId,
        familyId
      );

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `families/${familyId}/lists/${listId}`,
          { title: nextTitle, items: nextItems, updatedAt: nowIso },
          { updateMask: ['title', 'items', 'updatedAt'], timestampKeys: [] }
        );
      }

      return res.json({
        list: {
          id: row.id,
          familyId,
          creatorId: row.creator_id,
          creatorName: row.creator_name || 'Member',
          title: nextTitle,
          items: nextItems,
          createdAt: row.created_at,
          updatedAt: nowIso,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update list' });
    }
  });

  router.delete('/:familyId/lists/:listId', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, listId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_lists WHERE id = ? AND family_id = ? LIMIT 1').get(listId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Shared list not found.' });
      if (row.creator_id !== userId && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the creator, Owner, or Admins can delete this list.' });
      }

      db.prepare('DELETE FROM family_lists WHERE id = ? AND family_id = ?').run(listId, familyId);
      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestDeleteDoc(fbToken, `families/${familyId}/lists/${listId}`);
      }
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete list' });
    }
  });

  // =========================================================================
  // 32. FAMILY PHOTO ALBUM (Cloudinary/B2 URL + SQLite + Firestore)
  // =========================================================================
  router.get('/:familyId/albums', async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const fbToken = resolveReqFbToken(req, userId);
      await hydrateSingleFamilyIfNeeded(fbToken, familyId, userId);
      await hydrateFamilySubcollectionIfNeeded(fbToken, familyId, 'albums', true);
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const rows = db
        .prepare('SELECT * FROM family_albums WHERE family_id = ? ORDER BY created_at DESC LIMIT 200')
        .all(familyId) as any[];
      return res.json({
        photos: rows.map((r) => ({
          id: r.id,
          familyId: r.family_id,
          uploaderId: r.uploader_id,
          uploaderName: r.uploader_name || 'Member',
          uploaderAvatarUrl: r.uploader_avatar_url || null,
          mediaUrl: r.media_url,
          cloudinaryPublicId: r.cloudinary_public_id || null,
          b2FileId: r.b2_file_id || null,
          caption: r.caption || '',
          createdAt: r.created_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load photo album' });
    }
  });

  router.post('/:familyId/albums', (req, res) => {
    try {
      if (rejectIfRestricted(req, res)) return;
      const userId = (req as any).authUserId as string;
      const { familyId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const mediaUrl = String(req.body?.mediaUrl || '').trim().slice(0, 1024);
      if (!mediaUrl) return res.status(400).json({ error: 'Photo URL is required.' });
      const cloudinaryPublicId = typeof req.body?.cloudinaryPublicId === 'string' && req.body.cloudinaryPublicId.trim() ? req.body.cloudinaryPublicId.trim().slice(0, 256) : null;
      const b2FileId = typeof req.body?.b2FileId === 'string' && req.body.b2FileId.trim() ? req.body.b2FileId.trim().slice(0, 256) : null;
      const caption = String(req.body?.caption || '').trim().slice(0, 300);

      const profile = getProfileById(userId);
      const uploaderName = profile?.display_name || mem.display_name || 'Member';
      const uploaderAvatarUrl = profile?.avatar_url || mem.avatar_url || null;
      const itemId = `fph_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO family_albums (
          id, family_id, uploader_id, uploader_name, uploader_avatar_url, media_url, cloudinary_public_id, b2_file_id, caption, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(itemId, familyId, userId, uploaderName, uploaderAvatarUrl, mediaUrl, cloudinaryPublicId, b2FileId, caption, nowIso);

      const photoObj = {
        id: itemId,
        familyId,
        uploaderId: userId,
        uploaderName,
        uploaderAvatarUrl,
        mediaUrl,
        cloudinaryPublicId,
        b2FileId,
        caption,
        createdAt: nowIso,
      };

      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestSetOrPatchDoc(fbToken, `families/${familyId}/albums/${itemId}`, photoObj, { createOnly: true, timestampKeys: [] });
      }

      return res.json({ photo: photoObj });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to add photo to album' });
    }
  });

  router.delete('/:familyId/albums/:itemId', (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { familyId, itemId } = req.params;
      const mem = getActiveMembership(familyId, userId);
      if (!mem || mem.status !== 'active') return res.status(403).json({ error: 'Active Family membership required.' });

      const row = db.prepare('SELECT * FROM family_albums WHERE id = ? AND family_id = ? LIMIT 1').get(itemId, familyId) as any;
      if (!row) return res.status(404).json({ error: 'Album photo not found.' });
      if (row.uploader_id !== userId && mem.role !== 'owner' && mem.role !== 'admin') {
        return res.status(403).json({ error: 'Only the uploader, Owner, or Admins can delete this photo.' });
      }

      db.prepare('DELETE FROM family_albums WHERE id = ? AND family_id = ?').run(itemId, familyId);
      const fbToken = resolveReqFbToken(req, userId);
      if (fbToken) {
        void fsRestDeleteDoc(fbToken, `families/${familyId}/albums/${itemId}`);
      }
      const pid = row.cloudinary_public_id || row.b2_file_id;
      if (pid) {
        deleteAssetFromCloudinary(pid, 'image').catch(() => {});
      }

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete album photo' });
    }
  });

  return router;
}
