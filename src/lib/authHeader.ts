import { auth } from '@/src/lib/firebase/client';
import { getClientDeviceId } from '@/src/lib/deviceId';
import { getCachedDeviceLabel, getClientPlatform } from '@/src/lib/passkeyClient';

const SESSION_STORAGE_KEY = 'liveconnect_session_token';

/**
 * Returns HTTP Authorization and tracked device headers for the active session
 * (Firebase ID token + tracked SQLite session token when signed in via Firebase,
 * or SQLite session token otherwise).
 */
export async function getAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const deviceHeaders: Record<string, string> = {};
  if (typeof window !== 'undefined') {
    deviceHeaders['x-device-id'] = getClientDeviceId();
    deviceHeaders['x-device-name'] = getCachedDeviceLabel();
    deviceHeaders['x-device-platform'] = getClientPlatform();
    try {
      const sessTok = localStorage.getItem(SESSION_STORAGE_KEY);
      if (sessTok) {
        deviceHeaders['x-session-token'] = sessTok;
      }
    } catch {}
  }

  try {
    if (auth.currentUser) {
      const idToken = await Promise.race<string | null>([
        auth.currentUser.getIdToken(forceRefresh),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (idToken) {
        return {
          ...deviceHeaders,
          'x-firebase-token': idToken,
          Authorization: `Bearer ${idToken}`,
        };
      }
    }
  } catch {
    // Fallback to local SQLite session token if Firebase token retrieval fails
  }

  if (typeof window !== 'undefined') {
    try {
      const token = localStorage.getItem(SESSION_STORAGE_KEY);
      if (token) {
        return {
          ...deviceHeaders,
          Authorization: `Bearer ${token}`,
        };
      }
    } catch {}
  }

  return deviceHeaders;
}

export function syncRefreshedSessionToken(
  res?: Response | null,
  bodySessionToken?: string | null
): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const fromHeader = res?.headers?.get?.('x-refreshed-session-token')?.trim() || '';
    const nextToken = (bodySessionToken && String(bodySessionToken).trim()) || fromHeader;
    if (!nextToken) return null;
    localStorage.setItem(SESSION_STORAGE_KEY, nextToken);
    window.dispatchEvent(
      new CustomEvent('liveconnect_session_token_refreshed', {
        detail: { token: nextToken },
      })
    );
    return nextToken;
  } catch {
    return null;
  }
}
