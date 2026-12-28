import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Shield,
  AlertCircle,
  Info,
  Trash2,
  AlertTriangle,
  Loader2,
  UserX,
  ChevronRight,
  ShieldCheck,
  Lock,
  MapPin,
  Share2,
  ExternalLink,
  Palette,
  Bell,
  Users,
  Bluetooth,
  CheckCircle2,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { cn } from '@/src/lib/utils';
import { Profile, SocialMediaHandleItem } from '@/src/types';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { SocialHandleLogo } from '@/src/components/settings/SocialHandleLogo';
import { DEFAULT_SOCIAL_MEDIA_HANDLES } from '@/src/lib/bannedWordsCheck';
import { getBubbleStyle } from '@/src/lib/chatBubbles';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { deleteFirebaseAccountDataFs } from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { getCoarseCoordinatesSafe } from '@/src/lib/capacitorPlugins';
import { syncCoarseGpsLocationApi } from '@/src/lib/friendsApi';
import {
  AppPermissionKey,
  AppPermissionsMap,
  DEFAULT_APP_PERMISSIONS,
  checkAllAppPermissions,
  openNativeAppSettings,
  requestAllAppPermissions,
  requestSingleAppPermission,
} from '@/src/lib/appPermissions';
import { SettingsFriendsPanel } from '@/src/components/settings/SettingsFriendsPanel';
import { useLanguage } from '@/src/lib/LanguageContext';

function getSafeSocialUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser?: Profile | null;
  onSignOut?: () => void;
  blockedCount?: number;
  onOpenBlockedUsers?: () => void;
  onOpenAccountStatus?: () => void;
  onOpenRequestVerification?: () => void;
  isPrivate?: boolean;
  useMyLocation?: boolean;
  onUpdatePrivacySettings?: (payload: { isPrivate?: boolean; useMyLocation?: boolean }) => Promise<any>;
  socialMediaHandles?: SocialMediaHandleItem[];
  onRefreshSocialHandles?: () => Promise<void> | void;
  onOpenBubblePicker?: () => void;
  friendIds?: string[];
  onStartChat?: (userId: string, profile?: Profile) => void | Promise<void>;
  onSelectUser?: (profile: Profile) => void;
  onRemoveFriend?: (targetUserId: string) => Promise<boolean>;
  onOpenAddFriends?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onSignOut,
  blockedCount = 0,
  onOpenBlockedUsers,
  onOpenAccountStatus,
  onOpenRequestVerification,
  isPrivate = false,
  useMyLocation = true,
  onUpdatePrivacySettings,
  socialMediaHandles,
  onRefreshSocialHandles,
  onOpenBubblePicker,
  friendIds = [],
  onStartChat,
  onSelectUser,
  onRemoveFriend,
  onOpenAddFriends,
}) => {
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState<'settings' | 'friends'>('settings');
  const visibleHandles = (
    socialMediaHandles && socialMediaHandles.length > 0
      ? socialMediaHandles
      : DEFAULT_SOCIAL_MEDIA_HANDLES
  ).filter((item) => item.enabled !== false);
  // User-controlled explicit toggle states (default OFF until user turns them ON)
  const [micEnabled, setMicEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('liveconnect_perm_mic') === 'true';
    }
    return false;
  });

  const [camEnabled, setCamEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('liveconnect_perm_cam') === 'true';
    }
    return false;
  });

  const [isTestingMedia, setIsTestingMedia] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savingPrivacy, setSavingPrivacy] = useState<string | null>(null);
  const [appPerms, setAppPerms] = useState<AppPermissionsMap>(DEFAULT_APP_PERMISSIONS);
  const [busyPermKey, setBusyPermKey] = useState<AppPermissionKey | 'all' | null>(null);

  // Delete account modal states
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const refreshLivePermissions = async () => {
    const map = await checkAllAppPermissions();
    setAppPerms(map);
    if (map.microphone === 'granted') setMicEnabled(true);
    if (map.camera === 'granted') setCamEnabled(true);
  };

  useEffect(() => {
    if (isOpen) {
      if (onRefreshSocialHandles) void onRefreshSocialHandles();
      void refreshLivePermissions();

      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          void refreshLivePermissions();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => document.removeEventListener('visibilitychange', onVisibility);
    } else {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setIsTestingMedia(false);
      setErrorMessage(null);
      setIsDeleteModalOpen(false);
      setDeleteConfirmText('');
      setDeleteError(null);
      setActiveTab('settings');
    }
  }, [isOpen, onRefreshSocialHandles]);

  if (!isOpen) return null;

  // Toggle Microphone
  const handleToggleMic = async () => {
    setErrorMessage(null);
    if (micEnabled) {
      setMicEnabled(false);
      localStorage.setItem('liveconnect_perm_mic', 'false');
      if (streamRef.current) {
        streamRef.current.getAudioTracks().forEach((t) => t.stop());
      }
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        setMicEnabled(true);
        localStorage.setItem('liveconnect_perm_mic', 'true');
      } catch (err: any) {
        setMicEnabled(false);
        localStorage.setItem('liveconnect_perm_mic', 'false');
        setErrorMessage('Microphone access was blocked or denied in browser settings.');
      }
    }
  };

  // Toggle Camera
  const handleToggleCam = async () => {
    setErrorMessage(null);
    if (camEnabled) {
      setCamEnabled(false);
      localStorage.setItem('liveconnect_perm_cam', 'false');
      if (streamRef.current) {
        streamRef.current.getVideoTracks().forEach((t) => t.stop());
      }
      setIsTestingMedia(false);
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        stream.getTracks().forEach((t) => t.stop());
        setCamEnabled(true);
        localStorage.setItem('liveconnect_perm_cam', 'true');
      } catch (err: any) {
        setCamEnabled(false);
        localStorage.setItem('liveconnect_perm_cam', 'false');
        setErrorMessage('Camera access was blocked or denied in browser settings.');
      }
    }
  };

  // Live Camera & Mic Test
  const toggleLiveMediaTest = async () => {
    if (isTestingMedia) {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setIsTestingMedia(false);
      return;
    }

    if (!camEnabled && !micEnabled) {
      setErrorMessage('Please turn ON the Camera or Microphone switch first to run a test.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: micEnabled,
        video: camEnabled,
      });
      streamRef.current = stream;
      setIsTestingMedia(true);

      setTimeout(() => {
        if (videoPreviewRef.current) {
          videoPreviewRef.current.srcObject = stream;
        }
      }, 50);
    } catch (err) {
      setErrorMessage('Could not start device test. Please check your hardware connections.');
      setIsTestingMedia(false);
    }
  };

  const handleToggleUseMyLocation = async () => {
    if (!onUpdatePrivacySettings || savingPrivacy) return;
    setErrorMessage(null);
    const nextVal = !useMyLocation;
    setSavingPrivacy('location');
    try {
      const res = await onUpdatePrivacySettings({ useMyLocation: nextVal });
      if (res && res.success === false) {
        setErrorMessage(res.error || 'Failed to update location setting.');
        return;
      }
      if (nextVal) {
        void getCoarseCoordinatesSafe()
          .then((coords) => {
            if (coords) return syncCoarseGpsLocationApi(coords.lat, coords.lng);
            return false;
          })
          .catch(() => {});
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to update location setting.');
    } finally {
      setSavingPrivacy(null);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (deleteConfirmText.trim() !== 'DELETE') {
      setDeleteError('Please type "DELETE" exactly to confirm.');
      return;
    }

    setIsDeleting(true);
    setDeleteError(null);

    try {
      const authHeaders = await getAuthHeaders();
      if (!authHeaders.Authorization) {
        throw new Error('Your session expired. Please sign in again and retry.');
      }

      // Delete backend SQLite + server-side Firestore docs while auth token is active
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({ userId: currentUser?.id }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete account');
      }

      if (currentUser?.id && isFirebaseSessionActive(currentUser.id)) {
        await deleteFirebaseAccountDataFs(currentUser.id);
      }

      if (onSignOut) {
        await onSignOut();
      }
      try {
        localStorage.clear();
      } catch {}

      window.location.href = '/';
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete account. Please try again.');
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 md:p-5 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-800/40">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-600 text-white shadow-xs">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-neutral-900 dark:text-neutral-100">
                {t('title.hardwareSettings')}
              </h3>
              <p className="text-xs text-neutral-500">
                {t('desc.permissionsSub')}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher: Settings | Friends */}
        <div className="px-4 md:px-5 pt-3 pb-2 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-neutral-100 dark:bg-neutral-800/80">
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={cn(
                'py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer',
                activeTab === 'settings'
                  ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              )}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Settings</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('friends')}
              className={cn(
                'py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer',
                activeTab === 'friends'
                  ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              )}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Friends</span>
              {friendIds.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-[10px] font-bold tabular-nums leading-none">
                  {friendIds.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Error Alert */}
        {errorMessage && activeTab === 'settings' && (
          <div className="mx-5 mt-4 p-3 rounded-2xl bg-red-500/10 border border-red-500/30 flex items-start gap-2.5 text-xs text-red-600 dark:text-red-400">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1">{errorMessage}</div>
            <button
              onClick={() => setErrorMessage(null)}
              className="text-red-500 hover:text-red-700 font-bold"
            >
              ✕
            </button>
          </div>
        )}

        {/* Body */}
        <div className="p-5 md:p-6 overflow-y-auto space-y-4">
          {activeTab === 'friends' ? (
            <SettingsFriendsPanel
              currentUserId={currentUser?.id}
              friendIds={friendIds}
              onStartChat={onStartChat}
              onSelectUser={onSelectUser}
              onRemoveFriend={onRemoveFriend}
              onOpenAddFriends={onOpenAddFriends}
              onCloseModal={onClose}
            />
          ) : (
          <>
          {/* Privacy & Discovery Switches (Top Section) */}
          {onUpdatePrivacySettings && (
            <div className="space-y-3 pb-2 border-b border-neutral-200 dark:border-neutral-800">
              {/* Use my location (accounts remain private automatically) */}
              <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={cn(
                      'p-2.5 rounded-2xl shrink-0 transition-colors',
                      useMyLocation
                        ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                        : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-400'
                    )}
                  >
                    <MapPin className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      Use my location
                    </h4>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      Suggest people near your approximate city/region
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={useMyLocation}
                  disabled={savingPrivacy === 'location'}
                  onClick={handleToggleUseMyLocation}
                  className={cn(
                    'relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out disabled:opacity-60',
                    useMyLocation ? 'bg-blue-600' : 'bg-neutral-300 dark:bg-neutral-700'
                  )}
                >
                  <span
                    className={cn(
                      'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition duration-200 ease-in-out',
                      useMyLocation ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                    )}
                  />
                </button>
              </div>
            </div>
          )}

          {/* Permission 1: Microphone */}
          <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className={cn(
                  'p-2.5 rounded-2xl shrink-0 transition-colors',
                  micEnabled
                    ? 'bg-emerald-500/10 text-emerald-500'
                    : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-400'
                )}
              >
                {micEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    {t('label.microphoneAccess')}
                  </h4>
                  <span
                    className={cn(
                      'text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider',
                      micEnabled
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                        : 'bg-neutral-200 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300'
                    )}
                  >
                    {micEnabled ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                  Used for voice and video calling
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={micEnabled}
              onClick={handleToggleMic}
              className={cn(
                'relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out',
                micEnabled ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-700'
              )}
            >
              <span
                className={cn(
                  'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition duration-200 ease-in-out',
                  micEnabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                )}
              />
            </button>
          </div>

          {/* Permission 2: Camera */}
          <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className={cn(
                  'p-2.5 rounded-2xl shrink-0 transition-colors',
                  camEnabled
                    ? 'bg-emerald-500/10 text-emerald-500'
                    : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-400'
                )}
              >
                {camEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    {t('label.cameraAccess')}
                  </h4>
                  <span
                    className={cn(
                      'text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider',
                      camEnabled
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                        : 'bg-neutral-200 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300'
                    )}
                  >
                    {camEnabled ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                  Used for 1-on-1 HD video calling
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={camEnabled}
              onClick={handleToggleCam}
              className={cn(
                'relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out',
                camEnabled ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-700'
              )}
            >
              <span
                className={cn(
                  'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition duration-200 ease-in-out',
                  camEnabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                )}
              />
            </button>
          </div>

          {/* Privacy Note */}
          <div className="p-3 rounded-2xl bg-emerald-500/5 border border-emerald-500/20 flex items-start gap-2 text-xs text-neutral-600 dark:text-neutral-400">
            <Info className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <p>
              The browser will not access your hardware until the switch is turned <strong>ON</strong>.
            </p>
          </div>

          {/* Hardware Live Test */}
          <div className="pt-2 space-y-3">
            <button
              type="button"
              onClick={toggleLiveMediaTest}
              disabled={!camEnabled && !micEnabled}
              className={cn(
                'w-full p-3 rounded-2xl border font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
                isTestingMedia
                  ? 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
                  : 'bg-white dark:bg-neutral-800/80 border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 text-neutral-800 dark:text-neutral-200'
              )}
            >
              <Video className="w-4 h-4" />
              <span>{isTestingMedia ? 'Stop Live Preview' : 'Test Active Camera & Mic'}</span>
            </button>

            {/* Video preview box */}
            {isTestingMedia && camEnabled && (
              <div className="rounded-2xl overflow-hidden bg-black aspect-video relative border border-neutral-800 shadow-inner">
                <video
                  ref={videoPreviewRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover scale-x-[-1]"
                />
                <div className="absolute top-2 start-2 px-2.5 py-1 rounded-lg bg-black/60 backdrop-blur-md text-white text-[10px] font-bold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  Live Feed Active
                </div>
              </div>
            )}
          </div>

          {/* App Permissions Overview & Live Controls */}
          <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                  App Permissions
                </h4>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Manage access for calls, alerts, contacts, and Bluetooth
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyPermKey !== null}
                  onClick={async () => {
                    setBusyPermKey('all');
                    try {
                      const next = await requestAllAppPermissions();
                      setAppPerms(next);
                      if (next.microphone === 'granted') setMicEnabled(true);
                      if (next.camera === 'granted') setCamEnabled(true);
                    } finally {
                      setBusyPermKey(null);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {busyPermKey === 'all' ? 'Requesting...' : 'Allow All'}
                </button>
                {Capacitor.isNativePlatform() && (
                  <button
                    type="button"
                    onClick={() => void openNativeAppSettings()}
                    className="px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-neutral-700 text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    App Info
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-700/60 bg-neutral-50 dark:bg-neutral-800/40 divide-y divide-neutral-200/70 dark:divide-neutral-700/50">
              {(
                [
                  { key: 'notifications', label: 'Notifications', desc: 'Calls & message alerts', icon: Bell, nativeOnly: false },
                  { key: 'microphone', label: 'Microphone', desc: 'Voice & video calls', icon: Mic, nativeOnly: false },
                  { key: 'camera', label: 'Camera', desc: 'Video calls & QR scan', icon: Video, nativeOnly: false },
                  { key: 'contacts', label: 'Contacts', desc: 'Find friends from phonebook', icon: Users, nativeOnly: true },
                  { key: 'location', label: 'Location', desc: 'Suggest nearby people', icon: MapPin, nativeOnly: false },
                  { key: 'bluetooth', label: 'Bluetooth', desc: 'Wireless earbuds audio', icon: Bluetooth, nativeOnly: true },
                ] as const
              )
                .filter((item) => !item.nativeOnly || Capacitor.isNativePlatform())
                .map((item) => {
                  const Icon = item.icon;
                  const status = appPerms[item.key];
                  const isGranted = status === 'granted';
                  const isBusy = busyPermKey === item.key;

                  return (
                    <div key={item.key} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Icon className="w-4 h-4 text-neutral-500 dark:text-neutral-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-neutral-900 dark:text-neutral-100 truncate">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                            {item.desc}
                          </div>
                        </div>
                      </div>

                      {isGranted ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Allowed
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyPermKey !== null}
                          onClick={async () => {
                            setBusyPermKey(item.key);
                            try {
                              const res = await requestSingleAppPermission(item.key);
                              setAppPerms(res.all);
                              if (res.all.microphone === 'granted') setMicEnabled(true);
                              if (res.all.camera === 'granted') setCamEnabled(true);
                              if (res.status !== 'granted' && Capacitor.isNativePlatform()) {
                                await openNativeAppSettings();
                              }
                            } finally {
                              setBusyPermKey(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg border border-blue-600/30 bg-blue-600/10 hover:bg-blue-600/20 text-blue-600 dark:text-blue-400 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
                        >
                          {isBusy ? '...' : status === 'denied' && Capacitor.isNativePlatform() ? 'Settings' : 'Allow'}
                        </button>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Chat Bubble */}
          {onOpenBubblePicker && (
            <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBubblePicker();
                }}
                className="w-full p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0 text-start">
                  <div className="p-2.5 rounded-2xl shrink-0 bg-pink-500/10 text-pink-600 dark:text-pink-400">
                    <Palette className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      {t('title.chatBubble', 'Chat Bubble')}
                    </h4>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                      {t(
                        `bubbleStyle.name.${getBubbleStyle(currentUser?.bubble_style).id}`,
                        getBubbleStyle(currentUser?.bubble_style).name
                      )}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 rtl:rotate-180" />
              </button>
            </div>
          )}

          {/* Account Status */}
          {onOpenAccountStatus && (
            <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800 space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAccountStatus();
                }}
                className="w-full p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0 text-start">
                  <div className="p-2.5 rounded-2xl shrink-0 bg-[#0095F6]/10 text-[#0095F6]">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      {t('title.accountStatus')}
                    </h4>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                      Strikes, violations history, data export & review requests
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 rtl:rotate-180" />
              </button>
            </div>
          )}

          {/* Blocked Users Management */}
          {onOpenBlockedUsers && (
            <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBlockedUsers();
                }}
                className="w-full p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0 text-start">
                  <div className="p-2.5 rounded-2xl shrink-0 bg-red-500/10 text-red-600 dark:text-red-400">
                    <UserX className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        {t('title.blockedUsers')}
                      </h4>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                        {blockedCount}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                      {t('desc.blockedUsersSub')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 rtl:rotate-180" />
              </button>
            </div>
          )}

          {/* Request Verification (Hidden when already verified) */}
          {!currentUser?.is_verified && onOpenRequestVerification && (
            <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenRequestVerification();
                }}
                className="w-full p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0 text-start">
                  <div className="p-2.5 rounded-2xl shrink-0 bg-[#0095F6]/10 flex items-center justify-center">
                    <VerifiedBadge size="md" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      Request Verification
                    </h4>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                      Apply for the blue verified badge on your profile
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 rtl:rotate-180" />
              </button>
            </div>
          )}

          {/* Danger Zone / Account Management */}
          <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 space-y-3">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-red-500 dark:text-red-400">
              {t('title.dangerZone')}
            </h4>

            <div className="p-4 rounded-2xl bg-red-500/5 dark:bg-red-950/20 border border-red-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                  {t('title.deleteAccount')}
                </h5>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Permanently delete your profile, messages, calls, and authentication credentials.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(true)}
                className="px-4 py-2 rounded-xl bg-red-600 text-white font-bold text-xs hover:bg-red-700 transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer shadow-xs"
              >
                <Trash2 className="w-4 h-4" />
                <span>{t('title.deleteAccount')}</span>
              </button>
            </div>
          </div>

          {/* Bottom Section: Social Media Handles */}
          {visibleHandles.length > 0 && (
            <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 space-y-2.5">
              <div className="flex items-center gap-2">
                <Share2 className="w-3.5 h-3.5 text-sky-500" />
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                  Social Media Handles
                </h4>
              </div>
              <div className="space-y-2">
                {visibleHandles.map((item) => {
                  const safeUrl = getSafeSocialUrl(item.url);
                  if (safeUrl) {
                    return (
                      <a
                        key={item.id}
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-3 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <SocialHandleLogo iconType={item.iconType} size="md" />
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                              {item.name}
                            </div>
                            {item.handle && (
                              <div className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                                {item.handle}
                              </div>
                            )}
                          </div>
                        </div>
                        <ExternalLink className="w-4 h-4 text-sky-500 shrink-0" />
                      </a>
                    );
                  }
                  return (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex items-center justify-between gap-3 opacity-75"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <SocialHandleLogo iconType={item.iconType} size="md" />
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                            {item.handle ? `${item.handle} · Link coming soon` : 'Link coming soon'}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          </>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-800/30 flex justify-end">
          <button
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer"
          >
            {t('action.done')}
          </button>
        </div>
      </div>

      {/* Delete Account Confirmation Dialog */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in">
          <div className="bg-white dark:bg-neutral-900 border border-red-500/30 w-full max-w-md rounded-3xl shadow-2xl p-6 space-y-5">
            <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
              <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/20">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-extrabold text-base text-neutral-900 dark:text-neutral-100">
                  Permanently Delete Account?
                </h3>
                <p className="text-xs text-neutral-500">This action cannot be undone.</p>
              </div>
            </div>

            <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
              All your personal data — including your profile, messages, contacts, calls, and credentials — will be permanently erased from our servers immediately.
            </p>

            {deleteError && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 font-medium">
                {deleteError}
              </div>
            )}

            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-700 dark:text-neutral-300">
                To confirm, type <span className="text-red-500 font-mono">DELETE</span> below:
              </label>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="Type DELETE"
                className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-sm font-bold text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setDeleteConfirmText('');
                  setDeleteError(null);
                }}
                disabled={isDeleting}
                className="px-4 py-2 rounded-xl bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-bold text-xs hover:bg-neutral-300 dark:hover:bg-neutral-700 transition-colors cursor-pointer"
              >
                {t('action.cancel')}
              </button>

              <button
                type="button"
                onClick={handleConfirmDeleteAccount}
                disabled={deleteConfirmText.trim() !== 'DELETE' || isDeleting}
                className="px-5 py-2 rounded-xl bg-red-600 text-white font-bold text-xs hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center gap-2 cursor-pointer shadow-md"
              >
                {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isDeleting ? 'Deleting...' : 'Permanently Delete My Account'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

