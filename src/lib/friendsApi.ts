import { getAuthHeaders, syncRefreshedSessionToken } from './authHeader';
import type {
  ContactMatchResponse,
  FriendSuggestion,
  Profile,
  SelfProfileMeta,
} from '@/src/types';

async function parseJsonSafe(res: Response) {
  try {
    const data = await res.json();
    syncRefreshedSessionToken(res, data?.sessionToken);
    return data;
  } catch {
    syncRefreshedSessionToken(res, null);
    return {};
  }
}

export async function fetchSelfProfileMeta(
  explicitAuthHeaders?: Record<string, string>
): Promise<{ profile: Profile | null; selfMeta: SelfProfileMeta } | null> {
  const authHeaders = explicitAuthHeaders || (await getAuthHeaders());
  if (!authHeaders.Authorization) return null;

  const res = await fetch('/api/profile/self', {
    headers: { ...authHeaders },
  });
  if (!res.ok) return null;
  const data = await parseJsonSafe(res);
  if (!data?.selfMeta) return null;
  return data;
}

export async function preparePhoneForSaveApi(
  payload: { phoneNumber: string; countryDialCode?: string },
  explicitAuthHeaders?: Record<string, string>
): Promise<{ success: boolean; phoneNumber?: string; phoneHash?: string; error?: string }> {
  const authHeaders = explicitAuthHeaders || (await getAuthHeaders());
  const res = await fetch('/api/profile/prepare-phone', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return { success: false, error: data?.error || 'Invalid or duplicate phone number.' };
  }
  return {
    success: true,
    phoneNumber: data.phoneNumber,
    phoneHash: data.phoneHash,
  };
}

export async function completeRequiredProfileApi(payload: {
  phoneNumber: string;
  countryDialCode: string;
  age: number;
  ageConfirmed: boolean;
  displayName?: string;
  username?: string;
  avatarUrl?: string | null;
  gender?: string | null;
  country?: string | null;
  isPrivate?: boolean;
}): Promise<{
  success: boolean;
  profile?: Profile;
  selfMeta?: SelfProfileMeta;
  phoneNumber?: string;
  phoneHash?: string;
  previousPhoneHash?: string | null;
  error?: string;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/profile/complete-required', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return { success: false, error: data?.error || 'Failed to save required details.' };
  }
  return {
    success: true,
    profile: data.profile,
    selfMeta: data.selfMeta,
    phoneNumber: data.phoneNumber,
    phoneHash: data.phoneHash,
    previousPhoneHash: data.previousPhoneHash ?? null,
  };
}

export async function updatePrivatePhoneAgeApi(payload: {
  phoneNumber: string;
  countryDialCode: string;
  age: number;
}): Promise<{
  success: boolean;
  profile?: Profile;
  selfMeta?: SelfProfileMeta;
  phoneNumber?: string;
  phoneHash?: string;
  previousPhoneHash?: string | null;
  error?: string;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/profile/update-private', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return { success: false, error: data?.error || 'Failed to update phone number and age.' };
  }
  return {
    success: true,
    profile: data.profile,
    selfMeta: data.selfMeta,
    phoneNumber: data.phoneNumber,
    phoneHash: data.phoneHash,
    previousPhoneHash: data.previousPhoneHash ?? null,
  };
}

export async function updateProfilePrivacySettingsApi(payload: {
  isPrivate?: boolean;
  findFriendsEnabled?: boolean;
  useMyLocation?: boolean;
}): Promise<{
  success: boolean;
  profile?: Profile;
  isPrivate?: boolean;
  findFriendsEnabled?: boolean;
  useMyLocation?: boolean;
  error?: string;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/profile/settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return { success: false, error: data?.error || 'Failed to update settings' };
  }
  return data;
}

export async function syncIpLocationApi(explicitAuthHeaders?: Record<string, string>): Promise<void> {
  try {
    const authHeaders = explicitAuthHeaders || (await getAuthHeaders());
    if (!authHeaders.Authorization) return;
    await fetch('/api/location/ip-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: '{}',
    });
  } catch {
    // Best-effort offline GeoIP enrichment
  }
}

export async function syncCoarseGpsLocationApi(lat: number, lng: number): Promise<boolean> {
  try {
    const authHeaders = await getAuthHeaders();
    if (!authHeaders.Authorization) return false;
    const res = await fetch('/api/location/gps', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ lat, lng }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchFriendSuggestionsApi(
  offset = 0,
  limit = 25
): Promise<{
  enabled: boolean;
  suggestions: FriendSuggestion[];
  nextOffset: number;
  hasMore: boolean;
  totalEligible: number;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/suggestions?offset=${offset}&limit=${limit}`, {
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to load friend suggestions');
  }
  return data;
}

export async function dismissFriendSuggestionApi(targetId: string): Promise<boolean> {
  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch(`/api/friends/suggestions/${encodeURIComponent(targetId)}/dismiss`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: '{}',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function matchContactsApi(
  phones: Array<{ rawPhone: string; countryCode?: string }>,
  defaultCountryDialCode = '+91'
): Promise<ContactMatchResponse> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/friends/contacts/match', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({ phones, defaultCountryDialCode }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to match contacts');
  }
  return data;
}

const SOCIAL_SNAPSHOT_STORAGE_PREFIX = 'lc_social_snapshot_v1_';
const SOCIAL_BOOT_ID_SESSION_PREFIX = 'lc_social_boot_v1_';
const bootSyncedThisLoad = new Set<string>();
const inFlightSnapshotSync = new Map<
  string,
  Promise<{
    incoming: import('@/src/types').FriendRequestItem[];
    outgoingIds: string[];
    friendIds: string[];
  } | null>
>();

function resolveSnapshotUserId(explicitUserId?: string | null): string | null {
  if (explicitUserId && typeof explicitUserId === 'string') return explicitUserId;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('liveconnect_cached_profile');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.id === 'string' && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

export function getCachedSocialSnapshot(explicitUserId?: string | null): string | null {
  if (typeof window === 'undefined') return null;
  const uid = resolveSnapshotUserId(explicitUserId);
  if (!uid) return null;
  try {
    const val = window.localStorage.getItem(`${SOCIAL_SNAPSHOT_STORAGE_PREFIX}${uid}`);
    return val && val.startsWith('lcsoc1.') ? val : null;
  } catch {
    return null;
  }
}

function cacheSocialSnapshotFromResponse(explicitUserId: string | null | undefined, data: any): void {
  if (typeof window === 'undefined' || !data || typeof data !== 'object') return;
  const uid = resolveSnapshotUserId(explicitUserId);
  if (!uid) return;
  try {
    if (typeof data.socialSnapshot === 'string' && data.socialSnapshot.startsWith('lcsoc1.')) {
      window.localStorage.setItem(`${SOCIAL_SNAPSHOT_STORAGE_PREFIX}${uid}`, data.socialSnapshot);
    }
    if (typeof data.serverBootId === 'string' && data.serverBootId) {
      window.sessionStorage.setItem(`${SOCIAL_BOOT_ID_SESSION_PREFIX}${uid}`, data.serverBootId);
    }
  } catch {
    // ignore storage quota errors
  }
}

export async function syncSocialSnapshotApi(
  explicitUserId?: string | null,
  force = false
): Promise<{
  incoming: import('@/src/types').FriendRequestItem[];
  outgoingIds: string[];
  friendIds: string[];
} | null> {
  const uid = resolveSnapshotUserId(explicitUserId);
  const snapshot = getCachedSocialSnapshot(uid);
  if (!uid || !snapshot) return null;

  const existing = inFlightSnapshotSync.get(uid);
  if (existing && !force) return existing;

  const job = (async () => {
    try {
      const authHeaders = await getAuthHeaders();
      if (!authHeaders.Authorization) return null;
      const res = await fetch('/api/friends/sync-snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ snapshot, force }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) return null;
      bootSyncedThisLoad.add(uid);
      cacheSocialSnapshotFromResponse(uid, data);
      return {
        incoming: Array.isArray(data.incoming) ? data.incoming : [],
        outgoingIds: Array.isArray(data.outgoingIds) ? data.outgoingIds : [],
        friendIds: Array.isArray(data.friendIds) ? data.friendIds : [],
      };
    } catch {
      return null;
    } finally {
      inFlightSnapshotSync.delete(uid);
    }
  })();

  inFlightSnapshotSync.set(uid, job);
  return job;
}

export async function fetchFriendRequestsApi(explicitUserId?: string | null): Promise<{
  incoming: import('@/src/types').FriendRequestItem[];
  outgoingIds: string[];
  friendIds: string[];
}> {
  const uid = resolveSnapshotUserId(explicitUserId);
  const cachedSnapshot = getCachedSocialSnapshot(uid);
  const authHeaders = await getAuthHeaders();
  const headers: Record<string, string> = { ...authHeaders };
  if (cachedSnapshot && cachedSnapshot.length <= 3500) {
    headers['x-social-snapshot'] = cachedSnapshot;
  }

  const res = await fetch('/api/friends/requests', { headers });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to load friend requests');
  }

  // If the backend restarted/redeployed (new serverBootId) or this page load hasn't rehydrated yet,
  // post the full cached snapshot body so larger snapshots (>3500 bytes) also restore SQLite atomically.
  let previousBootId: string | null = null;
  if (uid && typeof window !== 'undefined') {
    try {
      previousBootId = window.sessionStorage.getItem(`${SOCIAL_BOOT_ID_SESSION_PREFIX}${uid}`);
    } catch {
      previousBootId = null;
    }
  }
  const bootChanged = Boolean(
    uid &&
      cachedSnapshot &&
      ((data?.serverBootId && previousBootId !== data.serverBootId) || !bootSyncedThisLoad.has(uid))
  );

  if (bootChanged) {
    const synced = await syncSocialSnapshotApi(uid, false);
    if (synced) {
      return synced;
    }
  }

  if (uid) bootSyncedThisLoad.add(uid);
  cacheSocialSnapshotFromResponse(uid, data);
  return {
    incoming: Array.isArray(data.incoming) ? data.incoming : [],
    outgoingIds: Array.isArray(data.outgoingIds) ? data.outgoingIds : [],
    friendIds: Array.isArray(data.friendIds) ? data.friendIds : [],
  };
}

export async function fetchFriendsListApi(explicitUserId?: string | null): Promise<import('@/src/types').Profile[]> {
  const uid = resolveSnapshotUserId(explicitUserId);
  const cachedSnapshot = getCachedSocialSnapshot(uid);
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/friends/list', {
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to load friends list');
  }

  let previousBootId: string | null = null;
  if (uid && typeof window !== 'undefined') {
    try {
      previousBootId = window.sessionStorage.getItem(`${SOCIAL_BOOT_ID_SESSION_PREFIX}${uid}`);
    } catch {
      previousBootId = null;
    }
  }
  if (uid && cachedSnapshot && data?.serverBootId && previousBootId !== data.serverBootId) {
    await syncSocialSnapshotApi(uid, false);
    const retryRes = await fetch('/api/friends/list', { headers: { ...authHeaders } });
    const retryData = await parseJsonSafe(retryRes);
    if (retryRes.ok) {
      cacheSocialSnapshotFromResponse(uid, retryData);
      return Array.isArray(retryData.friends) ? retryData.friends : [];
    }
  }

  cacheSocialSnapshotFromResponse(uid, data);
  return Array.isArray(data.friends) ? data.friends : [];
}

export async function sendFriendRequestApi(
  targetUserId: string,
  options?: { firestoreSynced?: boolean; userId?: string | null }
): Promise<{
  success: boolean;
  isFriend?: boolean;
  requested?: boolean;
  accepted?: boolean;
  conversationId?: string | null;
  error?: string;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/friends/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({
      targetUserId,
      firestoreSynced: Boolean(options?.firestoreSynced),
    }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) return { success: false, error: data?.error || 'Failed to send friend request' };
  cacheSocialSnapshotFromResponse(options?.userId, data);
  return data;
}

export async function cancelFriendRequestApi(targetUserId: string, explicitUserId?: string | null): Promise<boolean> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/request/${encodeURIComponent(targetUserId)}`, {
    method: 'DELETE',
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (res.ok) {
    cacheSocialSnapshotFromResponse(explicitUserId, data);
  }
  return res.ok;
}

export async function respondFriendRequestApi(
  requesterId: string,
  action: 'accept' | 'reject',
  explicitUserId?: string | null
): Promise<{
  success: boolean;
  isFriend?: boolean;
  conversationId?: string | null;
  error?: string;
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/requests/${encodeURIComponent(requesterId)}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ action }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) return { success: false, error: data?.error || 'Failed to respond to friend request' };
  cacheSocialSnapshotFromResponse(explicitUserId, data);
  return data;
}

export async function removeFriendApi(targetUserId: string, explicitUserId?: string | null): Promise<boolean> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/${encodeURIComponent(targetUserId)}`, {
    method: 'DELETE',
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (res.ok) {
    cacheSocialSnapshotFromResponse(explicitUserId, data);
  }
  return res.ok;
}

