import { DEFAULT_BUBBLE_ID, isValidBubbleId } from '@/src/lib/chatBubbles';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { db, isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';

const CACHE_STORAGE_PREFIX = 'liveconnect_bubble_style_';
const memoryCache = new Map<string, string>();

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

export async function fetchMyBubbleStyle(
  userId?: string | null,
  tokenOverride?: string | null
): Promise<string> {
  try {
    const authHeaders: Record<string, string> = tokenOverride
      ? { Authorization: `Bearer ${tokenOverride}` }
      : await getAuthHeaders();
    if (!authHeaders.Authorization) {
      return getCachedBubbleStyle(userId);
    }
    const res = await fetch('/api/me/bubble-style', {
      method: 'GET',
      headers: authHeaders,
    });
    if (!res.ok) {
      return getCachedBubbleStyle(userId);
    }
    const data = await res.json().catch(() => null);
    const id = data?.id && isValidBubbleId(data.id) ? data.id : DEFAULT_BUBBLE_ID;
    return setCachedBubbleStyle(userId, id);
  } catch {
    return getCachedBubbleStyle(userId);
  }
}

export async function saveMyBubbleStyle(
  id: string,
  userId?: string | null
): Promise<string> {
  if (!isValidBubbleId(id)) {
    throw new Error('Invalid bubble style selected.');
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
  setCachedBubbleStyle(userId, savedId);

  // Best-effort sync to Firestore public_profiles so Firestore listeners stay aligned
  if (userId && isFirebaseSessionActive(userId)) {
    void updateDoc(doc(db, 'public_profiles', userId), {
      bubbleStyle: savedId,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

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
