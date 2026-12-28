import crypto from 'crypto';
import { Readable } from 'stream';

const B2_AUTH_ENDPOINT = 'https://api.backblazeb2.com/b2api/v2/b2_authorize_account';
const B2_AUTH_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (tokens normally valid 24h)
const B2_UPLOAD_URL_TTL_MS = 20 * 60 * 1000; // 20 minutes
const B2_KEY_SAFE_REGEX = /^[A-Za-z0-9._\-\/]+$/;

interface B2Config {
  keyId: string;
  applicationKey: string;
  bucketName: string;
  bucketId: string;
}

interface B2AuthState {
  accountId: string;
  authorizationToken: string;
  apiUrl: string;
  downloadUrl: string;
  allowedBucketId: string | null;
  allowedBucketName: string | null;
  allowedCapabilities: string[];
  expiresAt: number;
}

interface B2UploadTarget {
  uploadUrl: string;
  authorizationToken: string;
  expiresAt: number;
}

let cachedAuth: B2AuthState | null = null;
let cachedUploadTarget: B2UploadTarget | null = null;

function cleanEnvVal(raw?: string): string {
  let v = String(raw || '').trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

async function readB2ErrorReason(resp: Response): Promise<string> {
  try {
    const text = await resp.text();
    if (!text) return '';
    try {
      const json = JSON.parse(text) as { code?: string; message?: string };
      const parts = [json?.code, json?.message]
        .map((x) => String(x || '').trim())
        .filter(Boolean);
      return parts.join(': ').slice(0, 140);
    } catch {
      return text.replace(/\s+/g, ' ').trim().slice(0, 140);
    }
  } catch {
    return '';
  }
}

function resolveEffectiveBucketId(cfg: B2Config, auth: B2AuthState): string {
  const configured = cfg.bucketId;
  if (auth.allowedBucketId) {
    // If key is scoped to a single bucket and env var is mismatched or invalid format, use B2's authorized bucketId
    if (!configured || configured !== auth.allowedBucketId) {
      return auth.allowedBucketId;
    }
  }
  return configured;
}

function resolveEffectiveBucketName(cfg: B2Config, auth: B2AuthState): string {
  if (auth.allowedBucketName && (!cfg.bucketName || cfg.bucketName !== auth.allowedBucketName)) {
    return auth.allowedBucketName;
  }
  return cfg.bucketName;
}

function getB2Config(): B2Config | null {
  const keyId = cleanEnvVal(process.env.B2_KEY_ID);
  const applicationKey = cleanEnvVal(process.env.B2_APPLICATION_KEY);
  const bucketName = cleanEnvVal(process.env.B2_BUCKET_NAME);
  const bucketId = cleanEnvVal(process.env.B2_BUCKET_ID);

  if (!keyId || !applicationKey || (!bucketName && !bucketId)) {
    return null;
  }
  return { keyId, applicationKey, bucketName, bucketId };
}

export function isB2Configured(): boolean {
  return Boolean(getB2Config());
}

export function isB2AssetRef(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.startsWith('b2:') || trimmed.includes('/api/b2/file/');
}

export function sanitizeB2ObjectKey(rawKey?: string | null): string | null {
  if (!rawKey || typeof rawKey !== 'string') return null;
  let cleaned = rawKey.trim().split('?')[0];
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    return null;
  }
  cleaned = cleaned.replace(/^\/+/, '');
  if (!cleaned || cleaned.length > 512) return null;
  if (cleaned.includes('\0') || cleaned.includes('\\') || cleaned.includes('//')) return null;
  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  if (!B2_KEY_SAFE_REGEX.test(cleaned)) return null;
  return cleaned;
}

export function extractB2KeyFromRef(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('b2:')) {
    return sanitizeB2ObjectKey(trimmed.slice(3));
  }
  const marker = '/api/b2/file/';
  const idx = trimmed.indexOf(marker);
  if (idx !== -1) {
    const rest = trimmed.slice(idx + marker.length).split(/[?:\]\s"']/)[0];
    return sanitizeB2ObjectKey(rest);
  }
  return sanitizeB2ObjectKey(trimmed);
}

function encodeB2PathSegments(objectKey: string): string {
  return objectKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function isAllowedB2Host(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'backblazeb2.com' || host.endsWith('.backblazeb2.com');
  } catch {
    return false;
  }
}

async function authorizeB2(forceRefresh = false): Promise<B2AuthState> {
  const cfg = getB2Config();
  if (!cfg) {
    throw new Error('Backblaze B2 environment variables are not configured.');
  }

  if (!forceRefresh && cachedAuth && Date.now() < cachedAuth.expiresAt) {
    return cachedAuth;
  }

  const basicToken = Buffer.from(`${cfg.keyId}:${cfg.applicationKey}`).toString('base64');
  const resp = await fetch(B2_AUTH_ENDPOINT, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basicToken}`,
    },
  });

  if (!resp.ok) {
    const reason = await readB2ErrorReason(resp);
    throw new Error(`Backblaze B2 auth failed (${resp.status})${reason ? `: ${reason}` : '.'}`);
  }

  const data = (await resp.json()) as {
    accountId?: string;
    authorizationToken?: string;
    apiUrl?: string;
    downloadUrl?: string;
    allowed?: {
      bucketId?: string | null;
      bucketName?: string | null;
      capabilities?: string[];
    };
  };

  if (!data?.authorizationToken || !data?.apiUrl || !data?.downloadUrl) {
    throw new Error('Backblaze B2 auth response missing required fields.');
  }
  if (!isAllowedB2Host(data.apiUrl) || !isAllowedB2Host(data.downloadUrl)) {
    throw new Error('Backblaze B2 returned an unexpected endpoint host.');
  }

  cachedAuth = {
    accountId: data.accountId ? String(data.accountId).trim() : '',
    authorizationToken: data.authorizationToken,
    apiUrl: data.apiUrl.replace(/\/+$/, ''),
    downloadUrl: data.downloadUrl.replace(/\/+$/, ''),
    allowedBucketId: data.allowed?.bucketId ? String(data.allowed.bucketId).trim() : null,
    allowedBucketName: data.allowed?.bucketName ? String(data.allowed.bucketName).trim() : null,
    allowedCapabilities: Array.isArray(data.allowed?.capabilities)
      ? data.allowed!.capabilities.map((c) => String(c))
      : [],
    expiresAt: Date.now() + B2_AUTH_CACHE_TTL_MS,
  };
  cachedUploadTarget = null;
  return cachedAuth;
}

async function getUploadTarget(forceRefresh = false): Promise<B2UploadTarget> {
  const cfg = getB2Config();
  if (!cfg) {
    throw new Error('Backblaze B2 environment variables are not configured.');
  }

  if (!forceRefresh && cachedUploadTarget && Date.now() < cachedUploadTarget.expiresAt) {
    return cachedUploadTarget;
  }

  let auth = await authorizeB2(forceRefresh);
  const bucketId = resolveEffectiveBucketId(cfg, auth);
  if (!bucketId) {
    throw new Error('Backblaze B2 bucket ID is missing.');
  }
  let resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
    method: 'POST',
    headers: {
      Authorization: auth.authorizationToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ bucketId }),
  });

  if (resp.status === 401) {
    auth = await authorizeB2(true);
    resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
      method: 'POST',
      headers: {
        Authorization: auth.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bucketId: resolveEffectiveBucketId(cfg, auth) }),
    });
  }

  if (!resp.ok) {
    const reason = await readB2ErrorReason(resp);
    throw new Error(`Backblaze B2 get_upload_url failed (${resp.status})${reason ? `: ${reason}` : '.'}`);
  }

  const data = (await resp.json()) as {
    uploadUrl?: string;
    authorizationToken?: string;
  };
  if (!data?.uploadUrl || !data?.authorizationToken || !isAllowedB2Host(data.uploadUrl)) {
    throw new Error('Backblaze B2 returned an invalid upload URL.');
  }

  cachedUploadTarget = {
    uploadUrl: data.uploadUrl,
    authorizationToken: data.authorizationToken,
    expiresAt: Date.now() + B2_UPLOAD_URL_TTL_MS,
  };
  return cachedUploadTarget;
}

export interface B2UploadResult {
  success: boolean;
  fileId: string;
  fileName: string;
  url: string;
  bytes: number;
  contentType: string;
}

export async function uploadBufferToB2(options: {
  buffer: Buffer;
  objectKey: string;
  mimeType?: string;
}): Promise<B2UploadResult> {
  const safeKey = sanitizeB2ObjectKey(options.objectKey);
  if (!safeKey) {
    throw new Error('Invalid Backblaze B2 object key.');
  }

  const contentType = (options.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const sha1Hex = crypto.createHash('sha1').update(options.buffer).digest('hex');
  const encodedFileName = encodeB2PathSegments(safeKey);

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const target = await getUploadTarget(attempt > 0);
      const resp = await fetch(target.uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: target.authorizationToken,
          'X-Bz-File-Name': encodedFileName,
          'Content-Type': contentType || 'b2/x-auto',
          'Content-Length': String(options.buffer.length),
          'X-Bz-Content-Sha1': sha1Hex,
        },
        body: new Uint8Array(options.buffer),
      });

      if (resp.ok) {
        const data = (await resp.json()) as {
          fileId?: string;
          fileName?: string;
          contentLength?: number;
        };
        const storedName = sanitizeB2ObjectKey(data?.fileName || safeKey) || safeKey;
        const url = `/api/b2/file/${encodeB2PathSegments(storedName)}`;
        console.log(`[Backblaze B2 Upload Success] Key: ${storedName} (${options.buffer.length} bytes)`);
        return {
          success: true,
          fileId: data?.fileId || storedName,
          fileName: storedName,
          url,
          bytes: Number(data?.contentLength || options.buffer.length),
          contentType,
        };
      }

      if (resp.status === 401 || resp.status === 500 || resp.status === 503) {
        cachedUploadTarget = null;
        lastError = new Error(`Backblaze B2 upload failed (${resp.status}).`);
        continue;
      }

      const errText = await resp.text().catch(() => '');
      throw new Error(`Backblaze B2 upload rejected (${resp.status}): ${errText.slice(0, 180)}`);
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
      cachedUploadTarget = null;
      if (attempt === 1) break;
    }
  }

  throw lastError || new Error('Backblaze B2 upload failed.');
}

export async function streamB2FileToResponse(
  rawKey: string,
  reqRange: string | undefined,
  res: any
): Promise<'streamed' | 'not_found' | 'not_configured' | 'error'> {
  const cfg = getB2Config();
  if (!cfg) return 'not_configured';

  const safeKey = sanitizeB2ObjectKey(rawKey);
  if (!safeKey) return 'not_found';

  const encodedKey = encodeB2PathSegments(safeKey);

  try {
    let auth = await authorizeB2(false);
    let encodedBucket = encodeURIComponent(resolveEffectiveBucketName(cfg, auth));
    const buildHeaders = (token: string): Record<string, string> => {
      const h: Record<string, string> = { Authorization: token };
      if (reqRange && /^bytes=\d*-\d*$/i.test(reqRange.trim())) {
        h.Range = reqRange.trim();
      }
      return h;
    };

    let resp = await fetch(`${auth.downloadUrl}/file/${encodedBucket}/${encodedKey}`, {
      method: 'GET',
      headers: buildHeaders(auth.authorizationToken),
    });

    if (resp.status === 401) {
      auth = await authorizeB2(true);
      encodedBucket = encodeURIComponent(resolveEffectiveBucketName(cfg, auth));
      resp = await fetch(`${auth.downloadUrl}/file/${encodedBucket}/${encodedKey}`, {
        method: 'GET',
        headers: buildHeaders(auth.authorizationToken),
      });
    }

    if (resp.status === 404) {
      return 'not_found';
    }

    if (resp.status === 416) {
      const contentRange = resp.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.status(416).send('Requested Range Not Satisfiable');
      return 'streamed';
    }

    if (!resp.ok || !resp.body) {
      return 'error';
    }

    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    const contentType = resp.headers.get('content-type');
    if (contentType) headers['Content-Type'] = contentType;
    const contentLength = resp.headers.get('content-length');
    if (contentLength) headers['Content-Length'] = contentLength;
    const contentRange = resp.headers.get('content-range');
    if (contentRange) headers['Content-Range'] = contentRange;

    res.writeHead(resp.status === 206 ? 206 : 200, headers);
    const nodeStream = Readable.fromWeb(resp.body as any);
    nodeStream.on('error', () => {
      try {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      } catch {}
    });
    nodeStream.pipe(res);
    return 'streamed';
  } catch (err: any) {
    console.warn('[Backblaze B2 Stream Error]:', err?.message || err);
    return 'error';
  }
}

export async function deleteAssetFromB2(rawRef: string): Promise<boolean> {
  const cfg = getB2Config();
  if (!cfg) return false;

  const safeKey = extractB2KeyFromRef(rawRef);
  if (!safeKey) return false;

  try {
    let auth = await authorizeB2(false);
    const bucketId = resolveEffectiveBucketId(cfg, auth);
    if (!bucketId) return false;
    let listResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_versions`, {
      method: 'POST',
      headers: {
        Authorization: auth.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bucketId,
        startFileName: safeKey,
        prefix: safeKey,
        maxFileCount: 10,
      }),
    });

    if (listResp.status === 401) {
      auth = await authorizeB2(true);
      listResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_versions`, {
        method: 'POST',
        headers: {
          Authorization: auth.authorizationToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          bucketId: resolveEffectiveBucketId(cfg, auth),
          startFileName: safeKey,
          prefix: safeKey,
          maxFileCount: 10,
        }),
      });
    }

    if (!listResp.ok) {
      console.warn(`[Backblaze B2 List Versions Failed] (${listResp.status}) for ${safeKey}`);
      return false;
    }

    const listData = (await listResp.json()) as {
      files?: Array<{ fileId?: string; fileName?: string }>;
    };
    const exactMatches = (listData?.files || []).filter(
      (f) => f?.fileId && f?.fileName === safeKey
    );

    if (exactMatches.length === 0) {
      return true;
    }

    let allOk = true;
    for (const fileVer of exactMatches) {
      const delResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
        method: 'POST',
        headers: {
          Authorization: auth.authorizationToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileId: fileVer.fileId,
          fileName: fileVer.fileName,
        }),
      });
      if (!delResp.ok) {
        allOk = false;
      }
    }

    console.log(`[Backblaze B2 Delete Result] '${safeKey}': ${exactMatches.length} version(s), ok=${allOk}`);
    return allOk;
  } catch (err: any) {
    console.warn(`[Backblaze B2 Delete Error] '${safeKey}':`, err?.message || err);
    return false;
  }
}

export const B2_FREE_TIER_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB Free

export interface B2CategoryBreakdown {
  count: number;
  bytes: number;
}

export interface B2StorageUsage {
  configured: boolean;
  status: 'connected' | 'not_configured' | 'error';
  bucketName: string | null;
  totalBytes: number;
  freeLimitBytes: number;
  usedPercent: number;
  fileCount: number;
  truncated: boolean;
  categories: {
    profile: B2CategoryBreakdown;
    photos: B2CategoryBreakdown;
    videos: B2CategoryBreakdown;
    voiceNotes: B2CategoryBreakdown;
    other: B2CategoryBreakdown;
  };
  error: string | null;
  checkedAt: string;
}

function emptyB2Categories(): B2StorageUsage['categories'] {
  return {
    profile: { count: 0, bytes: 0 },
    photos: { count: 0, bytes: 0 },
    videos: { count: 0, bytes: 0 },
    voiceNotes: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };
}

export async function getB2StorageUsage(): Promise<B2StorageUsage> {
  const checkedAt = new Date().toISOString();
  const cfg = getB2Config();
  if (!cfg) {
    return {
      configured: false,
      status: 'not_configured',
      bucketName: null,
      totalBytes: 0,
      freeLimitBytes: B2_FREE_TIER_BYTES,
      usedPercent: 0,
      fileCount: 0,
      truncated: false,
      categories: emptyB2Categories(),
      error: null,
      checkedAt,
    };
  }

  try {
    let auth = await authorizeB2(false);
    let effectiveBucketId = resolveEffectiveBucketId(cfg, auth);
    let effectiveBucketName = resolveEffectiveBucketName(cfg, auth);

    // If bucketId wasn't provided and key isn't scoped to one bucket, look it up by bucketName
    if (!effectiveBucketId && effectiveBucketName && auth.accountId) {
      const bucketsResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_buckets`, {
        method: 'POST',
        headers: {
          Authorization: auth.authorizationToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accountId: auth.accountId, bucketName: effectiveBucketName }),
      });
      if (bucketsResp.ok) {
        const bData = (await bucketsResp.json()) as { buckets?: Array<{ bucketId?: string; bucketName?: string }> };
        const matched = (bData?.buckets || []).find((b) => b?.bucketName === effectiveBucketName && b?.bucketId);
        if (matched?.bucketId) effectiveBucketId = String(matched.bucketId).trim();
      }
    }

    if (!effectiveBucketId) {
      throw new Error('Backblaze B2 bucket ID is missing or invalid.');
    }

    let nextFileName: string | null = null;
    let totalBytes = 0;
    let fileCount = 0;
    let truncated = false;
    const categories = emptyB2Categories();
    const maxPages = 20; // Up to 20,000 files per scan

    for (let page = 0; page < maxPages; page++) {
      const payload: Record<string, any> = {
        bucketId: effectiveBucketId,
        maxFileCount: 1000,
      };
      if (nextFileName) {
        payload.startFileName = nextFileName;
      }

      let resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
        method: 'POST',
        headers: {
          Authorization: auth.authorizationToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (resp.status === 401) {
        auth = await authorizeB2(true);
        effectiveBucketId = resolveEffectiveBucketId(cfg, auth) || effectiveBucketId;
        effectiveBucketName = resolveEffectiveBucketName(cfg, auth);
        payload.bucketId = effectiveBucketId;
        resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
          method: 'POST',
          headers: {
            Authorization: auth.authorizationToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
      }

      if (!resp.ok) {
        const reason = await readB2ErrorReason(resp);
        throw new Error(`Backblaze B2 usage check failed (${resp.status})${reason ? `: ${reason}` : '.'}`);
      }

      const data = (await resp.json()) as {
        files?: Array<{ fileName?: string; contentLength?: number; action?: string }>;
        nextFileName?: string | null;
      };

      const files = Array.isArray(data?.files) ? data.files : [];
      for (const f of files) {
        if (f?.action && f.action !== 'upload') continue;
        const name = String(f?.fileName || '');
        const size = Number(f?.contentLength || 0);
        const safeSize = Number.isFinite(size) && size > 0 ? size : 0;
        totalBytes += safeSize;
        fileCount += 1;

        if (name.startsWith('LiveConnect/profile/')) {
          categories.profile.count += 1;
          categories.profile.bytes += safeSize;
        } else if (name.startsWith('LiveConnect/chat/photos/')) {
          categories.photos.count += 1;
          categories.photos.bytes += safeSize;
        } else if (name.startsWith('LiveConnect/chat/videos/')) {
          categories.videos.count += 1;
          categories.videos.bytes += safeSize;
        } else if (name.startsWith('LiveConnect/chat/voice-notes/')) {
          categories.voiceNotes.count += 1;
          categories.voiceNotes.bytes += safeSize;
        } else {
          categories.other.count += 1;
          categories.other.bytes += safeSize;
        }
      }

      nextFileName = data?.nextFileName || null;
      if (!nextFileName) {
        break;
      }
      if (page === maxPages - 1) {
        truncated = true;
      }
    }

    const usedPercent = Math.round((totalBytes / B2_FREE_TIER_BYTES) * 1000) / 10;
    return {
      configured: true,
      status: 'connected',
      bucketName: effectiveBucketName || cfg.bucketName,
      totalBytes,
      freeLimitBytes: B2_FREE_TIER_BYTES,
      usedPercent,
      fileCount,
      truncated,
      categories,
      error: null,
      checkedAt,
    };
  } catch (err: any) {
    return {
      configured: true,
      status: 'error',
      bucketName: cfg.bucketName,
      totalBytes: 0,
      freeLimitBytes: B2_FREE_TIER_BYTES,
      usedPercent: 0,
      fileCount: 0,
      truncated: false,
      categories: emptyB2Categories(),
      error: err instanceof Error ? err.message.slice(0, 180) : 'Unable to reach Backblaze B2.',
      checkedAt,
    };
  }
}

