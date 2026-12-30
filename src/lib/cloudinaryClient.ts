/**
 * Client-Side Cloudinary Integration Utility
 * Enforces strict client-side validation and API routing to secure server endpoints.
 */

export const CLOUDINARY_CLIENT_SIZE_LIMITS = {
  profile: 1 * 1024 * 1024, // 1 MB
  'chat-photo': 2 * 1024 * 1024, // 2 MB
  'chat-video': 50 * 1024 * 1024, // 50 MB
  'chat-voice-note': 10 * 1024 * 1024, // 10 MB
  'appeal-doc': 5 * 1024 * 1024, // 5 MB
  'family-album': 5 * 1024 * 1024, // 5 MB
} as const;

export type CloudinaryMediaCategory = keyof typeof CLOUDINARY_CLIENT_SIZE_LIMITS;

export const CLOUDINARY_CLIENT_ERROR_MESSAGES = {
  profile: 'Profile picture size must be 1 MB or less.',
  'chat-photo': 'Photo size must be 2 MB or less.',
  'chat-video': 'Video size must be 50 MB or less.',
  'chat-voice-note': 'Voice note size must be 10 MB or less.',
  'appeal-doc': 'Verification document size must be 5 MB or less.',
  'family-album': 'Family album photo size must be 5 MB or less.',
} as const;

export function validateClientCloudinaryFileSize(
  sizeInBytes: number,
  category: CloudinaryMediaCategory
): void {
  const maxLimit = CLOUDINARY_CLIENT_SIZE_LIMITS[category];
  if (sizeInBytes > maxLimit) {
    throw new Error(CLOUDINARY_CLIENT_ERROR_MESSAGES[category]);
  }
}

import { getAuthHeaders } from '@/src/lib/authHeader';
import { deleteCachedMediaUrl, saveMediaBlobToLocalCache } from './localMediaCache';

export function extractCloudinaryPublicIdFromUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string' || !url.includes('cloudinary.com')) return null;
  const parts = url.split('/upload/');
  if (!parts[1]) return null;
  const fileWithExt = parts[1].replace(/^v\d+\//, '').split(/[?:\]]/)[0];
  if (!fileWithExt) return null;
  const dotIdx = fileWithExt.lastIndexOf('.');
  return dotIdx > 0 ? fileWithExt.substring(0, dotIdx) : fileWithExt;
}

function detectCanvasWebpSupport(canvas: HTMLCanvasElement): boolean {
  try {
    return canvas.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
}

export async function compressProfileImageIfNeeded(
  file: File,
  maxBytes: number = 140 * 1024
): Promise<File> {
  // Preserve animated GIFs and already-tiny files (< 80 KB)
  if (
    file.type === 'image/gif' ||
    file.type === 'image/svg+xml' ||
    file.size <= 80 * 1024 ||
    typeof document === 'undefined'
  ) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      try {
        const maxDim = 512;
        let width = img.naturalWidth || maxDim;
        let height = img.naturalHeight || maxDim;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        const useWebp = detectCanvasWebpSupport(canvas);
        const targetMime = useWebp ? 'image/webp' : 'image/jpeg';
        const targetExt = useWebp ? '.webp' : '.jpg';

        const tryEncode = (quality: number) => {
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                resolve(file);
                return;
              }
              if (blob.size <= maxBytes || quality <= 0.5) {
                if (blob.size >= file.size && file.size <= CLOUDINARY_CLIENT_SIZE_LIMITS.profile) {
                  resolve(file);
                  return;
                }
                const compressedName = file.name.replace(/\.[^.]+$/, '') + targetExt;
                resolve(new File([blob], compressedName, { type: targetMime }));
              } else {
                tryEncode(Math.max(0.5, quality - 0.12));
              }
            },
            targetMime,
            quality
          );
        };
        tryEncode(0.8);
      } catch {
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}

export async function compressAlbumImageIfNeeded(
  file: File,
  maxBytes: number = 1400 * 1024
): Promise<File> {
  if (
    file.type === 'image/gif' ||
    file.type === 'image/svg+xml' ||
    file.size <= 350 * 1024 ||
    typeof document === 'undefined'
  ) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      try {
        const maxDim = 1600;
        let width = img.naturalWidth || maxDim;
        let height = img.naturalHeight || maxDim;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        const useWebp = detectCanvasWebpSupport(canvas);
        const targetMime = useWebp ? 'image/webp' : 'image/jpeg';
        const targetExt = useWebp ? '.webp' : '.jpg';

        const tryEncode = (quality: number) => {
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                resolve(file);
                return;
              }
              if (blob.size <= maxBytes || quality <= 0.55) {
                if (blob.size >= file.size && file.size <= CLOUDINARY_CLIENT_SIZE_LIMITS['family-album']) {
                  resolve(file);
                  return;
                }
                const compressedName = file.name.replace(/\.[^.]+$/, '') + targetExt;
                resolve(new File([blob], compressedName, { type: targetMime }));
              } else {
                tryEncode(Math.max(0.55, quality - 0.12));
              }
            },
            targetMime,
            quality
          );
        };
        tryEncode(0.84);
      } catch {
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}

export interface CloudinaryUploadResponse {
  success: boolean;
  cloudinary_public_id: string;
  b2_file_id?: string;
  provider?: 'cloudinary' | 'b2' | 'local';
  url: string;
  secure_url: string;
  resource_type: string;
  mimeType?: string;
  size?: number;
}

function fileToBase64(fileOrBlob: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = reader.result as string;
      const base64 = res.split(',')[1] || res;
      resolve(base64);
    };
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(fileOrBlob);
  });
}

export async function uploadMediaToCloudinary(options: {
  fileOrBlob: File | Blob;
  category: CloudinaryMediaCategory;
  userId: string;
  conversationId?: string;
  messageId?: string;
  fileName?: string;
  mimeType?: string;
}): Promise<CloudinaryUploadResponse> {
  const { fileOrBlob, category, userId, conversationId, messageId, fileName, mimeType } = options;

  // 1. Client-Side Size Validation
  validateClientCloudinaryFileSize(fileOrBlob.size, category);

  // 2. Prepare Base64 Data
  const base64Data = await fileToBase64(fileOrBlob);
  const finalMime = mimeType || fileOrBlob.type || 'application/octet-stream';
  const finalName = fileName || (fileOrBlob as File).name || 'attachment.bin';

  // 3. Send Request to Secure Backend API
  const authHeaders = await getAuthHeaders().catch(() => ({}));
  const response = await fetch('/api/cloudinary/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({
      base64Data,
      category,
      userId,
      conversationId,
      messageId,
      mimeType: finalMime,
      fileName: finalName,
    }),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.success) {
    const errMsg = data?.error || CLOUDINARY_CLIENT_ERROR_MESSAGES[category] || 'Media upload failed.';
    throw new Error(errMsg);
  }

  // Write-through local cache so the uploader never re-downloads their own asset
  if (data.url) {
    void saveMediaBlobToLocalCache(data.url, fileOrBlob);
  }

  return data as CloudinaryUploadResponse;
}

export async function deleteCloudinaryAsset(
  publicId: string,
  resourceType: 'image' | 'video' | 'raw' = 'image'
): Promise<boolean> {
  if (!publicId) return true;

  try {
    const authHeaders = await getAuthHeaders().catch(() => ({}));
    const response = await fetch('/api/cloudinary/delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        cloudinary_public_id: publicId,
        resource_type: resourceType,
      }),
    });

    const data = await response.json().catch(() => null);
    return Boolean(response.ok && data?.success);
  } catch (err) {
    console.error('Failed to call Cloudinary delete endpoint:', err);
    return false;
  }
}

/**
 * Replace User Profile Picture in Cloudinary
 * Compresses -> uploads new picture -> updates user profile -> deletes old Cloudinary asset & evicts local cache
 */
export async function replaceProfilePictureInCloudinary(options: {
  file: File;
  userId: string;
  oldCloudinaryPublicId?: string | null;
  oldAvatarUrl?: string | null;
  onUpdateProfile: (updates: { avatar_url: string; cloudinary_public_id?: string; b2_file_id?: string; b2_file_name?: string }) => Promise<boolean>;
}): Promise<string> {
  const { file, userId, oldCloudinaryPublicId, oldAvatarUrl, onUpdateProfile } = options;

  // 1. Validate file size (1 MB max)
  validateClientCloudinaryFileSize(file.size, 'profile');

  // 2. Upload new image to Cloudinary
  const uploadRes = await uploadMediaToCloudinary({
    fileOrBlob: file,
    category: 'profile',
    userId,
    fileName: file.name,
    mimeType: file.type || 'image/webp',
  });

  if (!uploadRes.url) {
    throw new Error('Failed to get Cloudinary media URL.');
  }

  // 3. Update User Profile
  const updated = await onUpdateProfile({
    avatar_url: uploadRes.url,
    cloudinary_public_id: uploadRes.cloudinary_public_id,
  });

  if (!updated) {
    // Attempt cleanup of newly uploaded image if DB update failed
    try {
      await deleteCloudinaryAsset(uploadRes.cloudinary_public_id, 'image');
      await deleteCachedMediaUrl(uploadRes.url);
    } catch {}
    throw new Error('Failed to update profile record in database.');
  }

  // 4. Delete OLD Profile Picture from Cloudinary + local cache
  const resolvedOldPublicId = oldCloudinaryPublicId || extractCloudinaryPublicIdFromUrl(oldAvatarUrl);
  if (resolvedOldPublicId && resolvedOldPublicId !== uploadRes.cloudinary_public_id) {
    try {
      await deleteCloudinaryAsset(resolvedOldPublicId, 'image');
    } catch (oldDelErr) {
      console.warn('Notice deleting old profile picture from Cloudinary:', oldDelErr);
    }
  }
  if (oldAvatarUrl && oldAvatarUrl !== uploadRes.url) {
    void deleteCachedMediaUrl(oldAvatarUrl);
  }

  return uploadRes.url;
}

/**
 * Remove User Profile Picture from Cloudinary + local cache
 */
export async function removeProfilePictureFromCloudinary(options: {
  userId: string;
  cloudinaryPublicId?: string | null;
  oldAvatarUrl?: string | null;
  onUpdateProfile: (updates: { avatar_url: null; cloudinary_public_id: null }) => Promise<boolean>;
}): Promise<void> {
  const { cloudinaryPublicId, oldAvatarUrl, onUpdateProfile } = options;

  const resolvedPublicId = cloudinaryPublicId || extractCloudinaryPublicIdFromUrl(oldAvatarUrl);
  if (resolvedPublicId) {
    await deleteCloudinaryAsset(resolvedPublicId, 'image');
  }
  if (oldAvatarUrl) {
    void deleteCachedMediaUrl(oldAvatarUrl);
  }

  const updated = await onUpdateProfile({
    avatar_url: null,
    cloudinary_public_id: null,
  });

  if (!updated) {
    throw new Error('Failed to update profile database.');
  }
}
