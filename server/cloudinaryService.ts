import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';
import path from 'path';
import {
  deleteAssetFromB2,
  isB2AssetRef,
  isB2Configured,
  uploadBufferToB2,
} from './b2Service';

export const CLOUDINARY_SIZE_LIMITS = {
  profile: 1 * 1024 * 1024, // 1 MB
  'chat-photo': 2 * 1024 * 1024, // 2 MB
  'chat-video': 50 * 1024 * 1024, // 50 MB
  'chat-voice-note': 10 * 1024 * 1024, // 10 MB
  'appeal-doc': 5 * 1024 * 1024, // 5 MB
  'family-album': 5 * 1024 * 1024, // 5 MB
} as const;

export type CloudinaryMediaCategory = keyof typeof CLOUDINARY_SIZE_LIMITS;

export const CLOUDINARY_SIZE_ERROR_MESSAGES = {
  profile: 'Profile picture size must be 1 MB or less.',
  'chat-photo': 'Photo size must be 2 MB or less.',
  'chat-video': 'Video size must be 50 MB or less.',
  'chat-voice-note': 'Voice note size must be 10 MB or less.',
  'appeal-doc': 'Verification document size must be 5 MB or less.',
  'family-album': 'Family album photo size must be 5 MB or less.',
} as const;

export function validateCloudinaryFileSize(
  sizeInBytes: number,
  category: CloudinaryMediaCategory
): { valid: boolean; error?: string } {
  const maxLimit = CLOUDINARY_SIZE_LIMITS[category];
  if (sizeInBytes > maxLimit) {
    return {
      valid: false,
      error: CLOUDINARY_SIZE_ERROR_MESSAGES[category] || `File size exceeds limit for ${category}`,
    };
  }
  return { valid: true };
}

export function isCloudinaryConfigured(): boolean {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  return Boolean(cloudName && apiKey && apiSecret);
}

export function initCloudinary() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (cloudName && apiKey && apiSecret) {
    cloudinary.config({
      cloud_name: cloudName.trim(),
      api_key: apiKey.trim(),
      api_secret: apiSecret.trim(),
      secure: true,
    });
    return true;
  }
  return false;
}

function sanitizeFolderSegment(raw: string | undefined, fallback: string): string {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  return cleaned || fallback;
}

export function buildCloudinaryFolder(
  category: CloudinaryMediaCategory,
  userId: string,
  conversationId?: string
): string {
  const uid = sanitizeFolderSegment(userId, 'user');
  const cid = sanitizeFolderSegment(conversationId, 'general');

  switch (category) {
    case 'profile':
      return `LiveConnect/profile/${uid}`;
    case 'chat-photo':
      return `LiveConnect/chat/photos/${cid}`;
    case 'chat-video':
      return `LiveConnect/chat/videos/${cid}`;
    case 'chat-voice-note':
      return `LiveConnect/chat/voice-notes/${cid}`;
    case 'appeal-doc':
      return `LiveConnect/appeals/${uid}`;
    case 'family-album':
      return `LiveConnect/family/albums/${cid}`;
    default:
      return `LiveConnect/chat/general/${cid}`;
  }
}

export interface CloudinaryUploadResult {
  success: boolean;
  cloudinary_public_id: string;
  b2_file_id?: string;
  provider?: 'cloudinary' | 'b2' | 'local';
  url: string;
  secure_url: string;
  resource_type: string;
  format?: string;
  bytes: number;
}

function resolveExtensionFromMime(mimeType: string, category: CloudinaryMediaCategory): string {
  const t = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (t.includes('webp')) return 'webp';
  if (t.includes('png')) return 'png';
  if (t.includes('gif')) return 'gif';
  if (t.includes('pdf')) return 'pdf';
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
  if (t.includes('mp3') || t.includes('mpeg')) return 'mp3';
  if (t.includes('webm')) return 'webm';
  if (t.includes('ogg') || t.includes('opus')) return 'ogg';
  if (t.includes('wav')) return 'wav';
  if (t.includes('m4a') || t.includes('mp4')) return 'mp4';
  return category === 'chat-voice-note' ? 'mp3' : category === 'chat-video' ? 'mp4' : 'jpg';
}

export async function uploadBufferToCloudinary(options: {
  buffer: Buffer;
  category: CloudinaryMediaCategory;
  userId: string;
  conversationId?: string;
  messageId?: string;
  mimeType: string;
  fileName?: string;
}): Promise<CloudinaryUploadResult> {
  const { buffer, category, userId, conversationId, mimeType } = options;

  // 1. Enforce Server-Side Size Validation
  const validation = validateCloudinaryFileSize(buffer.length, category);
  if (!validation.valid) {
    throw new Error(validation.error || 'File size exceeds allowed limit.');
  }

  const folder = buildCloudinaryFolder(category, userId, conversationId);
  const resourceType = category === 'chat-video' ? 'video' : (category === 'chat-voice-note' || (category === 'appeal-doc' && mimeType.includes('pdf'))) ? 'raw' : 'image';
  const ext = resolveExtensionFromMime(mimeType, category);
  const fileId = `${category}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${ext}`;

  // 2. Primary: Cloudinary
  if (isCloudinaryConfigured()) {
    initCloudinary();
    try {
      const uploadPreset = (process.env.CLOUDINARY_UPLOAD_PRESET || process.env.CLOUDINARY_UPLOD_PRESETS || '').trim();
      const uploadOptions: Record<string, any> = {
        folder,
        resource_type: resourceType === 'raw' ? 'auto' : resourceType,
        overwrite: true,
        invalidate: true,
      };
      if (uploadPreset) {
        uploadOptions.upload_preset = uploadPreset;
      }

      const uploadPromise = new Promise<any>((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          uploadOptions,
          (error, result) => {
            if (error) reject(error);
            else resolve(result);
          }
        );
        uploadStream.end(buffer);
      });

      const res = await uploadPromise;
      console.log(`[Cloudinary Upload Success] Public ID: ${res.public_id} (${buffer.length} bytes)`);

      return {
        success: true,
        cloudinary_public_id: res.public_id,
        provider: 'cloudinary',
        url: res.secure_url || res.url,
        secure_url: res.secure_url || res.url,
        resource_type: res.resource_type || resourceType,
        format: res.format || ext,
        bytes: res.bytes || buffer.length,
      };
    } catch (cErr: any) {
      console.error('[Cloudinary Upload Error - trying Backblaze B2 overflow]:', cErr?.message || cErr);
    }
  }

  // 3. Overflow: Backblaze B2 Private Bucket
  if (isB2Configured()) {
    try {
      const b2Key = `${folder}/${fileId}`;
      const b2Res = await uploadBufferToB2({
        buffer,
        objectKey: b2Key,
        mimeType: mimeType || 'application/octet-stream',
      });
      return {
        success: true,
        cloudinary_public_id: `b2:${b2Res.fileName}`,
        b2_file_id: b2Res.fileName,
        provider: 'b2',
        url: b2Res.url,
        secure_url: b2Res.url,
        resource_type: resourceType,
        format: ext,
        bytes: b2Res.bytes,
      };
    } catch (b2Err: any) {
      console.error('[Backblaze B2 Overflow Error]:', b2Err?.message || b2Err);
    }
  }

  // 4. Local Disk Fallback (development only — production must use Cloudinary or Backblaze B2)
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Media upload failed: cloud storage (Cloudinary and Backblaze B2) is unavailable. Local disk fallback is disabled in production.'
    );
  }

  try {
    const uploadsDir = path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    fs.writeFileSync(path.join(uploadsDir, fileId), buffer);
  } catch (diskErr) {
    console.warn('Local disk fallback write notice:', diskErr);
  }

  const defaultUrl = `/api/media/file/${fileId}`;
  const publicId = `${folder}/${fileId.split('.')[0]}`;
  return {
    success: true,
    cloudinary_public_id: publicId,
    provider: 'local',
    url: defaultUrl,
    secure_url: defaultUrl,
    resource_type: resourceType,
    format: ext,
    bytes: buffer.length,
  };
}

export async function deleteAssetFromCloudinary(
  publicId: string,
  resourceType: 'image' | 'video' | 'raw' = 'image'
): Promise<boolean> {
  if (!publicId) return false;

  // Automatically route Backblaze B2 asset refs to B2 deletion
  if (isB2AssetRef(publicId)) {
    return deleteAssetFromB2(publicId);
  }

  if (isCloudinaryConfigured()) {
    initCloudinary();
    try {
      const res = await cloudinary.uploader.destroy(publicId, {
        resource_type: resourceType,
        invalidate: true,
      });
      console.log(`[Cloudinary Delete Result] '${publicId}':`, res?.result);
      return res?.result === 'ok' || res?.result === 'not_found';
    } catch (err: any) {
      console.error(`[Cloudinary Delete Error] '${publicId}':`, err?.message || err);
      return false;
    }
  }

  return true;
}

export interface CloudinaryStorageUsage {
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
}

export async function getCloudinaryStorageUsage(): Promise<CloudinaryStorageUsage> {
  const checkedAt = new Date().toISOString();
  if (!isCloudinaryConfigured()) {
    return {
      configured: false,
      status: 'not_configured',
      plan: null,
      lastUpdated: null,
      storageBytes: 0,
      storageLimitBytes: null,
      storageCreditsUsage: 0,
      bandwidthBytes: 0,
      bandwidthLimitBytes: null,
      bandwidthCreditsUsage: 0,
      transformationsUsage: 0,
      transformationsCreditsUsage: 0,
      creditsUsage: 0,
      creditsLimit: null,
      creditsUsedPercent: null,
      objectsCount: 0,
      resourcesCount: 0,
      derivedResourcesCount: 0,
      requestsCount: 0,
      error: null,
      checkedAt,
    };
  }

  initCloudinary();
  try {
    const usage: any = await cloudinary.api.usage();
    const toNum = (v: unknown): number => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const toOptNum = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };

    const creditsUsage = toNum(usage?.credits?.usage);
    const creditsLimit = toOptNum(usage?.credits?.limit);
    const rawCreditsPct = toOptNum(usage?.credits?.used_percent);
    const creditsUsedPercent =
      rawCreditsPct !== null
        ? Math.round(rawCreditsPct * 10) / 10
        : creditsLimit && creditsLimit > 0
        ? Math.round((creditsUsage / creditsLimit) * 1000) / 10
        : null;

    return {
      configured: true,
      status: 'connected',
      plan: typeof usage?.plan === 'string' ? usage.plan : null,
      lastUpdated: typeof usage?.last_updated === 'string' ? usage.last_updated : null,
      storageBytes: toNum(usage?.storage?.usage),
      storageLimitBytes: toOptNum(usage?.storage?.limit),
      storageCreditsUsage: toNum(usage?.storage?.credits_usage),
      bandwidthBytes: toNum(usage?.bandwidth?.usage),
      bandwidthLimitBytes: toOptNum(usage?.bandwidth?.limit),
      bandwidthCreditsUsage: toNum(usage?.bandwidth?.credits_usage),
      transformationsUsage: toNum(usage?.transformations?.usage),
      transformationsCreditsUsage: toNum(usage?.transformations?.credits_usage),
      creditsUsage,
      creditsLimit,
      creditsUsedPercent,
      objectsCount: toNum(usage?.objects?.usage),
      resourcesCount: toNum(usage?.resources),
      derivedResourcesCount: toNum(usage?.derived_resources),
      requestsCount: toNum(usage?.requests),
      error: null,
      checkedAt,
    };
  } catch (err: any) {
    const rawMsg = err?.error?.message || err?.message || 'Unable to reach Cloudinary usage API.';
    return {
      configured: true,
      status: 'error',
      plan: null,
      lastUpdated: null,
      storageBytes: 0,
      storageLimitBytes: null,
      storageCreditsUsage: 0,
      bandwidthBytes: 0,
      bandwidthLimitBytes: null,
      bandwidthCreditsUsage: 0,
      transformationsUsage: 0,
      transformationsCreditsUsage: 0,
      creditsUsage: 0,
      creditsLimit: null,
      creditsUsedPercent: null,
      objectsCount: 0,
      resourcesCount: 0,
      derivedResourcesCount: 0,
      requestsCount: 0,
      error: String(rawMsg).slice(0, 180),
      checkedAt,
    };
  }
}

