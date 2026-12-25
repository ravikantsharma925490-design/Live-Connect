import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { getAuthHeaders, syncRefreshedSessionToken } from '@/src/lib/authHeader';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import {
  fetchPublicProfileByUsernameOrIdFs,
  fetchPublicProfileFs,
} from '@/src/lib/firebase/services';
import type { Profile } from '@/src/types';

export const PENDING_PROFILE_LINK_STORAGE_KEY = 'liveconnect_pending_profile_id';

const SAFE_PROFILE_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;

export function normalizeProfileLinkTarget(value: string | null | undefined): string {
  return String(value || '').trim().replace(/^@+/, '');
}

export function isValidShareProfileId(value: string | null | undefined): value is string {
  const normalized = normalizeProfileLinkTarget(value);
  return Boolean(normalized && SAFE_PROFILE_ID_RE.test(normalized));
}

export type ProfileShareTarget =
  | string
  | {
      username?: string | null;
      userId?: string | null;
    };

function resolveShareParamValue(target: ProfileShareTarget, fallbackUserId?: string): string {
  const rawUsername = typeof target === 'string' ? target : target?.username;
  const rawFallback = typeof target === 'string' ? fallbackUserId : (target?.userId ?? fallbackUserId);

  const cleanUsername = normalizeProfileLinkTarget(rawUsername);
  if (isValidShareProfileId(cleanUsername)) {
    return cleanUsername;
  }
  return normalizeProfileLinkTarget(rawFallback);
}

/**
 * Builds the canonical profile share URL from username (fallback to userId only if unavailable):
 * <APP_URL>/?profile=<username>
 * Never includes phone, email, or private metadata.
 */
export function getProfileShareUrl(
  target: ProfileShareTarget,
  fallbackUserId?: string
): string {
  const paramValue = resolveShareParamValue(target, fallbackUserId);
  if (typeof window === 'undefined') {
    return `?profile=${encodeURIComponent(paramValue)}`;
  }
  const url = new URL(window.location.origin);
  url.searchParams.set('profile', paramValue);
  return url.toString();
}

/**
 * Extracts a safe username or legacy userId from a LiveConnect profile URL, query string, or scanned QR payload.
 */
export function extractProfileIdFromInput(rawInput: string): string | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  try {
    if (trimmed.includes('://') || trimmed.includes('profile=')) {
      const parsed = trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? new URL(trimmed)
        : new URL(
            trimmed.startsWith('?')
              ? `https://liveconnect.local/${trimmed}`
              : `https://liveconnect.local/?${trimmed}`
          );
      const fromParam = parsed.searchParams.get('profile')?.trim();
      if (isValidShareProfileId(fromParam)) {
        return normalizeProfileLinkTarget(fromParam);
      }
      const pathHandleMatch = parsed.pathname.match(/^\/@([A-Za-z0-9_]{3,32})\/?$/);
      if (pathHandleMatch?.[1] && isValidShareProfileId(pathHandleMatch[1])) {
        return pathHandleMatch[1];
      }
    }
  } catch {
    // Fall through to regex extraction
  }

  const match = trimmed.match(/(?:^|[?&])profile=@?([A-Za-z0-9_-]{3,128})(?:&|$)/);
  if (match && match[1] && isValidShareProfileId(match[1])) {
    return normalizeProfileLinkTarget(match[1]);
  }

  return null;
}

export async function copyTextToClipboardSafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

export async function copyProfileLinkSafe(
  target: ProfileShareTarget,
  fallbackUserId?: string
): Promise<boolean> {
  const url = getProfileShareUrl(target, fallbackUserId);
  return copyTextToClipboardSafe(url);
}

/**
 * Shares profile link using Capacitor Share -> navigator.share -> clipboard fallback.
 */
export async function shareProfileLinkSafe(params: {
  userId: string;
  username: string;
  displayName?: string;
}): Promise<'shared' | 'copied' | 'cancelled'> {
  const cleanUsername = normalizeProfileLinkTarget(params.username) || 'user';
  const url = getProfileShareUrl({
    username: cleanUsername !== 'user' || params.username ? cleanUsername : null,
    userId: params.userId,
  });
  const text = `@${cleanUsername} se LiveConnect par connect karo: ${url}`;
  const title = params.displayName
    ? `${params.displayName} (@${cleanUsername}) — LiveConnect`
    : `@${cleanUsername} — LiveConnect`;

  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({
        title,
        text,
        url,
        dialogTitle: 'Share Profile',
      });
      return 'shared';
    } catch {
      // Fall through to navigator.share / clipboard
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title,
        text,
        url,
      });
      return 'shared';
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }

  const copied = await copyTextToClipboardSafe(text);
  return copied ? 'copied' : 'cancelled';
}

export async function fetchResolvedProfileForLink(
  targetIdentifier: string,
  currentUser: Profile | null,
  options?: { isBlocked?: (id: string) => boolean }
): Promise<{ available: boolean; profile?: Profile }> {
  const cleanTarget = normalizeProfileLinkTarget(targetIdentifier);
  if (!isValidShareProfileId(cleanTarget)) {
    return { available: false };
  }

  if (
    currentUser &&
    (cleanTarget === currentUser.id ||
      (currentUser.username && cleanTarget.toLowerCase() === currentUser.username.toLowerCase()))
  ) {
    return { available: true, profile: currentUser };
  }

  if (options?.isBlocked?.(cleanTarget)) {
    return { available: false };
  }

  const viewerId = currentUser?.id;
  const firebaseActive = Boolean(viewerId && isFirebaseSessionActive(viewerId));

  try {
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/users/profile/${encodeURIComponent(cleanTarget)}`, {
      headers,
    });
    const data = await res.json().catch(() => ({}));
    syncRefreshedSessionToken(res, data?.sessionToken);

    if (res.ok && data?.profile) {
      const resolved = data.profile as Profile;
      if (options?.isBlocked?.(resolved.id)) {
        return { available: false };
      }
      if (firebaseActive && viewerId) {
        const fsCheck = await fetchPublicProfileFs(resolved.id, viewerId).catch(() => resolved);
        if (!fsCheck) {
          return { available: false };
        }
      }
      return { available: true, profile: resolved };
    }

    if (res.status === 404 || res.status === 403 || res.status === 400) {
      return { available: false };
    }
  } catch {
    // Network issue fallback in Firebase mode
  }

  if (firebaseActive && viewerId) {
    try {
      const fsProfile = await fetchPublicProfileByUsernameOrIdFs(cleanTarget, viewerId);
      if (fsProfile && !options?.isBlocked?.(fsProfile.id)) {
        return { available: true, profile: fsProfile };
      }
    } catch {
      return { available: false };
    }
  }

  return { available: false };
}
