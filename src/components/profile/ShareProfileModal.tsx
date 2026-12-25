import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  X,
  Share2,
  Copy,
  Download,
  Check,
  QrCode,
  ScanLine,
  Loader2,
} from 'lucide-react';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import {
  copyProfileLinkSafe,
  getProfileShareUrl,
  shareProfileLinkSafe,
} from '@/src/lib/profileShare';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';

export interface ShareProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  username: string;
  displayName?: string;
  name?: string;
  avatarUrl?: string | null;
  photo?: string | null;
  isVerified?: boolean;
  currentUserId?: string | null;
  isOwnProfile?: boolean;
  onScanQr?: () => void;
}

export const ShareProfileModal: React.FC<ShareProfileModalProps> = ({
  isOpen,
  onClose,
  userId,
  username,
  displayName,
  name,
  avatarUrl,
  photo,
  isVerified = false,
  currentUserId,
  isOwnProfile,
  onScanQr,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrLoading, setQrLoading] = useState<boolean>(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useBackHandler(isOpen, onClose, BACK_PRIORITY.NESTED_MODAL);

  const rawCleanUsername = String(username || '').replace(/^@+/, '').trim();
  const cleanUsername = rawCleanUsername || 'user';
  const resolvedName = String(displayName || name || cleanUsername).trim();
  const resolvedPhoto = avatarUrl !== undefined ? avatarUrl : (photo ?? null);
  const isOwn =
    typeof isOwnProfile === 'boolean'
      ? isOwnProfile
      : Boolean(currentUserId && userId && currentUserId === userId);
  const profileUrl = getProfileShareUrl({
    username: rawCleanUsername || null,
    userId,
  });

  useEffect(() => {
    if (!isOpen || !userId) return;
    let cancelled = false;
    setQrLoading(true);
    QRCode.toDataURL(profileUrl, {
      width: 320,
      margin: 1,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((dataUrl) => {
        if (!cancelled) {
          setQrDataUrl(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl('');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setQrLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, userId, profileUrl]);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 2200);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  useEffect(() => {
    if (!isOpen) {
      setCopied(false);
      setToastMsg(null);
    }
  }, [isOpen]);

  if (!isOpen || !userId) return null;

  const handleShareLink = async () => {
    const result = await shareProfileLinkSafe({
      userId,
      username: rawCleanUsername || cleanUsername,
      displayName: resolvedName,
    });
    if (result === 'copied') {
      setToastMsg('Link copied');
    } else if (result === 'shared') {
      setToastMsg('Shared');
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyProfileLinkSafe({
      username: rawCleanUsername || null,
      userId,
    });
    if (ok) {
      setCopied(true);
      setToastMsg('Link copied');
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleSaveQr = async () => {
    try {
      const highResUrl = await QRCode.toDataURL(profileUrl, {
        width: 720,
        margin: 2,
        color: {
          dark: '#0f172a',
          light: '#ffffff',
        },
      });
      const link = document.createElement('a');
      link.href = highResUrl;
      link.download = `liveconnect-${cleanUsername}-qr.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setToastMsg('QR saved');
    } catch {
      if (qrDataUrl) {
        const link = document.createElement('a');
        link.href = qrDataUrl;
        link.download = `liveconnect-${cleanUsername}-qr.png`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setToastMsg('QR saved');
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-md bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex items-center gap-2">
            <QrCode className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
              Share Profile
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 dark:text-neutral-400 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5 text-center">
          {/* Identity Header */}
          <div className="flex flex-col items-center space-y-2">
            <UserAvatar
              src={resolvedPhoto}
              name={resolvedName}
              id={userId}
              className="w-20 h-20 rounded-3xl border-2 border-neutral-100 dark:border-neutral-800 shadow-md"
            />
            <div className="min-w-0 max-w-full">
              <h4 className="text-lg font-extrabold text-neutral-900 dark:text-neutral-100 inline-flex items-center justify-center gap-1.5 max-w-full">
                <span className="truncate">{resolvedName}</span>
                {isVerified && <VerifiedBadge size="md" />}
              </h4>
              <p className="text-sm font-mono text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                @{cleanUsername}
              </p>
            </div>
          </div>

          {/* Center QR Code */}
          <div className="flex flex-col items-center space-y-2.5">
            <div className="bg-white p-4 rounded-2xl border border-neutral-200 shadow-sm inline-flex items-center justify-center">
              {qrLoading ? (
                <div className="w-56 h-56 flex items-center justify-center">
                  <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
                </div>
              ) : qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR code for @${cleanUsername}`}
                  className="w-56 h-56 sm:w-60 sm:h-60 object-contain select-none"
                />
              ) : (
                <div className="w-56 h-56 flex items-center justify-center text-xs text-neutral-500">
                  Could not generate QR
                </div>
              )}
            </div>
            <p className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 truncate max-w-[280px] select-all">
              {profileUrl}
            </p>
          </div>

          {/* Primary Actions: Share Link, Copy Link, Save QR */}
          <div className="grid grid-cols-3 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void handleShareLink()}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-600/20 transition-all active:scale-95 cursor-pointer"
            >
              <Share2 className="w-4 h-4" />
              <span>Share Link</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-900 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 text-xs font-bold transition-all active:scale-95 cursor-pointer"
            >
              {copied ? (
                <Check className="w-4 h-4 text-emerald-500" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              <span>Copy Link</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSaveQr()}
              className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-900 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 text-xs font-bold transition-all active:scale-95 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Save QR</span>
            </button>
          </div>

          {/* Scan QR Option for Own Profile */}
          {isOwn && onScanQr && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onScanQr();
              }}
              className="w-full py-3 px-4 rounded-2xl bg-neutral-900 hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-neutral-900 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <ScanLine className="w-4 h-4" />
              <span>Scan QR</span>
            </button>
          )}
        </div>

        {/* Inline Copy / Save Toast */}
        {toastMsg && (
          <div className="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-xl bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-bold shadow-xl flex items-center gap-1.5 animate-in fade-in">
            <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600" />
            <span>{toastMsg}</span>
          </div>
        )}
      </div>
    </div>
  );
};
