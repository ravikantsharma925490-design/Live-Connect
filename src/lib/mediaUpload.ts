/**
 * Client-Side Media Upload Utility
 * Uploads photos, videos, and voice recordings to Backblaze B2 storage via server endpoint
 * and returns clean Backblaze B2 URLs to prevent database constraint violations.
 */

import {
  validateClientCloudinaryFileSize,
  CloudinaryMediaCategory,
  CLOUDINARY_CLIENT_ERROR_MESSAGES,
} from './cloudinaryClient';
import { getAuthHeaders } from './authHeader';
import { saveMediaBlobToLocalCache } from './localMediaCache';

export interface UploadMediaResult {
  url: string;
  fileId: string;
  size: number;
  mimeType: string;
  cloudinary_public_id?: string;
  b2_file_id?: string;
  b2_file_name?: string;
}

/**
 * Compress a chat photo to compact WebP (JPEG fallback), max 1280px, ~150-250 KB.
 * Skips animated GIFs and revokes temporary object URLs cleanly.
 */
async function compressImageIfNeeded(dataUrlOrBlob: string | Blob): Promise<string> {
  if (
    (typeof dataUrlOrBlob === 'string' && dataUrlOrBlob.startsWith('data:image/gif')) ||
    (dataUrlOrBlob instanceof Blob && dataUrlOrBlob.type === 'image/gif')
  ) {
    return typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : '';
  }

  return new Promise((resolve) => {
    let tempObjectUrl: string | null = null;
    const cleanup = () => {
      if (tempObjectUrl) {
        URL.revokeObjectURL(tempObjectUrl);
        tempObjectUrl = null;
      }
    };

    try {
      const img = new Image();
      img.onload = () => {
        try {
          const MAX_DIM = 1280;
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;

          if (width > MAX_DIM || height > MAX_DIM) {
            if (width > height) {
              height = Math.max(1, Math.round((height * MAX_DIM) / width));
              width = MAX_DIM;
            } else {
              width = Math.max(1, Math.round((width * MAX_DIM) / height));
              height = MAX_DIM;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            cleanup();
            resolve(typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : '');
            return;
          }

          ctx.drawImage(img, 0, 0, width, height);
          let encoded = '';
          try {
            const webpUrl = canvas.toDataURL('image/webp', 0.76);
            if (webpUrl.startsWith('data:image/webp')) {
              encoded = webpUrl;
            }
          } catch {}
          if (!encoded) {
            encoded = canvas.toDataURL('image/jpeg', 0.78);
          }

          // Keep original data URL if it was already smaller
          if (typeof dataUrlOrBlob === 'string' && dataUrlOrBlob.startsWith('data:image/') && dataUrlOrBlob.length < encoded.length) {
            cleanup();
            resolve(dataUrlOrBlob);
            return;
          }

          cleanup();
          resolve(encoded);
        } catch {
          cleanup();
          resolve(typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : '');
        }
      };

      img.onerror = () => {
        cleanup();
        resolve(typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : '');
      };

      if (typeof dataUrlOrBlob === 'string') {
        img.src = dataUrlOrBlob;
      } else {
        tempObjectUrl = URL.createObjectURL(dataUrlOrBlob);
        img.src = tempObjectUrl;
      }
    } catch {
      cleanup();
      resolve(typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : '');
    }
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  } catch {
    return null;
  }
}

/**
 * Upload an image, video, or audio file/blob/dataUrl to Backblaze B2 storage
 */
export async function uploadMediaToServer(
  data: Blob | string,
  options: {
    mimeType?: string;
    fileName?: string;
    mediaType?: 'image' | 'audio' | 'video' | 'file';
    category?: CloudinaryMediaCategory;
    userId?: string;
    conversationId?: string;
    messageId?: string;
  } = {}
): Promise<string> {
  const {
    mimeType = 'image/jpeg',
    fileName = 'upload.jpg',
    mediaType = 'image',
    category,
    userId = 'user',
    conversationId,
    messageId,
  } = options;

  let base64Data = '';
  let finalMimeType = mimeType;
  let targetData = data;

  // Determine Cloudinary media category
  let targetCategory: CloudinaryMediaCategory = category || 'chat-photo';
  if (!category) {
    if (mediaType === 'video' || (typeof mimeType === 'string' && mimeType.startsWith('video/'))) {
      targetCategory = 'chat-video';
    } else if (mediaType === 'audio' || (typeof mimeType === 'string' && mimeType.startsWith('audio/'))) {
      targetCategory = 'chat-voice-note';
    } else if (mediaType === 'image' || (typeof mimeType === 'string' && mimeType.startsWith('image/'))) {
      targetCategory = 'chat-photo';
    }
  }

  try {
    // Compress images before upload
    if (mediaType === 'image' || (typeof data === 'string' && data.startsWith('data:image'))) {
      const compressed = await compressImageIfNeeded(data);
      if (compressed) {
        targetData = compressed;
      }
    }

    if (typeof targetData === 'string') {
      if (targetData.startsWith('data:')) {
        const commaIdx = targetData.indexOf(',');
        const header = targetData.substring(5, commaIdx);
        finalMimeType = header.split(';')[0] || mimeType;
        base64Data = targetData.substring(commaIdx + 1);
      } else {
        base64Data = targetData;
      }
    } else if (targetData instanceof Blob) {
      finalMimeType = targetData.type || mimeType;

      // Validate client file size
      validateClientCloudinaryFileSize(targetData.size, targetCategory);

      base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const res = (reader.result as string) || '';
          const commaIdx = res.indexOf(',');
          resolve(commaIdx !== -1 ? res.substring(commaIdx + 1) : res);
        };
        reader.onerror = reject;
        reader.readAsDataURL(targetData as Blob);
      });
    }

    finalMimeType = (finalMimeType || mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase();

    // Check size of base64 data
    const approximateSizeBytes = Math.round((base64Data.length * 3) / 4);
    validateClientCloudinaryFileSize(approximateSizeBytes, targetCategory);

    const authHeaders = await getAuthHeaders().catch(() => ({}));
    const response = await fetch('/api/cloudinary/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        base64Data,
        category: targetCategory,
        userId,
        conversationId,
        messageId,
        mimeType: finalMimeType,
        fileName,
      }),
    });

    if (response.ok) {
      const result = await response.json().catch(() => null);
      if (result && result.url) {
        // Save the sent media locally so the sender never re-downloads it from Cloudinary
        const cacheBlob =
          targetData instanceof Blob ? targetData : base64Data ? base64ToBlob(base64Data, finalMimeType) : null;
        if (cacheBlob) {
          void saveMediaBlobToLocalCache(result.url, cacheBlob);
        }
        return result.url;
      }
    } else {
      const errRes = await response.json().catch(() => null);
      if (errRes && errRes.error) {
        throw new Error(errRes.error);
      }
    }
  } catch (err: any) {
    if (err.message && CLOUDINARY_CLIENT_ERROR_MESSAGES[targetCategory]) {
      throw err;
    }
    console.warn('Cloudinary upload notice:', err?.message || err);
  }

  // Graceful fallback
  if (typeof data === 'string' && data.startsWith('data:')) {
    return data;
  }
  if (base64Data && finalMimeType) {
    const cleanFallback = finalMimeType.split(';')[0].trim().toLowerCase();
    return `data:${cleanFallback};base64,${base64Data}`;
  }
  return '';
}

