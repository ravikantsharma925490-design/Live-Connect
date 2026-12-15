import { SavedLoginHint } from '@/src/types';

const SAVE_LOGIN_ENABLED_KEY = 'liveconnect_save_login_info';
const SAVED_LOGIN_HINT_KEY = 'liveconnect_saved_login_hint';
const KNOWN_USERNAMES_KEY = 'liveconnect_known_usernames';

/**
 * Save login info preference (stored in browser/device localStorage, default ON).
 * Never stores passwords, tokens, or secrets.
 */
export function isSaveLoginInfoEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return localStorage.getItem(SAVE_LOGIN_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setSaveLoginInfoEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SAVE_LOGIN_ENABLED_KEY, enabled ? 'true' : 'false');
    if (!enabled) {
      localStorage.removeItem(SAVED_LOGIN_HINT_KEY);
      localStorage.removeItem(KNOWN_USERNAMES_KEY);
    }
  } catch {}
}

export function recordKnownAccountEmail(username?: string | null, email?: string | null): void {
  if (typeof window === 'undefined') return;
  if (!isSaveLoginInfoEnabled()) return;
  const cleanU = String(username || '').replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const cleanE = String(email || '').trim().toLowerCase();
  if (cleanU.length < 3 || !cleanE || !cleanE.includes('@')) return;
  try {
    const raw = localStorage.getItem(KNOWN_USERNAMES_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[cleanU] = cleanE;
    const entries = Object.entries(map).slice(-20);
    localStorage.setItem(KNOWN_USERNAMES_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

export function lookupKnownEmailForUsername(username?: string | null): string | null {
  if (typeof window === 'undefined') return null;
  if (!isSaveLoginInfoEnabled()) return null;
  const cleanU = String(username || '').replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (cleanU.length < 3) return null;
  try {
    const raw = localStorage.getItem(KNOWN_USERNAMES_KEY);
    if (raw) {
      const map = JSON.parse(raw) as Record<string, string>;
      if (map?.[cleanU] && map[cleanU].includes('@')) {
        return map[cleanU];
      }
    }
    const hint = getSavedLoginHint();
    if (hint?.username && hint.username.toLowerCase() === cleanU && hint.email?.includes('@')) {
      return hint.email.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

export function getSavedLoginHint(): SavedLoginHint | null {
  if (typeof window === 'undefined') return null;
  if (!isSaveLoginInfoEnabled()) return null;
  try {
    const raw = localStorage.getItem(SAVED_LOGIN_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedLoginHint;
    if (!parsed || (!parsed.email && !parsed.username && !parsed.displayName)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveLoginHint(hint: Omit<SavedLoginHint, 'updatedAt'>): void {
  if (typeof window === 'undefined') return;
  if (!isSaveLoginInfoEnabled()) return;
  try {
    const clean: SavedLoginHint = {
      userId: hint.userId,
      displayName: hint.displayName,
      username: hint.username || null,
      email: hint.email || null,
      avatarUrl: hint.avatarUrl || null,
      provider: hint.provider === 'google' ? 'google' : 'password',
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(SAVED_LOGIN_HINT_KEY, JSON.stringify(clean));
    if (clean.username && clean.email) {
      recordKnownAccountEmail(clean.username, clean.email);
    }
  } catch {}
}

export function clearSavedLoginHint(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SAVED_LOGIN_HINT_KEY);
  } catch {}
}
