import { DEFAULT_BUBBLE_ID, isValidBubbleId } from '@/src/lib/chatBubbles';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { db, isFirebaseSessionActive } from '@/src/lib/firebase/client';
import {
  isOfflineOrUnavailableError,
  restCommitWrites,
  restGetDocument,
} from '@/src/lib/firebase/restFallback';
import { doc, getDoc, serverTimestamp, updateDoc } from 'firebase/firestore';

const CACHE_STORAGE_PREFIX = 'liveconnect_bubble_style_';
const SESSION_STORAGE_KEY = 'liveconnect_session_token';
const memoryCache = new Map<string, string>();

function updateStoredSessionToken(nextToken?: string | null) {
  if (!nextToken || typeof window === 'undefined') return;
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, nextToken);
    window.dispatchEvent(
      new CustomEvent('liveconnect_session_token_refreshed', {
        detail: { token: nextToken },
      })
    );
  } catch {}
}

export function getCachedBubbleStyle(
  userId?: string | null,
  fallback?: string | null
): string {
  if (fallback && isValidBubbleId(fallback)) {
    return fallback;
  }
  if (userId) {
    const inMem = memoryCache.get(userId);
    if (inMem && isValidBubbleId(inMem)) return inMem;
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem(`${CACHE_STORAGE_PREFIX}${userId}`);
        if (stored && isValidBubbleId(stored)) {
          memoryCache.set(userId, stored);
          return stored;
        }
      } catch {
        // Ignore storage read error
      }
    }
  }
  return DEFAULT_BUBBLE_ID;
}

export function setCachedBubbleStyle(userId: string | undefined | null, id: string): string {
  const validId = isValidBubbleId(id) ? id : DEFAULT_BUBBLE_ID;
  if (userId) {
    memoryCache.set(userId, validId);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(`${CACHE_STORAGE_PREFIX}${userId}`, validId);
      } catch {
        // Ignore storage write error
      }
    }
  }
  return validId;
}

async function readFirestoreBubbleStyle(
  userId: string
): Promise<{ found: boolean; hasField: boolean; id: string | null }> {
  try {
    const snap = await Promise.race([
      getDoc(doc(db, 'public_profiles', userId)),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          const e = new Error('Firestore timeout') as Error & { code?: string };
          e.code = 'deadline-exceeded';
          reject(e);
        }, 4500)
      ),
    ]);
    if (!snap.exists()) return { found: false, hasField: false, id: null };
    const raw = snap.data()?.bubbleStyle;
    if (typeof raw === 'string' && isValidBubbleId(raw)) {
      return { found: true, hasField: true, id: raw };
    }
    return { found: true, hasField: false, id: null };
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        const restRes = await restGetDocument(`public_profiles/${userId}`);
        if (!restRes.exists || !restRes.data) {
          return { found: false, hasField: false, id: null };
        }
        const raw = restRes.data.bubbleStyle;
        if (typeof raw === 'string' && isValidBubbleId(raw)) {
          return { found: true, hasField: true, id: raw };
        }
        return { found: true, hasField: false, id: null };
      } catch {
        return { found: false, hasField: false, id: null };
      }
    }
    return { found: false, hasField: false, id: null };
  }
}

async function writeFirestoreBubbleStyle(userId: string, id: string): Promise<void> {
  try {
    await Promise.race([
      updateDoc(doc(db, 'public_profiles', userId), {
        bubbleStyle: id,
        updatedAt: serverTimestamp(),
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          const e = new Error('Firestore write timeout') as Error & { code?: string };
          e.code = 'deadline-exceeded';
          reject(e);
        }, 6000)
      ),
    ]);
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      await restCommitWrites([
        {
          type: 'update',
          path: `public_profiles/${userId}`,
          data: { bubbleStyle: id },
          updateMaskFields: ['bubbleStyle', 'updatedAt'],
          serverTimestampFields: ['updatedAt'],
        },
      ]);
      return;
    }
    throw err;
  }
}

export async function fetchMyBubbleStyle(
  userId?: string | null,
  tokenOverride?: string | null,
  preferredFallback?: string | null
): Promise<string> {
  const nonDefaultFallback =
    preferredFallback && isValidBubbleId(preferredFallback) && preferredFallback !== DEFAULT_BUBBLE_ID
      ? preferredFallback
      : null;

  try {
    const authHeaders: Record<string, string> = tokenOverride
      ? { Authorization: `Bearer ${tokenOverride}` }
      : await getAuthHeaders();

    const isFb = Boolean(userId && isFirebaseSessionActive(userId));

    if (isFb && userId) {
      const [fsState, srvStyle] = await Promise.all([
        readFirestoreBubbleStyle(userId),
        (async () => {
          if (!authHeaders.Authorization) return null;
          try {
            const res = await fetch('/api/me/bubble-style', {
              method: 'GET',
              headers: authHeaders,
            });
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            return data?.id && isValidBubbleId(data.id) ? (data.id as string) : null;
          } catch {
            return null;
          }
        })(),
      ]);

      if (fsState.hasField && fsState.id) {
        if (fsState.id !== DEFAULT_BUBBLE_ID) {
          // Firestore holds a non-default bubble style; heal wiped/stale SQLite in background
          if (srvStyle === DEFAULT_BUBBLE_ID && authHeaders.Authorization) {
            void fetch('/api/me/bubble-style', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({ id: fsState.id }),
            }).catch(() => {});
          }
          return setCachedBubbleStyle(userId, fsState.id);
        }
        return setCachedBubbleStyle(userId, DEFAULT_BUBBLE_ID);
      }

      // Firestore doc missing bubbleStyle field (legacy doc) or offline
      if (srvStyle && srvStyle !== DEFAULT_BUBBLE_ID) {
        if (fsState.found && !fsState.hasField) {
          void writeFirestoreBubbleStyle(userId, srvStyle).catch(() => {});
        }
        return setCachedBubbleStyle(userId, srvStyle);
      }

      if (fsState.found && !fsState.hasField && nonDefaultFallback) {
        return setCachedBubbleStyle(userId, nonDefaultFallback);
      }

      return getCachedBubbleStyle(userId, nonDefaultFallback);
    }

    if (!authHeaders.Authorization) {
      return getCachedBubbleStyle(userId, nonDefaultFallback);
    }
    const res = await fetch('/api/me/bubble-style', {
      method: 'GET',
      headers: authHeaders,
    });
    if (!res.ok) {
      return getCachedBubbleStyle(userId, nonDefaultFallback);
    }
    const data = await res.json().catch(() => null);
    const id = data?.id && isValidBubbleId(data.id) ? data.id : DEFAULT_BUBBLE_ID;
    return setCachedBubbleStyle(userId, id);
  } catch {
    return getCachedBubbleStyle(userId, nonDefaultFallback);
  }
}

export async function saveMyBubbleStyle(
  id: string,
  userId?: string | null
): Promise<string> {
  if (!isValidBubbleId(id)) {
    throw new Error('Invalid bubble style selected.');
  }

  const isFb = Boolean(userId && isFirebaseSessionActive(userId));
  setCachedBubbleStyle(userId, id);

  if (isFb && userId) {
    // Firestore is authoritative for Firebase users; await write with REST fallback
    await writeFirestoreBubbleStyle(userId, id);

    // Best-effort sync to SQLite + refresh lcs1 session token if present
    try {
      const authHeaders = await getAuthHeaders();
      if (authHeaders.Authorization) {
        const res = await fetch('/api/me/bubble-style', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({ id }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.sessionToken) {
            updateStoredSessionToken(data.sessionToken);
          }
        }
      }
    } catch {}

    return id;
  }

  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) {
    throw new Error('Authentication required.');
  }

  const res = await fetch('/api/me/bubble-style', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({ id }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || 'Failed to save bubble style.');
  }

  const data = await res.json().catch(() => null);
  const savedId = data?.id && isValidBubbleId(data.id) ? data.id : id;
  if (data?.sessionToken) {
    updateStoredSessionToken(data.sessionToken);
  }
  setCachedBubbleStyle(userId, savedId);
  return savedId;
}

export function isPlainTextMessageForBubble(params: {
  content?: string | null;
  media_type?: string | null;
  type?: string | null;
  isSystemMessage?: boolean;
  isSafeCheckIn?: boolean;
  isDeletedTombstone?: boolean;
}): boolean {
  const {
    content,
    media_type,
    type,
    isSystemMessage = false,
    isSafeCheckIn = false,
    isDeletedTombstone = false,
  } = params;

  if (isDeletedTombstone || isSystemMessage || isSafeCheckIn) return false;
  if (
    media_type === 'system' ||
    media_type === 'image' ||
    media_type === 'video' ||
    media_type === 'voice' ||
    media_type === 'file' ||
    media_type === 'doc' ||
    media_type === 'sticker' ||
    media_type === 'safe_checkin'
  ) {
    return false;
  }
  if (type && type !== 'text') {
    return false;
  }

  const raw = typeof content === 'string' ? content.trim() : '';
  if (!raw) return false;

  const stripped = raw.replace(/^\[REPLY:[^\]]+\]\s*/i, '').trim();
  if (!stripped) return false;

  if (
    /^\[(IMAGE|VIDEO|VOICE|STICKER|CALL_LOG|FILE|DOC):/i.test(stripped)
  ) {
    return false;
  }

  return true;
}
