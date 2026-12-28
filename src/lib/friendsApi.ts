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

export async function fetchFriendRequestsApi(): Promise<{
  incoming: import('@/src/types').FriendRequestItem[];
  outgoingIds: string[];
  friendIds: string[];
}> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/friends/requests', {
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to load friend requests');
  }
  return {
    incoming: Array.isArray(data.incoming) ? data.incoming : [],
    outgoingIds: Array.isArray(data.outgoingIds) ? data.outgoingIds : [],
    friendIds: Array.isArray(data.friendIds) ? data.friendIds : [],
  };
}

export async function fetchFriendsListApi(): Promise<import('@/src/types').Profile[]> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/friends/list', {
    headers: { ...authHeaders },
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to load friends list');
  }
  return Array.isArray(data.friends) ? data.friends : [];
}

export async function sendFriendRequestApi(targetUserId: string): Promise<{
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
    body: JSON.stringify({ targetUserId }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) return { success: false, error: data?.error || 'Failed to send friend request' };
  return data;
}

export async function cancelFriendRequestApi(targetUserId: string): Promise<boolean> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/request/${encodeURIComponent(targetUserId)}`, {
    method: 'DELETE',
    headers: { ...authHeaders },
  });
  return res.ok;
}

export async function respondFriendRequestApi(
  requesterId: string,
  action: 'accept' | 'reject'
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
  return data;
}

export async function removeFriendApi(targetUserId: string): Promise<boolean> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(`/api/friends/${encodeURIComponent(targetUserId)}`, {
    method: 'DELETE',
    headers: { ...authHeaders },
  });
  return res.ok;
}

