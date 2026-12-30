import { auth, googleProvider } from '@/src/lib/firebase/client';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { reauthenticateWithGoogleAuto } from '@/src/lib/googleAuthClient';
import type { OfficialMessage, SocialMediaHandleItem, VerificationRequestRecord } from '@/src/types';

export type AdminRole = 'super_admin' | 'moderator' | 'support';

export interface AdminPermissions {
  dashboard: boolean;
  analytics: boolean;
  usersView: boolean;
  usersManage: boolean;
  reports: boolean;
  families: boolean;
  logs: boolean;
  settings: boolean;
  appeals: boolean;
  officialChat: boolean;
  bannedWords: boolean;
  roles: boolean;
  tickets: boolean;
  verificationRequests: boolean;
  storage?: boolean;
}

export interface AdminAuthState {
  userId: string;
  email: string;
  adminRole: AdminRole;
  permissions: AdminPermissions;
  officialChatModeratorsEnabled?: boolean;
  needsPinSetup: boolean;
  pinLockedUntil: string | null;
  remainingAttempts: number;
  pinSessionValid: boolean;
  pinSessionExpiresAt: string | null;
  idleTimeoutSeconds: number;
}

export interface AdminStorageStatus {
  cloudinary: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    plan: string | null;
    lastUpdated: string | null;
    storageBytes: number;
    storageLimitBytes: number | null;
    storageCreditsUsage: number;
    bandwidthBytes: number;
    bandwidthLimitBytes: number | null;
    bandwidthCreditsUsage: number;
    transformationsUsage: number;
    transformationsCreditsUsage: number;
    creditsUsage: number;
    creditsLimit: number | null;
    creditsUsedPercent: number | null;
    objectsCount: number;
    resourcesCount: number;
    derivedResourcesCount: number;
    requestsCount: number;
    error: string | null;
    checkedAt: string;
  };
  b2: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    bucketName: string | null;
    totalBytes: number;
    freeLimitBytes: number;
    usedPercent: number;
    fileCount: number;
    truncated: boolean;
    categories: {
      profile: { count: number; bytes: number };
      photos: { count: number; bytes: number };
      videos: { count: number; bytes: number };
      voiceNotes: { count: number; bytes: number };
      other: { count: number; bytes: number };
    };
    error: string | null;
    checkedAt: string;
  };
  localFallback: {
    fileCount: number;
    totalBytes: number;
  };
  databaseStats: {
    profilePhotos: number;
    chatPhotos: number;
    chatVideos: number;
    chatVoiceNotes: number;
    cloudinaryRefs: number;
    b2Refs: number;
    localRefs: number;
  };
  retention: {
    days: number;
    enabled: boolean;
  };
  fetchedAt: string;
  serverUptimeSeconds: number;
  cached: boolean;
  cacheAgeSeconds: number;
  nextRefreshAllowedInSeconds: number;
}

const ADMIN_SESSION_STORAGE_KEY = 'liveconnect_admin_session_token';

export function getStoredAdminSessionToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAdminSessionToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export class AdminApiError extends Error {
  status: number;
  code?: string;
  data?: any;
  constructor(message: string, status: number, code?: string, data?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function getFirebaseIdToken(forceRefresh = false): Promise<string> {
  if (!auth.currentUser) return '';
  try {
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return '';
  }
}

export async function reauthenticateGoogleFresh(): Promise<string> {
  return await reauthenticateWithGoogleAuto(auth, googleProvider);
}

async function adminFetch<T>(
  path: string,
  options: RequestInit & { forceRefreshToken?: boolean } = {}
): Promise<T> {
  const { forceRefreshToken, headers: customHeaders, ...rest } = options;
  const idToken = await getFirebaseIdToken(Boolean(forceRefreshToken));
  const pinSession = getStoredAdminSessionToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    ...(pinSession ? { 'x-admin-session': pinSession } : {}),
    ...((customHeaders as Record<string, string>) || {}),
  };

  const res = await fetch(`/api/admin${path}`, {
    ...rest,
    headers,
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (data?.code === 'PIN_SESSION_EXPIRED') {
      setStoredAdminSessionToken(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('liveconnect_admin_pin_expired'));
      }
    }
    throw new AdminApiError(
      data?.error || (res.status === 404 ? 'Not found' : 'Admin request failed'),
      res.status,
      data?.code,
      data
    );
  }

  return data as T;
}

export const adminApi = {
  getAuthState: () => adminFetch<AdminAuthState>('/auth/state'),

  setupPin: async (pin: string, confirmPin: string) => {
    const res = await adminFetch<{
      success: boolean;
      adminSessionToken: string;
      expiresAt: string;
      adminRole: AdminRole;
    }>('/auth/pin/setup', {
      method: 'POST',
      body: JSON.stringify({ pin, confirmPin }),
    });
    if (res.adminSessionToken) {
      setStoredAdminSessionToken(res.adminSessionToken);
    }
    return res;
  },

  verifyPin: async (pin: string) => {
    const res = await adminFetch<{
      success: boolean;
      adminSessionToken: string;
      expiresAt: string;
      adminRole: AdminRole;
    }>('/auth/pin/verify', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
    if (res.adminSessionToken) {
      setStoredAdminSessionToken(res.adminSessionToken);
    }
    return res;
  },

  changePin: async (newPin: string, confirmPin: string, mode: 'change' | 'forgot') => {
    const res = await adminFetch<{
      success: boolean;
      adminSessionToken: string;
      expiresAt: string;
    }>('/auth/pin/change', {
      method: 'POST',
      forceRefreshToken: true,
      body: JSON.stringify({ newPin, confirmPin, mode }),
    });
    if (res.adminSessionToken) {
      setStoredAdminSessionToken(res.adminSessionToken);
    }
    return res;
  },

  ping: () => adminFetch<{ ok: boolean; expiresAt: string }>('/auth/ping', { method: 'POST', body: '{}' }),

  logout: async () => {
    try {
      await adminFetch<{ success: boolean }>('/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      // ignore
    } finally {
      setStoredAdminSessionToken(null);
    }
  },

  getDashboard: () =>
    adminFetch<{
      totalUsers: number;
      newUsersToday: number;
      onlineNow: number;
      messagesToday: number;
      audioCallsToday: number;
      videoCallsToday: number;
      totalFamilies: number;
      pendingReportsCount: number;
      pendingAppealsCount: number;
      openTicketsCount: number;
    }>('/dashboard'),

  getStorageStatus: (force = false) =>
    adminFetch<AdminStorageStatus>(`/storage-status${force ? '?force=1' : ''}`),

  getAnalytics: (range: 'daily' | 'weekly' | 'monthly') =>
    adminFetch<{
      range: 'daily' | 'weekly' | 'monthly';
      userGrowth: Array<{ label: string; count: number }>;
      topActiveUsers: Array<{
        userId: string;
        displayName: string;
        username: string;
        avatarUrl?: string | null;
        messageCount: number;
        callCount: number;
        totalActivity: number;
      }>;
      topActiveFamilies: Array<{
        familyId: string;
        name: string;
        memberCount: number;
        messageCount: number;
      }>;
      peakOnlineHours: Array<{ hour: number; label: string; count: number }>;
    }>(`/analytics?range=${encodeURIComponent(range)}`),

  getUsers: (params: {
    q?: string;
    status?: string;
    verified?: string;
    page?: number;
    limit?: number;
    refresh?: boolean;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.status) qs.set('status', params.status);
    if (params.verified) qs.set('verified', params.verified);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.refresh) qs.set('refresh', '1');
    return adminFetch<{
      users: any[];
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasMore: boolean;
    }>(`/users?${qs.toString()}`);
  },

  bulkUserAction: (payload: {
    userIds: string[];
    action: 'verify' | 'unverify' | 'warn' | 'suspend' | 'restore' | 'force_logout' | 'delete';
    reason?: string;
    durationDays?: number;
  }) =>
    adminFetch<{ success: boolean; action: string; affected: number; skipped: number; errors?: string[] }>(
      '/users/bulk-action',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getWarnings: (params: { q?: string; page?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return adminFetch<{
      warnings: any[];
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasMore: boolean;
      settings: { warningThreshold: number; warningAutoAction: string; warningSuspendDays: number };
    }>(`/warnings?${qs.toString()}`);
  },

  removeWarning: (warningId: string) =>
    adminFetch<{ success: boolean; warningId: string; userId: string; strikeCount: number }>(
      `/warnings/${encodeURIComponent(warningId)}`,
      { method: 'DELETE', body: '{}' }
    ),

  getUserDetail: (userId: string) => adminFetch<any>(`/users/${encodeURIComponent(userId)}`),

  revealUserPhone: (userId: string) =>
    adminFetch<{ success: boolean; phoneNumber: string | null }>(
      `/users/${encodeURIComponent(userId)}/reveal-phone`,
      {
        method: 'POST',
        body: '{}',
      }
    ),

  forceLogoutUser: (userId: string, reason?: string) =>
    adminFetch<{ success: boolean }>(`/users/${encodeURIComponent(userId)}/force-logout`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  toggleVerifyUser: (userId: string, verified: boolean) =>
    adminFetch<{ success: boolean; isVerified: boolean }>(`/users/${encodeURIComponent(userId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({ verified }),
    }),

  deleteUser: (userId: string, reason?: string) =>
    adminFetch<{ success: boolean }>(`/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    }),

  moderateUser: (
    userId: string,
    payload: {
      action: 'warn' | 'restrict' | 'suspend' | 'permanent_ban' | 'ban' | 'restore';
      reason: string;
      ruleBroken?: string;
      durationDays?: number;
    }
  ) =>
    adminFetch<any>(`/users/${encodeURIComponent(userId)}/moderate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getReports: (params: { status?: string; targetType?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.targetType) qs.set('targetType', params.targetType);
    return adminFetch<{ reports: any[] }>(`/reports?${qs.toString()}`);
  },

  resolveReport: (
    reportId: string,
    payload: {
      action: 'warn_user' | 'delete_message' | 'suspend_user' | 'ban_user' | 'reject' | 'resolve';
      note?: string;
      durationDays?: number;
    }
  ) =>
    adminFetch<{ success: boolean; status: string }>(`/reports/${encodeURIComponent(reportId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFamilies: (q?: string) =>
    adminFetch<{ families: any[] }>(`/families${q ? `?q=${encodeURIComponent(q)}` : ''}`),

  getFamilyMembers: (familyId: string, q?: string) =>
    adminFetch<{ members: any[] }>(
      `/families/${encodeURIComponent(familyId)}/members${q ? `?q=${encodeURIComponent(q)}` : ''}`
    ),

  suspendFamily: (familyId: string, suspend: boolean, reason?: string) =>
    adminFetch<{ success: boolean; isSuspended: boolean }>(
      `/families/${encodeURIComponent(familyId)}/suspend`,
      { method: 'POST', body: JSON.stringify({ suspend, reason }) }
    ),

  deleteFamily: (familyId: string, reason?: string) =>
    adminFetch<{ success: boolean }>(`/families/${encodeURIComponent(familyId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    }),

  removeFamilyMember: (familyId: string, userId: string) =>
    adminFetch<{ success: boolean }>(
      `/families/${encodeURIComponent(familyId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE', body: '{}' }
    ),

  transferFamilyOwner: (familyId: string, newOwnerId: string) =>
    adminFetch<{ success: boolean }>(`/families/${encodeURIComponent(familyId)}/transfer-owner`, {
      method: 'POST',
      body: JSON.stringify({ newOwnerId }),
    }),

  getLogs: (params: { q?: string; action?: string; page?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.action) qs.set('action', params.action);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return adminFetch<{
      logs: any[];
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasMore: boolean;
    }>(`/logs?${qs.toString()}`);
  },

  getSettings: () =>
    adminFetch<{
      maintenanceMode: boolean;
      maintenanceMessage: string;
      warningThreshold: number;
      warningAutoAction: 'suspend' | 'ban';
      warningSuspendDays: number;
      officialChatModeratorsEnabled?: boolean;
      socialMediaHandles?: SocialMediaHandleItem[];
    }>('/settings'),

  updateSocialHandles: (handles: SocialMediaHandleItem[]) =>
    adminFetch<{ success: boolean; socialMediaHandles: SocialMediaHandleItem[] }>(
      '/settings/social-handles',
      {
        method: 'POST',
        body: JSON.stringify({ handles }),
      }
    ),

  updateMaintenance: (enabled: boolean, message: string) =>
    adminFetch<{ success: boolean; maintenanceMode: boolean; maintenanceMessage: string }>(
      '/settings/maintenance',
      { method: 'POST', body: JSON.stringify({ enabled, message }) }
    ),

  updateOfficialChatModerators: (enabled: boolean) =>
    adminFetch<{ success: boolean; officialChatModeratorsEnabled: boolean }>(
      '/settings/official-chat-moderators',
      { method: 'POST', body: JSON.stringify({ enabled }) }
    ),

  updateWarningSettings: (payload: {
    warningThreshold: number;
    warningAutoAction: 'suspend' | 'ban';
    warningSuspendDays: number;
  }) =>
    adminFetch<{ success: boolean }>('/settings/warnings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAppeals: (status?: string, page = 1, limit = 50) => {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    qs.set('page', String(page));
    qs.set('limit', String(limit));
    return adminFetch<{
      appeals: any[];
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasMore: boolean;
    }>(`/appeals?${qs.toString()}`);
  },

  reviewAppeal: (appealId: string, decision: 'approved' | 'rejected', note?: string) =>
    adminFetch<{ success: boolean; status: string }>(`/appeals/${encodeURIComponent(appealId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    }),

  getOfficialMessages: () =>
    adminFetch<{ messages: OfficialMessage[]; moderatorsEnabled: boolean }>('/official-chat'),

  sendOfficialMessage: (payload: { text: string; imageUrl?: string | null }) =>
    adminFetch<{ success: boolean; message: OfficialMessage; estimatedRecipients: number }>(
      '/official-chat',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteOfficialMessage: (messageId: string) =>
    adminFetch<{ success: boolean; messageId: string }>(
      `/official-chat/${encodeURIComponent(messageId)}`,
      {
        method: 'DELETE',
        body: '{}',
      }
    ),

  uploadOfficialImage: async (file: File): Promise<{ url: string }> => {
    const idToken = await getFirebaseIdToken(false);
    const fallbackAuthHeaders = idToken ? {} : await getAuthHeaders().catch(() => ({}));
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
    const commaIdx = dataUrl.indexOf(',');
    const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    const res = await fetch('/api/media/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...fallbackAuthHeaders,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify({
        base64Data,
        mimeType: file.type || 'image/jpeg',
        fileName: file.name || `official_${Date.now()}.jpg`,
        mediaType: 'image',
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.url) {
      throw new AdminApiError(json?.error || 'Failed to upload image', res.status);
    }
    return { url: json.url as string };
  },

  getBannedWords: () => adminFetch<{ words: any[] }>('/banned-words'),

  createBannedWord: (word: string, matchMode: 'substring' | 'exact', action: 'block' | 'flag') =>
    adminFetch<{ word: any }>('/banned-words', {
      method: 'POST',
      body: JSON.stringify({ word, matchMode, action }),
    }),

  updateBannedWord: (
    wordId: string,
    payload: { word?: string; matchMode?: 'substring' | 'exact'; action?: 'block' | 'flag' }
  ) =>
    adminFetch<{ word: any }>(`/banned-words/${encodeURIComponent(wordId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteBannedWord: (wordId: string) =>
    adminFetch<{ success: boolean }>(`/banned-words/${encodeURIComponent(wordId)}`, {
      method: 'DELETE',
      body: '{}',
    }),

  getRoles: () => adminFetch<{ admins: any[]; superAdminEmail: string }>('/roles'),

  assignRole: (payload: { userId?: string; identifier?: string; role: 'moderator' | 'support' | 'none' }) =>
    adminFetch<{ success: boolean; targetUser: any }>('/roles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTickets: (status?: string) =>
    adminFetch<{ tickets: any[] }>(`/tickets${status ? `?status=${encodeURIComponent(status)}` : ''}`),

  replyTicket: (ticketId: string, message: string, closeTicket?: boolean) =>
    adminFetch<{ ticket: any }>(`/tickets/${encodeURIComponent(ticketId)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message, closeTicket }),
    }),

  updateTicketStatus: (ticketId: string, status: 'open' | 'closed') =>
    adminFetch<{ ticket: any }>(`/tickets/${encodeURIComponent(ticketId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  getVerificationRequests: (status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending') =>
    adminFetch<{ requests: VerificationRequestRecord[] }>(
      `/verification-requests?status=${encodeURIComponent(status)}`
    ),

  approveVerificationRequest: (requestId: string) =>
    adminFetch<{ success: boolean; status: string; userId: string }>(
      `/verification-requests/${encodeURIComponent(requestId)}/approve`,
      { method: 'POST', body: '{}' }
    ),

  rejectVerificationRequest: (requestId: string, reason?: string) =>
    adminFetch<{ success: boolean; status: string; rejectionReason: string | null }>(
      `/verification-requests/${encodeURIComponent(requestId)}/reject`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    ),

  getBroadcasts: () =>
    adminFetch<{
      broadcasts: Array<{
        id: string;
        title: string;
        message: string;
        createdBy: string;
        createdByEmail?: string | null;
        createdAt: string;
      }>;
      estimatedRecipients: number;
    }>('/broadcasts'),

  sendBroadcast: (payload: { title: string; message: string }) =>
    adminFetch<{
      success: boolean;
      broadcast: {
        id: string;
        title: string;
        message: string;
        createdBy: string;
        createdByEmail?: string | null;
        createdAt: string;
      };
      estimatedRecipients: number;
    }>('/broadcasts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAppUpdateConfig: () =>
    adminFetch<{
      config: {
        enabled: boolean;
        title: string;
        message: string;
        latestVersion: string;
        forceUpdate: boolean;
        downloadUrl: string;
        buttonText: string;
      };
    }>('/app-update'),

  saveAppUpdateConfig: (payload: {
    enabled: boolean;
    title: string;
    message: string;
    latestVersion: string;
    forceUpdate: boolean;
    downloadUrl: string;
    buttonText: string;
  }) =>
    adminFetch<{
      success: boolean;
      config: {
        enabled: boolean;
        title: string;
        message: string;
        latestVersion: string;
        forceUpdate: boolean;
        downloadUrl: string;
        buttonText: string;
      };
    }>('/app-update', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAdminChatThemes: () =>
    adminFetch<{
      customThemes: Array<{
        id: string;
        name: string;
        group: 'solid' | 'gradient' | 'pattern';
        primaryColor: string;
        secondaryColor?: string;
        lightFeedBg: string;
        darkFeedBg: string;
        pattern?: string;
        forcesDarkFeed?: boolean;
        enabled?: boolean;
      }>;
      disabledThemeIds: string[];
    }>('/chat-themes'),

  saveAdminChatThemes: (payload: {
    customThemes: Array<{
      id: string;
      name: string;
      group: 'solid' | 'gradient' | 'pattern';
      primaryColor: string;
      secondaryColor?: string;
      lightFeedBg: string;
      darkFeedBg: string;
      pattern?: string;
      forcesDarkFeed?: boolean;
      enabled?: boolean;
    }>;
    disabledThemeIds: string[];
  }) =>
    adminFetch<{
      success: boolean;
      customThemes: any[];
      disabledThemeIds: string[];
    }>('/chat-themes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
