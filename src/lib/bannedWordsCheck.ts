import { getAuthHeaders } from '@/src/lib/authHeader';
import { SocialMediaHandleItem } from '@/src/types';

export interface BannedWordRule {
  id: string;
  word: string;
  matchMode: 'substring' | 'exact';
  action: 'block' | 'flag';
}

export interface UnreadWarningItem {
  id: string;
  reason: string;
  ruleBroken: string;
  strikeNumber: number;
  createdAt: string;
}

export const DEFAULT_SOCIAL_MEDIA_HANDLES: SocialMediaHandleItem[] = [
  {
    id: 'instagram',
    name: 'Instagram',
    handle: '@liveconnect',
    url: '',
    iconType: 'instagram_custom',
    enabled: true,
  },
  {
    id: 'liveconnect',
    name: 'LiveConnect',
    handle: '@liveconnect.app',
    url: '',
    iconType: 'liveconnect',
    enabled: true,
  },
];

export interface AppUpdatePopupConfig {
  enabled: boolean;
  title: string;
  message: string;
  latestVersion: string;
  forceUpdate: boolean;
  downloadUrl: string;
  buttonText: string;
}

export interface ChatThemesConfigPayload {
  customThemes: any[];
  disabledThemeIds: string[];
}

export interface AppConfigSnapshot {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  bannedWords: BannedWordRule[];
  isAdminStaff?: boolean;
  adminRole: 'none' | 'super_admin' | 'moderator' | 'support';
  officialChatModeratorsEnabled?: boolean;
  unreadWarnings: UnreadWarningItem[];
  unreadAnnouncements: Array<{
    id: string;
    title: string;
    message: string;
    createdAt: string;
  }>;
  socialMediaHandles?: SocialMediaHandleItem[];
  forceLogout?: boolean;
  appUpdate?: AppUpdatePopupConfig;
  chatThemes?: ChatThemesConfigPayload;
}

let cachedWords: BannedWordRule[] = [];
let lastFetchedAt = 0;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchBannedWordsLocally(
  text: string,
  words: BannedWordRule[]
): {
  blocked: boolean;
  flagged: boolean;
  matchedWords: Array<{ word: string; action: 'block' | 'flag' }>;
} {
  const input = String(text || '');
  if (!input.trim() || !Array.isArray(words) || words.length === 0) {
    return { blocked: false, flagged: false, matchedWords: [] };
  }
  const lower = input.toLowerCase();
  const matched: Array<{ word: string; action: 'block' | 'flag' }> = [];

  for (const rule of words) {
    const w = String(rule.word || '').trim().toLowerCase();
    if (!w) continue;
    let isMatch = false;
    if (rule.matchMode === 'exact') {
      const rx = new RegExp(`(^|[^a-z0-9_])${escapeRegExp(w)}([^a-z0-9_]|$)`, 'i');
      isMatch = rx.test(lower);
    } else {
      isMatch = lower.includes(w);
    }
    if (isMatch) {
      matched.push({ word: rule.word, action: rule.action === 'flag' ? 'flag' : 'block' });
    }
  }

  return {
    blocked: matched.some((m) => m.action === 'block'),
    flagged: matched.some((m) => m.action === 'flag'),
    matchedWords: matched,
  };
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs = 5000): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(input, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchAppConfigSnapshot(includeAuth = true): Promise<AppConfigSnapshot | null> {
  try {
    const headers = includeAuth ? await getAuthHeaders().catch(() => ({})) : {};
    const res = await fetchWithTimeout(
      '/api/app/config',
      {
        headers: { ...headers },
      },
      5000
    );
    const data = await res.json().catch(() => null);
    if (res.status === 401 && data?.code === 'FORCE_LOGOUT') {
      return {
        maintenanceMode: false,
        maintenanceMessage: '',
        bannedWords: cachedWords,
        adminRole: 'none',
        unreadWarnings: [],
        unreadAnnouncements: [],
        forceLogout: true,
      };
    }
    if (!res.ok || !data) return null;
    if (Array.isArray(data.bannedWords)) {
      cachedWords = data.bannedWords;
      lastFetchedAt = Date.now();
    }
    return {
      maintenanceMode: Boolean(data.maintenanceMode),
      maintenanceMessage: String(data.maintenanceMessage || ''),
      bannedWords: Array.isArray(data.bannedWords) ? data.bannedWords : [],
      isAdminStaff: Boolean(data.isAdminStaff),
      adminRole: data.adminRole || (data.isAdminStaff ? 'moderator' : 'none'),
      officialChatModeratorsEnabled: Boolean(data.officialChatModeratorsEnabled),
      unreadWarnings: Array.isArray(data.unreadWarnings) ? data.unreadWarnings : [],
      unreadAnnouncements: Array.isArray(data.unreadAnnouncements)
        ? data.unreadAnnouncements
        : Array.isArray(data.recentAnnouncements)
          ? data.recentAnnouncements
          : [],
      socialMediaHandles: Array.isArray(data.socialMediaHandles)
        ? data.socialMediaHandles
        : DEFAULT_SOCIAL_MEDIA_HANDLES,
      forceLogout: Boolean(data.forceLogout || data.forceLoggedOut),
      appUpdate:
        data.appUpdate && typeof data.appUpdate === 'object'
          ? {
              enabled: Boolean(data.appUpdate.enabled),
              title: String(data.appUpdate.title || 'New Update Available'),
              message: String(data.appUpdate.message || ''),
              latestVersion: String(data.appUpdate.latestVersion || ''),
              forceUpdate: Boolean(data.appUpdate.forceUpdate),
              downloadUrl: String(data.appUpdate.downloadUrl || ''),
              buttonText: String(data.appUpdate.buttonText || 'Update Now'),
            }
          : undefined,
      chatThemes:
        data.chatThemes && typeof data.chatThemes === 'object'
          ? {
              customThemes: Array.isArray(data.chatThemes.customThemes) ? data.chatThemes.customThemes : [],
              disabledThemeIds: Array.isArray(data.chatThemes.disabledThemeIds)
                ? data.chatThemes.disabledThemeIds
                : [],
            }
          : undefined,
    };
  } catch {
    return null;
  }
}

export async function validateTextAgainstBannedWords(text: string): Promise<{
  blocked: boolean;
  flagged: boolean;
  matchedWords: Array<{ word: string; action: 'block' | 'flag' }>;
  errorMessage?: string;
}> {
  const input = String(text || '').trim();
  if (!input) {
    return { blocked: false, flagged: false, matchedWords: [] };
  }

  // Skip media payload markers when validating text
  if (
    input.startsWith('[IMAGE:') ||
    input.startsWith('[VOICE:') ||
    input.startsWith('[STICKER:') ||
    input.startsWith('[CALL_LOG:')
  ) {
    return { blocked: false, flagged: false, matchedWords: [] };
  }

  if (Date.now() - lastFetchedAt > 45_000) {
    await fetchAppConfigSnapshot(false).catch(() => null);
  }

  if (cachedWords.length > 0) {
    const localResult = matchBannedWordsLocally(input, cachedWords);
    if (localResult.blocked) {
      return {
        ...localResult,
        errorMessage: 'This text contains a restricted word and cannot be used.',
      };
    }
    if (localResult.flagged) {
      return localResult;
    }
  }

  try {
    const headers = await getAuthHeaders().catch(() => ({}));
    const res = await fetchWithTimeout(
      '/api/moderation/check-text',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ text: input }),
      },
      5000
    );
    if (res.ok) {
      const data = await res.json();
      const blocked = Boolean(data?.blocked);
      return {
        blocked,
        flagged: Boolean(data?.flagged),
        matchedWords: Array.isArray(data?.matchedWords) ? data.matchedWords : [],
        errorMessage: blocked ? 'This text contains a restricted word and cannot be used.' : undefined,
      };
    }
  } catch {
    // Fallback gracefully
  }

  return { blocked: false, flagged: false, matchedWords: [] };
}

export async function reportTelemetry(
  eventType: 'dm_sent' | 'family_msg_sent' | 'call_created',
  refId?: string
): Promise<void> {
  try {
    const headers = await getAuthHeaders().catch(() => ({}));
    await fetch('/api/app/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ eventType, refId }),
    });
  } catch {
    // Silent non-blocking telemetry
  }
}
