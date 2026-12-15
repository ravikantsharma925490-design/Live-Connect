import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { getAuthHeaders, syncRefreshedSessionToken } from '@/src/lib/authHeader';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { fetchPublicProfileFs } from '@/src/lib/firebase/services';
import type { Profile } from '@/src/types';

export const PENDING_PROFILE_LINK_STORAGE_KEY = 'liveconnect_pending_profile_id';

const SAFE_PROFILE_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;

export function isValidShareProfileId(value: string | null | undefined): value is string {
  return Boolean(value && SAFE_PROFILE_ID_RE.test(value.trim()));
}

/**
 * Builds the canonical profile share URL strictly from userId:
 * <APP_URL>/?profile=<userId>
 * Never includes phone, email, or private metadata.
 */
export function getProfileShareUrl(userId: string): string {
  const cleanId = String(userId || '').trim();
  if (typeof window === 'undefined') {
    return `?profile=${encodeURIComponent(cleanId)}`;
  }
  const url = new URL(window.location.origin);
  url.searchParams.set('profile', cleanId);
  return url.toString();
}

/**
 * Extracts a safe userId from a LiveConnect profile URL, query string, or scanned QR payload.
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
        return fromParam;
      }
    }
  } catch {
    // Fall through to regex extraction
  }

  const match = trimmed.match(/(?:^|[?&])profile=([A-Za-z0-9_-]{3,128})(?:&|$)/);
  if (match && match[1] && isValidShareProfileId(match[1])) {
    return match[1];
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

export async function copyProfileLinkSafe(userId: string): Promise<boolean> {
  const url = getProfileShareUrl(userId);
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
  const cleanUsername = String(params.username || 'user').replace(/^@+/, '').trim() || 'user';
  const url = getProfileShareUrl(params.userId);
  const text = `@${cleanUsername} ko LiveConnect par follow karo: ${url}`;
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
  targetUserId: string,
  currentUser: Profile | null,
  options?: { isBlocked?: (id: string) => boolean }
): Promise<{ available: boolean; profile?: Profile }> {
  const cleanId = String(targetUserId || '').trim();
  if (!isValidShareProfileId(cleanId)) {
    return { available: false };
  }

  if (currentUser && cleanId === currentUser.id) {
    return { available: true, profile: currentUser };
  }

  if (options?.isBlocked?.(cleanId)) {
    return { available: false };
  }

  const viewerId = currentUser?.id;
  const firebaseActive = Boolean(viewerId && isFirebaseSessionActive(viewerId));

  try {
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/users/profile/${encodeURIComponent(cleanId)}`, {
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
        const fsCheck = await fetchPublicProfileFs(cleanId, viewerId).catch(() => resolved);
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
      const fsProfile = await fetchPublicProfileFs(cleanId, viewerId);
      if (fsProfile && !options?.isBlocked?.(fsProfile.id)) {
        return { available: true, profile: fsProfile };
      }
    } catch {
      return { available: false };
    }
  }

  return { available: false };
}
