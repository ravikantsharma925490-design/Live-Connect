import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ArrowLeft,
  Trash2,
  Lock,
  ExternalLink,
  ShieldCheck,
  Send,
  ImagePlus,
  X,
  Loader2,
  KeyRound,
  AlertCircle,
} from 'lucide-react';
import { OfficialMessage } from '@/src/types';
import { VerifiedBadge } from '../ui/VerifiedBadge';
import { ImageViewerModal } from './ImageViewerModal';
import {
  formatChatDateHeader,
  isDifferentDay,
  formatTime,
  cn,
} from '@/src/lib/utils';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';
import { auth } from '@/src/lib/firebase/client';
import {
  adminApi,
  AdminApiError,
  AdminAuthState,
} from '@/src/lib/admin/adminApi';

interface OfficialChatWindowProps {
  messages: OfficialMessage[];
  unreadCount: number;
  loading?: boolean;
  canManageOfficialChat?: boolean;
  onBack: () => void;
  onMarkAsRead: () => Promise<void> | void;
  onDeleteMessageForMe: (messageId: string) => Promise<void> | void;
  onClearChatForMe: () => Promise<void> | void;
  onRefreshOfficialChat?: () => Promise<void> | void;
}

const URL_REGEX = /(https?:\/\/[^\s<>"'`]+)/gi;

function renderTextWithLinks(text: string): React.ReactNode {
  if (!text) return null;
  const parts = text.split(URL_REGEX);
  return parts.map((part, idx) => {
    if (part && /^https?:\/\//i.test(part)) {
      let cleanUrl = part;
      let trailing = '';
      while (/[.,!?;:)\]]$/.test(cleanUrl)) {
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      if (!cleanUrl) return part;
      return (
        <React.Fragment key={`url-${idx}`}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 dark:text-blue-400 underline underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300 inline-flex items-center gap-0.5 break-all font-medium"
          >
            <span>{cleanUrl}</span>
            <ExternalLink className="w-3 h-3 shrink-0 inline" />
          </a>
          {trailing}
        </React.Fragment>
      );
    }
    return <React.Fragment key={`txt-${idx}`}>{part}</React.Fragment>;
  });
}

export const OfficialChatWindow: React.FC<OfficialChatWindowProps> = ({
  messages,
  unreadCount,
  loading = false,
  canManageOfficialChat = false,
  onBack,
  onMarkAsRead,
  onDeleteMessageForMe,
  onClearChatForMe,
  onRefreshOfficialChat,
}) => {
  const [viewerImage, setViewerImage] = useState<{ url: string; caption?: string } | null>(null);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [messageToDelete, setMessageToDelete] = useState<OfficialMessage | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Admin-only Official Chat composer & PIN unlock state
  const [adminState, setAdminState] = useState<AdminAuthState | null>(null);
  const [loadingAdminState, setLoadingAdminState] = useState(false);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  const [composeText, setComposeText] = useState('');
  const [composeImageUrl, setComposeImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [sendingOfficial, setSendingOfficial] = useState(false);
  const [adminNotice, setAdminNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashNotice = useCallback((kind: 'ok' | 'err', text: string) => {
    setAdminNotice({ kind, text });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setAdminNotice(null), 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const loadAdminAuthState = useCallback(async () => {
    if (!canManageOfficialChat || !auth.currentUser) {
      setAdminState(null);
      return;
    }
    setLoadingAdminState(true);
    try {
      const state = await adminApi.getAuthState();
      setAdminState(state);
    } catch {
      setAdminState(null);
    } finally {
      setLoadingAdminState(false);
    }
  }, [canManageOfficialChat]);

  useEffect(() => {
    void loadAdminAuthState();
  }, [loadAdminAuthState]);

  useEffect(() => {
    if (!canManageOfficialChat) return;
    const onExpired = () => {
      setAdminState((prev) => (prev ? { ...prev, pinSessionValid: false } : prev));
      setPinError('Your 15-minute admin session expired. Enter your 6-digit PIN again.');
      setShowPinModal(true);
    };
    window.addEventListener('liveconnect_admin_pin_expired', onExpired);
    return () => window.removeEventListener('liveconnect_admin_pin_expired', onExpired);
  }, [canManageOfficialChat]);

  // Mark Official Chat read on open and whenever new messages arrive while open & visible
  useEffect(() => {
    const isVisibleDoc = typeof document === 'undefined' || !document.hidden;
    if (isVisibleDoc && unreadCount > 0) {
      void onMarkAsRead();
    }
  }, [unreadCount, messages.length, onMarkAsRead]);

  useEffect(() => {
    const handleVisibility = () => {
      if (!document.hidden && unreadCount > 0) {
        void onMarkAsRead();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [unreadCount, onMarkAsRead]);

  // Auto-scroll to bottom on initial open or when new message arrives
  useEffect(() => {
    if (messages.length > prevCountRef.current || prevCountRef.current === 0) {
      messagesEndRef.current?.scrollIntoView({
        behavior: prevCountRef.current === 0 ? 'auto' : 'smooth',
      });
    }
    prevCountRef.current = messages.length;
  }, [messages.length]);

  const handleConfirmDeleteForMe = async () => {
    if (!messageToDelete || busyAction) return;
    setBusyAction(true);
    try {
      await onDeleteMessageForMe(messageToDelete.id);
      setMessageToDelete(null);
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmDeleteForEveryone = async () => {
    if (!messageToDelete || busyAction || !canManageOfficialChat) return;
    setBusyAction(true);
    try {
      await adminApi.deleteOfficialMessage(messageToDelete.id);
      setMessageToDelete(null);
      await onRefreshOfficialChat?.();
      flashNotice('ok', 'Official message deleted for everyone.');
    } catch (err: any) {
      if (err instanceof AdminApiError && err.code === 'PIN_SESSION_EXPIRED') {
        setMessageToDelete(null);
        setShowPinModal(true);
      } else {
        flashNotice('err', err?.message || 'Could not delete message for everyone.');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmClearChat = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await onClearChatForMe();
      setConfirmClearChat(false);
      flashNotice('ok', 'Official chat history cleared on your side.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (!/^\d{6}$/.test(pinInput)) {
      setPinError('Enter your 6-digit numeric Admin PIN.');
      return;
    }
    if (adminState?.needsPinSetup && pinInput !== confirmPinInput) {
      setPinError('PIN and confirmation PIN do not match.');
      return;
    }
    setPinBusy(true);
    try {
      if (adminState?.needsPinSetup) {
        await adminApi.setupPin(pinInput, confirmPinInput);
      } else {
        await adminApi.verifyPin(pinInput);
      }
      setPinInput('');
      setConfirmPinInput('');
      setShowPinModal(false);
      await loadAdminAuthState();
      flashNotice('ok', 'Admin composer unlocked.');
    } catch (err: any) {
      setPinError(err?.message || 'Invalid PIN.');
      if (err instanceof AdminApiError && (err.data?.pinLockedUntil || err.data?.remainingAttempts !== undefined)) {
        await loadAdminAuthState();
      }
    } finally {
      setPinBusy(false);
    }
  };

  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      flashNotice('err', 'Please choose a valid image file (PNG, JPG, WEBP, GIF).');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      flashNotice('err', 'Image size must be 8 MB or smaller.');
      return;
    }
    setUploadingImage(true);
    try {
      const res = await adminApi.uploadOfficialImage(file);
      setComposeImageUrl(res.url);
    } catch (err: any) {
      flashNotice('err', err?.message || 'Failed to upload image.');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSendOfficialMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!canManageOfficialChat || sendingOfficial || uploadingImage) return;
    const cleanText = composeText.trim();
    if (!cleanText && !composeImageUrl) return;

    setSendingOfficial(true);
    try {
      const res = await adminApi.sendOfficialMessage({
        text: cleanText,
        imageUrl: composeImageUrl,
      });
      setComposeText('');
      setComposeImageUrl(null);
      flashNotice(
        'ok',
        `Sent as LiveConnect Official Account (~${res.estimatedRecipients} user${res.estimatedRecipients === 1 ? '' : 's'}).`
      );
      await onRefreshOfficialChat?.();
    } catch (err: any) {
      if (err instanceof AdminApiError && err.code === 'PIN_SESSION_EXPIRED') {
        setShowPinModal(true);
      } else {
        flashNotice('err', err?.message || 'Failed to send official message.');
      }
    } finally {
      setSendingOfficial(false);
    }
  };

  const isAdminComposerUnlocked = Boolean(
    canManageOfficialChat && adminState?.permissions?.officialChat && adminState?.pinSessionValid
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 h-full bg-neutral-50 dark:bg-neutral-950 relative overflow-hidden">
      {/* Header (Read-Only for regular users; Admin Console shortcut for Admin IDs) */}
      <header className="px-3 sm:px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 md:py-3 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3 shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to messages"
            className="md:hidden min-w-[40px] min-h-[40px] p-2 -ms-1.5 rounded-xl text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer flex items-center justify-center shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <img
            src="/icon.svg"
            alt="LiveConnect"
            className="w-10 h-10 rounded-2xl object-cover border border-neutral-200 dark:border-neutral-700 bg-neutral-900 shrink-0"
          />

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="font-bold text-sm sm:text-base text-neutral-900 dark:text-neutral-100 truncate">
                LiveConnect
              </h2>
              <VerifiedBadge size="sm" />
            </div>
            <p className="text-[11px] font-medium text-sky-600 dark:text-sky-400 truncate">
              {canManageOfficialChat ? 'Official Account • Admin Controls' : 'Official Account'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canManageOfficialChat && (
            <button
              type="button"
              onClick={() => {
                window.location.href = '/admin?tab=official_chat';
              }}
              title="Open Official Chat in Admin Console"
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-xs font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/50 border border-sky-200/80 dark:border-sky-800/60 hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer shrink-0"
            >
              <ShieldCheck className="w-4 h-4" />
              <span className="hidden sm:inline">Admin Console</span>
              <span className="sm:hidden">Admin</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setConfirmClearChat(true)}
            title="Clear Official Chat history"
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="w-4 h-4" />
            <span className="hidden sm:inline">Clear Chat</span>
          </button>
        </div>
      </header>

      {/* Scrollable Messages Area */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 space-y-3">
        {/* Official notice */}
        <div className="flex justify-center pb-1">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200/70 dark:border-sky-800/50 text-[11px] text-sky-800 dark:text-sky-200 font-medium text-center">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
            <span>
              {canManageOfficialChat
                ? 'Admin Mode: Messages you send here broadcast to all users as LiveConnect.'
                : 'Official updates from LiveConnect. Messages here are read-only.'}
            </span>
          </div>
        </div>

        {loading && messages.length === 0 ? (
          <div className="space-y-3 max-w-lg py-6">
            <div className="h-16 w-3/4 rounded-2xl bg-neutral-200/70 dark:bg-neutral-800/70 animate-pulse" />
            <div className="h-24 w-2/3 rounded-2xl bg-neutral-200/70 dark:bg-neutral-800/70 animate-pulse" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-4">
            <img
              src="/icon.svg"
              alt="LiveConnect"
              className="w-14 h-14 rounded-2xl border border-neutral-200 dark:border-neutral-800 mb-3 shadow-sm"
            />
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                LiveConnect
              </h3>
              <VerifiedBadge size="xs" />
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1 max-w-xs">
              No official messages right now. Updates, announcements, and tips from LiveConnect will appear here.
            </p>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const showDateHeader = !prevMsg || isDifferentDay(prevMsg.createdAt, msg.createdAt);

            return (
              <React.Fragment key={msg.id}>
                {showDateHeader && (
                  <div className="flex justify-center my-2">
                    <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-neutral-200/80 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300">
                      {formatChatDateHeader(msg.createdAt)}
                    </span>
                  </div>
                )}

                <div className="flex justify-start items-end gap-2 group">
                  <div className="max-w-[88%] sm:max-w-[75%] lg:max-w-[65%] rounded-2xl rounded-bl-md bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 shadow-xs overflow-hidden">
                    {msg.imageUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setViewerImage({
                            url: resolveServerUrl(msg.imageUrl!),
                            caption: msg.text || undefined,
                          })
                        }
                        className="block w-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden cursor-pointer focus:outline-none"
                      >
                        <img
                          src={resolveServerUrl(msg.imageUrl)}
                          alt="Official attachment"
                          className="w-full max-h-80 object-cover hover:opacity-95 transition-opacity"
                        />
                      </button>
                    )}

                    <div className="px-3.5 py-2.5 space-y-1.5">
                      {msg.text && (
                        <p className="text-sm text-neutral-900 dark:text-neutral-100 whitespace-pre-wrap break-words leading-relaxed">
                          {renderTextWithLinks(msg.text)}
                        </p>
                      )}

                      <div className="flex items-center justify-between gap-3 pt-0.5">
                        <span className="text-[10px] font-medium text-neutral-400 dark:text-neutral-500 tabular-nums">
                          {formatTime(msg.createdAt)}
                        </span>

                        <button
                          type="button"
                          onClick={() => setMessageToDelete(msg)}
                          title={isAdminComposerUnlocked ? 'Delete message' : 'Delete for me'}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg text-[10px] font-semibold text-neutral-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 sm:opacity-0 sm:group-hover:opacity-100 transition-all cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </React.Fragment>
            );
          })
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Bottom Bar: Composer for unlocked Admin ID, Unlock Bar for locked Admin ID, Read-Only for users */}
      <div className="px-3 sm:px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white dark:bg-neutral-900 border-t border-neutral-200 dark:border-neutral-800 shrink-0 space-y-2">
        {adminNotice && (
          <div
            className={cn(
              'px-3 py-1.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2',
              adminNotice.kind === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900'
            )}
          >
            <span>{adminNotice.text}</span>
            <button
              type="button"
              onClick={() => setAdminNotice(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {!canManageOfficialChat ? (
          <div className="flex items-center justify-center gap-2 text-xs font-medium text-neutral-500 dark:text-neutral-400 py-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>You can only read messages in this official chat.</span>
          </div>
        ) : loadingAdminState && !adminState ? (
          <div className="flex items-center justify-center gap-2 text-xs font-medium text-neutral-500 dark:text-neutral-400 py-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Checking admin composer status...</span>
          </div>
        ) : !auth.currentUser ? (
          <div className="flex items-center justify-between gap-3 py-1">
            <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300 min-w-0">
              <ShieldCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="truncate">Sign in with your Admin Google ID in Admin Console to send messages.</span>
            </div>
            <button
              type="button"
              onClick={() => {
                window.location.href = '/admin?tab=official_chat';
              }}
              className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
            >
              Open Admin
            </button>
          </div>
        ) : !isAdminComposerUnlocked ? (
          <div className="flex flex-wrap items-center justify-between gap-2.5 py-0.5">
            <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300 min-w-0">
              <KeyRound className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="truncate">
                {adminState?.needsPinSetup
                  ? 'Set your 6-digit Admin PIN to send messages as LiveConnect.'
                  : 'Unlock with your 6-digit Admin PIN to send as LiveConnect.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setPinError(null);
                setPinInput('');
                setConfirmPinInput('');
                setShowPinModal(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer shadow-xs"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{adminState?.needsPinSetup ? 'Set PIN & Send' : 'Unlock to Send'}</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSendOfficialMessage} className="space-y-2">
            {composeImageUrl && (
              <div className="relative inline-block">
                <img
                  src={resolveServerUrl(composeImageUrl)}
                  alt="Official attachment preview"
                  className="h-20 w-auto rounded-xl border border-neutral-200 dark:border-neutral-700 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setComposeImageUrl(null)}
                  className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-neutral-900 text-white flex items-center justify-center shadow-md cursor-pointer"
                  aria-label="Remove attachment"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePickImage}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingImage || sendingOfficial}
                onClick={() => fileInputRef.current?.click()}
                title="Attach image"
                className="h-10 w-10 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center shrink-0 disabled:opacity-50 cursor-pointer"
              >
                {uploadingImage ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ImagePlus className="w-4 h-4" />
                )}
              </button>

              <textarea
                rows={1}
                value={composeText}
                onChange={(e) => setComposeText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendOfficialMessage();
                  }
                }}
                maxLength={4000}
                placeholder="Send official message as LiveConnect..."
                className="flex-1 min-h-[40px] max-h-28 px-3.5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-sm text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40 resize-none"
              />

              <button
                type="submit"
                disabled={
                  sendingOfficial ||
                  uploadingImage ||
                  (!composeText.trim() && !composeImageUrl)
                }
                title="Send as LiveConnect Official Account"
                className="h-10 px-4 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              >
                {sendingOfficial ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">Send</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Inline Admin PIN Unlock / Setup Modal */}
      {showPinModal && canManageOfficialChat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    {adminState?.needsPinSetup ? 'Set 6-Digit Admin PIN' : 'Unlock Official Composer'}
                  </h3>
                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    {adminState?.email || 'Authorized Admin'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="p-1.5 rounded-lg text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {pinError && (
              <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{pinError}</span>
              </div>
            )}

            <form onSubmit={handlePinSubmit} className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-neutral-600 dark:text-neutral-400 mb-1">
                  {adminState?.needsPinSetup ? 'Create 6-Digit PIN' : 'Enter 6-Digit Admin PIN'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="••••••"
                  className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-center text-lg tracking-[0.45em] font-mono text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              {adminState?.needsPinSetup && (
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-600 dark:text-neutral-400 mb-1">
                    Confirm 6-Digit PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={confirmPinInput}
                    onChange={(e) => setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••••"
                    className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-center text-lg tracking-[0.45em] font-mono text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={
                  pinBusy ||
                  pinInput.length !== 6 ||
                  (Boolean(adminState?.needsPinSetup) && confirmPinInput.length !== 6)
                }
                className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-bold text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {pinBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{adminState?.needsPinSetup ? 'Save PIN & Unlock' : 'Unlock Official Chat'}</span>
              </button>
            </form>

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  window.location.href = '/admin?tab=official_chat';
                }}
                className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
              >
                Open Full Admin Console (/admin)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Image Viewer */}
      <ImageViewerModal
        imageUrl={viewerImage?.url || null}
        caption={viewerImage?.caption}
        onClose={() => setViewerImage(null)}
      />

      {/* Delete Single Message Confirmation Modal */}
      {messageToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {isAdminComposerUnlocked ? 'Delete official message?' : 'Delete message for you?'}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {isAdminComposerUnlocked
                  ? 'You can delete this message only for yourself or permanently remove it for all LiveConnect users.'
                  : 'This message will only be removed from your own view. Other users and LiveConnect admins are unaffected.'}
              </p>
            </div>
            {isAdminComposerUnlocked ? (
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={handleConfirmDeleteForEveryone}
                  className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-500/20 transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction ? 'Deleting...' : 'Delete for Everyone'}
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => setMessageToDelete(null)}
                    className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={handleConfirmDeleteForMe}
                    className="py-2.5 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 font-semibold text-xs text-neutral-800 dark:text-neutral-200 transition-colors cursor-pointer"
                  >
                    Delete for Me
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => setMessageToDelete(null)}
                  className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={handleConfirmDeleteForMe}
                  className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-500/20 transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction ? 'Deleting...' : 'Delete for Me'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete / Clear Entire Official Chat (Own Side Only) Confirmation Modal */}
      {confirmClearChat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                Clear LiveConnect Official Chat?
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                This clears all current official messages on your side only. LiveConnect Official Account stays pinned in your Chats and new messages will appear normally.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setConfirmClearChat(false)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={handleConfirmClearChat}
                className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-500/20 transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
              >
                {busyAction ? 'Clearing...' : 'Clear Chat'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
