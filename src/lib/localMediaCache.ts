import { useEffect, useState } from 'react';

const DB_NAME = 'liveconnect_media_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'media';

// Keep device cache healthy (~250 MB / 800 entries max, LRU evicted)
const MAX_CACHE_BYTES = 250 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 800;

interface CachedMediaRecord {
  url: string;
  blob: Blob;
  mimeType: string;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
}

const memoryObjectUrls = new Map<string, string>();
const inFlightFetches = new Map<string, Promise<string | null>>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function isCacheableRemoteUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return false;
  // Never cache local static SVG icons
  if (trimmed.endsWith('.svg') || trimmed === '/icon.svg') return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/api/media/file/') ||
    trimmed.startsWith('/api/b2/file/')
  );
}

function normalizeCacheKey(url: string): string {
  return url.trim();
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
            store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

let pruneScheduled = false;

async function pruneOldEntriesIfNeeded(): Promise<void> {
  if (pruneScheduled) return;
  pruneScheduled = true;
  setTimeout(async () => {
    try {
      const db = await openMediaDb();
      if (!db) return;

      const records = await new Promise<Array<{ url: string; size: number; lastAccessedAt: number }>>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const list: Array<{ url: string; size: number; lastAccessedAt: number }> = [];
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              const val = cursor.value as CachedMediaRecord;
              list.push({
                url: val.url,
                size: val.size || val.blob?.size || 0,
                lastAccessedAt: val.lastAccessedAt || val.createdAt || 0,
              });
              cursor.continue();
            } else {
              resolve(list);
            }
          };
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

      let totalBytes = records.reduce((sum, r) => sum + r.size, 0);
      if (records.length <= MAX_CACHE_ENTRIES && totalBytes <= MAX_CACHE_BYTES) {
        return;
      }

      // Evict oldest-accessed entries first (LRU)
      records.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      const toDelete: string[] = [];
      let remainingCount = records.length;

      for (const rec of records) {
        if (remainingCount <= MAX_CACHE_ENTRIES && totalBytes <= MAX_CACHE_BYTES) {
          break;
        }
        toDelete.push(rec.url);
        totalBytes -= rec.size;
        remainingCount -= 1;
      }

      if (toDelete.length > 0) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const key of toDelete) {
          store.delete(key);
          const existingObjUrl = memoryObjectUrls.get(key);
          if (existingObjUrl) {
            URL.revokeObjectURL(existingObjUrl);
            memoryObjectUrls.delete(key);
          }
        }
      }
    } catch {
      // Best-effort cache pruning
    } finally {
      pruneScheduled = false;
    }
  }, 1500);
}

function getOrCreateObjectUrl(key: string, blob: Blob): string {
  const existing = memoryObjectUrls.get(key);
  if (existing) return existing;
  const objUrl = URL.createObjectURL(blob);
  memoryObjectUrls.set(key, objUrl);
  return objUrl;
}

/**
 * Save a Blob directly into IndexedDB + memory objectURL cache under its remote URL.
 * Called immediately after uploading media so the sender never re-downloads from Cloudinary.
 */
export async function saveMediaBlobToLocalCache(
  remoteUrl: string | null | undefined,
  blob: Blob | null | undefined
): Promise<string | null> {
  if (!isCacheableRemoteUrl(remoteUrl) || !blob || blob.size === 0) {
    return null;
  }
  // Skip caching huge files > 35 MB to protect mobile/browser quotas
  if (blob.size > 35 * 1024 * 1024) {
    return null;
  }

  const key = normalizeCacheKey(remoteUrl);
  const objUrl = getOrCreateObjectUrl(key, blob);

  try {
    const db = await openMediaDb();
    if (!db) return objUrl;
    const now = Date.now();
    const record: CachedMediaRecord = {
      url: key,
      blob,
      mimeType: blob.type || 'application/octet-stream',
      size: blob.size,
      createdAt: now,
      lastAccessedAt: now,
    };
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    void pruneOldEntriesIfNeeded();
  } catch {
    // Non-fatal: still return in-memory object URL for current session
  }

  return objUrl;
}

/**
 * Lookup a cached media item from memory or IndexedDB without hitting the network.
 */
export async function getCachedMediaObjectUrl(remoteUrl: string | null | undefined): Promise<string | null> {
  if (!isCacheableRemoteUrl(remoteUrl)) return null;
  const key = normalizeCacheKey(remoteUrl);

  const mem = memoryObjectUrls.get(key);
  if (mem) return mem;

  const db = await openMediaDb();
  if (!db) return null;

  return new Promise<string | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const record = req.result as CachedMediaRecord | undefined;
        if (!record?.blob) {
          resolve(null);
          return;
        }
        const objUrl = getOrCreateObjectUrl(key, record.blob);
        // Touch lastAccessedAt asynchronously for LRU
        try {
          const wtx = db.transaction(STORE_NAME, 'readwrite');
          wtx.objectStore(STORE_NAME).put({
            ...record,
            lastAccessedAt: Date.now(),
          });
        } catch {}
        resolve(objUrl);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Fetch remote media once, persist it in IndexedDB, and return a local blob: URL.
 * Falls back cleanly to null (caller renders remoteUrl directly) if offline or CORS-blocked.
 */
export async function loadAndCacheMediaUrl(remoteUrl: string | null | undefined): Promise<string | null> {
  if (!isCacheableRemoteUrl(remoteUrl)) return null;
  const key = normalizeCacheKey(remoteUrl);

  const cached = await getCachedMediaObjectUrl(key);
  if (cached) return cached;

  const existingPromise = inFlightFetches.get(key);
  if (existingPromise) return existingPromise;

  const fetchPromise = (async () => {
    try {
      const res = await fetch(key, {
        mode: 'cors',
        credentials: 'omit',
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      return await saveMediaBlobToLocalCache(key, blob);
    } catch {
      return null;
    } finally {
      inFlightFetches.delete(key);
    }
  })();

  inFlightFetches.set(key, fetchPromise);
  return fetchPromise;
}

/**
 * Remove a cached media entry (e.g., replaced/removed profile avatar).
 */
export async function deleteCachedMediaUrl(remoteUrl: string | null | undefined): Promise<void> {
  if (!isCacheableRemoteUrl(remoteUrl)) return;
  const key = normalizeCacheKey(remoteUrl);

  const existingObjUrl = memoryObjectUrls.get(key);
  if (existingObjUrl) {
    URL.revokeObjectURL(existingObjUrl);
    memoryObjectUrls.delete(key);
  }

  try {
    const db = await openMediaDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {}
}

/**
 * React hook: returns the local cached blob URL if available in IndexedDB/memory,
 * otherwise fetches it once in the background and caches it for all future views.
 * For non-cacheable URLs (data:/blob:/empty), returns the input unchanged.
 */
export function useCachedMediaUrl(
  remoteUrl: string | null | undefined,
  options: { enabled?: boolean; cacheOnly?: boolean } = {}
): string {
  const { enabled = true, cacheOnly = false } = options;
  const cacheable = enabled && isCacheableRemoteUrl(remoteUrl);
  const key = cacheable ? normalizeCacheKey(remoteUrl!) : '';

  const [resolvedUrl, setResolvedUrl] = useState<string>(() => {
    if (!remoteUrl) return '';
    if (!cacheable) return remoteUrl;
    return memoryObjectUrls.get(key) || remoteUrl;
  });

  useEffect(() => {
    if (!remoteUrl) {
      setResolvedUrl('');
      return;
    }
    if (!cacheable) {
      setResolvedUrl(remoteUrl);
      return;
    }

    const mem = memoryObjectUrls.get(key);
    if (mem) {
      setResolvedUrl(mem);
      return;
    }

    // Show remote immediately while checking IndexedDB / caching in background
    setResolvedUrl(remoteUrl);
    let cancelled = false;

    const task = cacheOnly ? getCachedMediaObjectUrl(key) : loadAndCacheMediaUrl(key);
    void task.then((localUrl) => {
      if (!cancelled && localUrl) {
        setResolvedUrl(localUrl);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [remoteUrl, cacheable, key, cacheOnly]);

  return resolvedUrl;
}
