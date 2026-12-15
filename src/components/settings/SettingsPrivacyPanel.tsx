import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Lock,
  Globe,
  MapPin,
  Moon,
  Sun,
  Bell,
  Shield,
  ShieldCheck,
  UserX,
  LifeBuoy,
  HelpCircle,
  Trash2,
  LogOut,
  AlertTriangle,
  Loader2,
  Check,
  Share2,
  ExternalLink,
  Copy,
  Palette,
  UserCog,
  ShieldAlert,
  Fingerprint,
  MonitorSmartphone,
  KeyRound,
  Save,
  Download,
} from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { isCapacitor } from '@/src/lib/platform';
import {
  AccountSecurityState,
  Profile,
  SecurityAlertItem,
  SocialMediaHandleItem,
  VerificationRequestStatus,
} from '@/src/types';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { SocialHandleLogo } from '@/src/components/settings/SocialHandleLogo';
import { DEFAULT_SOCIAL_MEDIA_HANDLES } from '@/src/lib/bannedWordsCheck';
import { getBubbleStyle } from '@/src/lib/chatBubbles';
import { useLanguage } from '@/src/lib/LanguageContext';
import { getCoarseCoordinatesSafe } from '@/src/lib/capacitorPlugins';
import { syncCoarseGpsLocationApi } from '@/src/lib/friendsApi';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { deleteFirebaseAccountDataFs } from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { getAccountSecurityStateApi } from '@/src/lib/securityApi';
import { isSaveLoginInfoEnabled, setSaveLoginInfoEnabled } from '@/src/lib/saveLoginInfo';
import { StepUpConfirmModal } from '@/src/components/settings/StepUpConfirmModal';
import {
  AccountSecuritySubViews,
  AccountSecurityViewId,
} from '@/src/components/settings/AccountSecuritySubViews';

type SettingsSubView =
  | 'menu'
  | 'account_menu'
  | 'security_menu'
  | AccountSecurityViewId
  | 'account_privacy'
  | 'appearance'
  | 'social_handles'
  | 'delete_account'
  | 'logout';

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

interface SettingsPrivacyPanelProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: Profile;
  isPrivate: boolean;
  useMyLocation: boolean;
  onUpdatePrivacySettings?: (payload: { isPrivate?: boolean; useMyLocation?: boolean }) => Promise<any>;
  isDarkMode: boolean;
  onSetTheme: (dark: boolean) => void;
  blockedCount: number;
  verifStatus: VerificationRequestStatus | null;
  onOpenLanguage: () => void;
  onOpenNotifications: () => void;
  onOpenPermissions: () => void;
  onOpenBubblePicker?: () => void;
  onOpenAccountStatus?: () => void;
  onOpenRequestVerification?: () => void;
  onOpenBlockedUsers: () => void;
  onOpenSupportTickets: () => void;
  onOpenHelpCenter: () => void;
  socialMediaHandles?: SocialMediaHandleItem[];
  onRefreshSocialHandles?: () => Promise<void> | void;
  unreadSecurityAlertsCount?: number;
  onSecurityAlertsCountChange?: (count: number) => void;
  onSaveLoginInfoToggleChanged?: () => void;
  isPwaInstalled?: boolean;
  canPromptInstall?: boolean;
  onInstallApp?: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  onSignOut: () => void;
}

export const SettingsPrivacyPanel: React.FC<SettingsPrivacyPanelProps> = ({
  isOpen,
  onClose,
  currentUser,
  isPrivate,
  useMyLocation,
  onUpdatePrivacySettings,
  isDarkMode,
  onSetTheme,
  blockedCount,
  verifStatus,
  onOpenLanguage,
  onOpenNotifications,
  onOpenPermissions,
  onOpenBubblePicker,
  onOpenAccountStatus,
  onOpenRequestVerification,
  onOpenBlockedUsers,
  onOpenSupportTickets,
  onOpenHelpCenter,
  socialMediaHandles,
  onRefreshSocialHandles,
  unreadSecurityAlertsCount = 0,
  onSecurityAlertsCountChange,
  onSaveLoginInfoToggleChanged,
  isPwaInstalled = false,
  canPromptInstall = false,
  onInstallApp,
  onSignOut,
}) => {
  const { currentLanguage, t } = useLanguage();
  const [subView, setSubView] = useState<SettingsSubView>('menu');
  const [savingKey, setSavingKey] = useState<'private' | 'location' | null>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const [copiedHandleId, setCopiedHandleId] = useState<string | null>(null);
  const [showInstallHelpTip, setShowInstallHelpTip] = useState(false);

  // Account & Security state (cached per user so reopening Account/Security is instant)
  const [securityState, setSecurityState] = useState<AccountSecurityState | null>(() => {
    try {
      const raw = sessionStorage.getItem(`lc_sec_state_${currentUser.id}`);
      return raw ? (JSON.parse(raw) as AccountSecurityState) : null;
    } catch {
      return null;
    }
  });
  const [localUnreadAlertsCount, setLocalUnreadAlertsCount] = useState<number>(unreadSecurityAlertsCount);
  const [saveLoginEnabled, setSaveLoginEnabled] = useState<boolean>(() => isSaveLoginInfoEnabled());
  const [pendingSetPasswordToken, setPendingSetPasswordToken] = useState<string | null>(null);
  const [selectedSecurityAlert, setSelectedSecurityAlert] = useState<SecurityAlertItem | null>(null);
  const [stepUpModal, setStepUpModal] = useState<{
    purpose: string;
    title?: string;
    subtitle?: string;
    onSuccess: (token: string, verifiedMethod?: 'google' | 'email') => Promise<void> | void;
  } | null>(null);

  // Delete account state
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setLocalUnreadAlertsCount(unreadSecurityAlertsCount);
  }, [unreadSecurityAlertsCount]);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(`lc_sec_state_${currentUser.id}`);
      setSecurityState(raw ? (JSON.parse(raw) as AccountSecurityState) : null);
    } catch {
      setSecurityState(null);
    }
  }, [currentUser.id]);

  const refreshSecurityState = React.useCallback(async () => {
    try {
      const state = await getAccountSecurityStateApi();
      setSecurityState(state);
      try {
        sessionStorage.setItem(`lc_sec_state_${currentUser.id}`, JSON.stringify(state));
      } catch {}
      setLocalUnreadAlertsCount(state.unreadAlertsCount);
      onSecurityAlertsCountChange?.(state.unreadAlertsCount);
    } catch {}
  }, [currentUser.id, onSecurityAlertsCountChange]);

  const patchSecurityState = React.useCallback(
    (patch: Partial<AccountSecurityState>) => {
      setSecurityState((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        try {
          sessionStorage.setItem(`lc_sec_state_${currentUser.id}`, JSON.stringify(next));
        } catch {}
        return next;
      });
    },
    [currentUser.id]
  );

  const handleConsumeSetPasswordToken = React.useCallback(() => {
    setPendingSetPasswordToken(null);
  }, []);

  const handleUpdateUnreadCount = React.useCallback(
    (count: number) => {
      setLocalUnreadAlertsCount(count);
      onSecurityAlertsCountChange?.(count);
    },
    [onSecurityAlertsCountChange]
  );

  const handleRequestStepUp = React.useCallback(
    (req: {
      purpose: string;
      title?: string;
      subtitle?: string;
      onSuccess: (token: string, verifiedMethod?: 'google' | 'email') => Promise<void> | void;
    }) => {
      setStepUpModal(req);
    },
    []
  );

  useEffect(() => {
    if (!isOpen) return;
    setSaveLoginEnabled(isSaveLoginInfoEnabled());
    void refreshSecurityState();
  }, [isOpen, refreshSecurityState]);

  const handleBack = React.useCallback(() => {
    setPrivacyError(null);
    setDeleteError(null);
    if (subView === 'security_alerts' && selectedSecurityAlert) {
      setSelectedSecurityAlert(null);
      return;
    }
    if (subView === 'account_info' || subView === 'account_password' || subView === 'account_passkeys') {
      setSubView('account_menu');
      return;
    }
    if (
      subView === 'security_alerts' ||
      subView === 'security_devices' ||
      subView === 'security_two_step' ||
      subView === 'security_backup_codes'
    ) {
      setSubView('security_menu');
      return;
    }
    if (subView !== 'menu') {
      setSubView('menu');
    } else {
      onClose();
    }
  }, [onClose, selectedSecurityAlert, subView]);

  // Handle Escape key and Android Capacitor backbutton while panel is open
  useEffect(() => {
    if (!isOpen || stepUpModal || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleBack();
      }
    };
    const onBackButton = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      handleBack();
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('backbutton', onBackButton, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('backbutton', onBackButton, true);
    };
  }, [isOpen, stepUpModal, handleBack]);

  const visibleHandles = (
    socialMediaHandles && socialMediaHandles.length > 0
      ? socialMediaHandles
      : DEFAULT_SOCIAL_MEDIA_HANDLES
  ).filter((item) => item.enabled !== false);

  if (!isOpen) return null;

  const handleSetPrivacyMode = async (nextPrivate: boolean) => {
    if (!onUpdatePrivacySettings || savingKey || nextPrivate === isPrivate) return;
    setPrivacyError(null);
    setSavingKey('private');
    try {
      const res = await onUpdatePrivacySettings({ isPrivate: nextPrivate });
      if (res && res.success === false) {
        setPrivacyError(res.error || 'Failed to update account privacy.');
      }
    } catch (err: any) {
      setPrivacyError(err?.message || 'Failed to update account privacy.');
    } finally {
      setSavingKey(null);
    }
  };

  const handleToggleLocation = async () => {
    if (!onUpdatePrivacySettings || savingKey) return;
    setPrivacyError(null);
    const nextVal = !useMyLocation;
    setSavingKey('location');
    try {
      const res = await onUpdatePrivacySettings({ useMyLocation: nextVal });
      if (res && res.success === false) {
        setPrivacyError(res.error || 'Failed to update location setting.');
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
      setPrivacyError(err?.message || 'Failed to update location setting.');
    } finally {
      setSavingKey(null);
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
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({ userId: currentUser.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete account');
      }

      if (isFirebaseSessionActive(currentUser.id)) {
        await deleteFirebaseAccountDataFs(currentUser.id);
      }

      localStorage.clear();
      onSignOut();
      window.location.href = '/';
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete account. Please try again.');
      setIsDeleting(false);
    }
  };

  const headerTitle =
    subView === 'account_menu'
      ? t('settings.account', 'Account')
      : subView === 'security_menu'
        ? t('settings.security', 'Security')
        : subView === 'account_info'
          ? t('account.info', 'Account information')
          : subView === 'account_password'
            ? securityState?.hasPassword
              ? t('account.password', 'Password')
              : t('account.setPassword', 'Set password')
            : subView === 'account_passkeys'
              ? t('account.passkey', 'Passkey')
              : subView === 'security_alerts'
                ? selectedSecurityAlert
                  ? t('security.alertDetail', 'Security alert')
                  : t('security.alerts', 'Security alerts')
                : subView === 'security_devices'
                  ? t('security.yourDevices', 'Your devices')
                  : subView === 'security_two_step'
                    ? t('security.twoStep', '2-step verification')
                    : subView === 'security_backup_codes'
                      ? t('security.backupCodes', 'Backup codes')
                      : subView === 'account_privacy'
                        ? 'Account Privacy'
                        : subView === 'appearance'
                          ? 'Appearance'
                          : subView === 'social_handles'
                            ? 'Social Media Handles'
                            : subView === 'delete_account'
                              ? 'Delete Account'
                              : subView === 'logout'
                                ? 'Log Out'
                                : 'Settings & Privacy';

  return (
    <div className="flex-1 flex flex-col h-full bg-neutral-50 dark:bg-neutral-950 overflow-hidden animate-in fade-in">
      {/* Header */}
      <header className="p-4 md:p-6 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-3 shadow-xs">
        <button
          type="button"
          onClick={handleBack}
          aria-label="Back"
          className="p-2 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h2 className="text-lg md:text-xl font-extrabold text-neutral-900 dark:text-neutral-100 tracking-tight">
            {headerTitle}
          </h2>
          {subView === 'menu' && (
            <p className="text-xs text-neutral-500 font-medium">
              Select an option below to open and configure
            </p>
          )}
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 md:pb-8">
        <div className="max-w-2xl mx-auto space-y-5">
          {subView === 'menu' && (
            <>
              {/* TOP ROWS: Account & Security (above all existing groups) */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                {/* Top Row 1: Account */}
                <button
                  type="button"
                  onClick={() => setSubView('account_menu')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                      <UserCog className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-sky-600 transition-colors">
                        {t('settings.account', 'Account')}
                      </h5>
                      <p className="text-xs text-neutral-500 truncate">
                        {t('settings.accountSub', 'Account information, password, passkey')}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Top Row 2: Security */}
                <button
                  type="button"
                  onClick={() => setSubView('security_menu')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-amber-600 transition-colors">
                          {t('settings.security', 'Security')}
                        </h5>
                        {localUnreadAlertsCount > 0 && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white">
                            {localUnreadAlertsCount > 99 ? '99+' : localUnreadAlertsCount}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-neutral-500 truncate">
                        {t('settings.securitySub', 'Security alerts, devices, 2-step, backup codes')}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>
              </div>
              {/* Section 1: Privacy & Safety */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                <div className="px-5 py-3.5 bg-neutral-50/70 dark:bg-neutral-800/30">
                  <h4 className="text-xs font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider">
                    Privacy &amp; Safety
                  </h4>
                </div>

                {/* Tab: Account Privacy (Public / Private) */}
                <button
                  type="button"
                  onClick={() => setSubView('account_privacy')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={cn(
                        'p-2.5 rounded-2xl shrink-0',
                        isPrivate
                          ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                          : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      )}
                    >
                      {isPrivate ? <Lock className="w-5 h-5" /> : <Globe className="w-5 h-5" />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                          Account Privacy
                        </h5>
                        <span
                          className={cn(
                            'text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider',
                            isPrivate
                              ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                          )}
                        >
                          {isPrivate ? 'Private' : 'Public'}
                        </span>
                      </div>
                      <p className="text-xs text-neutral-500">
                        Choose Public or Private account and location discovery
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Blocked Accounts */}
                <button
                  type="button"
                  onClick={onOpenBlockedUsers}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 shrink-0">
                      <UserX className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-red-600 transition-colors">
                          {t('title.blockedUsers', 'Blocked Accounts')}
                        </h5>
                        {blockedCount > 0 && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400">
                            {blockedCount}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-neutral-500">
                        Manage and unblock restricted users
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Account Status */}
                {onOpenAccountStatus && (
                  <button
                    type="button"
                    onClick={onOpenAccountStatus}
                    className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="p-2.5 rounded-2xl bg-[#0095F6]/10 text-[#0095F6] shrink-0">
                        <ShieldCheck className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-[#0095F6] transition-colors">
                          {t('title.accountStatus', 'Account Status & Strikes')}
                        </h5>
                        <p className="text-xs text-neutral-500">
                          Strikes, violations history &amp; review requests
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                  </button>
                )}

                {/* Tab: Request Verification */}
                {!currentUser.is_verified && onOpenRequestVerification && (
                  <button
                    type="button"
                    onClick={onOpenRequestVerification}
                    className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="p-2.5 rounded-2xl bg-[#0095F6]/10 flex items-center justify-center shrink-0">
                        <VerifiedBadge size="md" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-[#0095F6] transition-colors">
                            Request Verification
                          </h5>
                          {verifStatus === 'pending' && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                              Pending
                            </span>
                          )}
                          {verifStatus === 'rejected' && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                              Rejected
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-neutral-500">
                          Apply for the blue verified badge
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                  </button>
                )}
              </div>

              {/* Section 2: Preferences & Permissions */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                <div className="px-5 py-3.5 bg-neutral-50/70 dark:bg-neutral-800/30">
                  <h4 className="text-xs font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider">
                    App &amp; Preferences
                  </h4>
                </div>

                {/* Tab: App Language */}
                <button
                  type="button"
                  onClick={onOpenLanguage}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                      <Globe className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                          {t('title.appLanguage', 'App Language')}
                        </h5>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800">
                          {currentLanguage.flag} {currentLanguage.nativeName}
                        </span>
                      </div>
                      <p className="text-xs text-neutral-500">
                        106+ World Languages available
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Appearance */}
                <button
                  type="button"
                  onClick={() => setSubView('appearance')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-500 dark:bg-blue-500/10 dark:text-blue-400 shrink-0">
                      {isDarkMode ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                        {t('title.darkMode', 'Appearance & Theme')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        {isDarkMode ? 'Dark Mode' : 'Light Mode'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Chat Bubble */}
                {onOpenBubblePicker && (
                  <button
                    type="button"
                    onClick={onOpenBubblePicker}
                    className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="p-2.5 rounded-2xl bg-pink-500/10 text-pink-600 dark:text-pink-400 shrink-0">
                        <Palette className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-pink-600 transition-colors">
                          {t('title.chatBubble', 'Chat Bubble')}
                        </h5>
                        <p className="text-xs text-neutral-500">
                          {t(
                            `bubbleStyle.name.${getBubbleStyle(currentUser?.bubble_style).id}`,
                            getBubbleStyle(currentUser?.bubble_style).name
                          )}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                  </button>
                )}

                {/* Tab: Notifications */}
                <button
                  type="button"
                  onClick={onOpenNotifications}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
                      <Bell className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-purple-600 transition-colors">
                        {t('title.notifications', 'Notifications')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        Call ringtones, message sounds &amp; push alerts
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Device Permissions */}
                <button
                  type="button"
                  onClick={onOpenPermissions}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
                      <Shield className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 transition-colors">
                        {t('title.permissions', 'Device Permissions')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        Microphone &amp; Camera switches and live test
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                {/* Tab: Install LiveConnect (only on non-standalone, non-Capacitor web) */}
                {!isCapacitor() && !isPwaInstalled && (
                  <div>
                    <button
                      type="button"
                      onClick={async () => {
                        if (canPromptInstall && onInstallApp) {
                          const result = await onInstallApp();
                          if (result === 'unavailable') {
                            setShowInstallHelpTip(true);
                          }
                        } else {
                          setShowInstallHelpTip((prev) => !prev);
                        }
                      }}
                      className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="p-2.5 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                          <Download className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-sky-600 transition-colors">
                            Install LiveConnect
                          </h5>
                          <p className="text-xs text-neutral-500">
                            {canPromptInstall
                              ? 'Add LiveConnect as a standalone desktop or mobile app'
                              : 'Install as an app from your browser'}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                    </button>
                    {showInstallHelpTip && (
                      <div className="px-6 pb-4 text-xs text-neutral-600 dark:text-neutral-400">
                        To install LiveConnect, select the install icon in your browser&apos;s address bar or open the browser menu and choose &ldquo;Install LiveConnect&rdquo;.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Section 3: Support & Legal */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                <div className="px-5 py-3.5 bg-neutral-50/70 dark:bg-neutral-800/30">
                  <h4 className="text-xs font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider">
                    Support &amp; Help
                  </h4>
                </div>

                <button
                  type="button"
                  onClick={onOpenSupportTickets}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 shrink-0">
                      <LifeBuoy className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-indigo-600 transition-colors">
                        Support Tickets
                      </h5>
                      <p className="text-xs text-neutral-500">
                        Submit problems or feedback and view admin replies
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>

                <button
                  type="button"
                  onClick={onOpenHelpCenter}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-500 shrink-0">
                      <HelpCircle className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                        {t('title.helpCenter', 'Help Center, Privacy Policy & Terms')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        FAQ, privacy policy, terms &amp; contact support
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>
              </div>

              {/* Section 4: Account Actions */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                <div className="px-5 py-3.5 bg-neutral-50/70 dark:bg-neutral-800/30">
                  <h4 className="text-xs font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider">
                    Account Actions
                  </h4>
                </div>

                <button
                  type="button"
                  onClick={() => setSubView('delete_account')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-red-50/50 dark:hover:bg-red-950/20 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 shrink-0">
                      <Trash2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-red-600 dark:text-red-400">
                        {t('title.deleteAccount', 'Delete Account')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        Permanently delete your account and all data
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => setSubView('logout')}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-red-50/50 dark:hover:bg-red-950/20 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 shrink-0">
                      <LogOut className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-red-600 dark:text-red-400">
                        {t('action.logOut', 'Log Out')}
                      </h5>
                      <p className="text-xs text-neutral-500">
                        Sign out of your account on this device
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0" />
                </button>
              </div>

              {/* Section 5 (Bottom): Social Media Handles */}
              <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
                <div className="px-5 py-3.5 bg-neutral-50/70 dark:bg-neutral-800/30">
                  <h4 className="text-xs font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider">
                    Official Channels
                  </h4>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSubView('social_handles');
                    if (onRefreshSocialHandles) void onRefreshSocialHandles();
                  }}
                  className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="p-2.5 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                      <Share2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors">
                        Social Media Handles
                      </h5>
                      <p className="text-xs text-neutral-500 truncate">
                        Instagram, LiveConnect &amp; official links
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="hidden sm:flex items-center -space-x-1.5">
                      {visibleHandles.slice(0, 2).map((h) => (
                        <SocialHandleLogo
                          key={h.id}
                          iconType={h.iconType}
                          size="sm"
                          className="w-7 h-7 rounded-lg ring-2 ring-white dark:ring-neutral-900"
                        />
                      ))}
                    </div>
                    <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </button>
              </div>
            </>
          )}

          {/* SUB-VIEW: ACCOUNT (EXACTLY 3 ITEMS) */}
          {subView === 'account_menu' && (
            <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
              {/* 1. Account information */}
              <button
                type="button"
                onClick={() => setSubView('account_info')}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                    <UserCog className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                      {t('account.info', 'Account information')}
                    </h5>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('account.infoSub', 'Email and phone number')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>

              {/* 2. Password / Set password */}
              <button
                type="button"
                onClick={() => {
                  if (securityState && !securityState.hasPassword) {
                    setStepUpModal({
                      purpose: 'set_password',
                      title: t('security.stepUpTitle', "Confirm it's you"),
                      subtitle: t('account.confirmToSetPassword', 'Confirm your identity to set a password'),
                      onSuccess: (tok) => {
                        setPendingSetPasswordToken(tok);
                        setSubView('account_password');
                      },
                    });
                  } else {
                    setSubView('account_password');
                  }
                }}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 transition-colors">
                      {securityState && !securityState.hasPassword
                        ? t('account.setPassword', 'Set password')
                        : t('account.password', 'Password')}
                    </h5>
                    <p className="text-xs text-neutral-500 truncate">
                      {securityState && !securityState.hasPassword
                        ? t('account.setPasswordSub', 'Add a password for email or username login')
                        : t('account.changePasswordSub', 'Change your account password')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>

              {/* 3. Passkey */}
              <button
                type="button"
                onClick={() => setSubView('account_passkeys')}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 shrink-0">
                    <Fingerprint className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-indigo-600 transition-colors">
                      {t('account.passkey', 'Passkey')}
                    </h5>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('account.passkeySub', 'Sign in with fingerprint, face, or screen lock')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>
            </div>
          )}

          {/* SUB-VIEW: SECURITY (EXACTLY 5 ITEMS) */}
          {subView === 'security_menu' && (
            <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
              {/* 1. Security alerts */}
              <button
                type="button"
                onClick={() => {
                  setSelectedSecurityAlert(null);
                  setSubView('security_alerts');
                }}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-amber-600 transition-colors">
                        {t('security.alerts', 'Security alerts')}
                      </h5>
                      {localUnreadAlertsCount > 0 && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white">
                          {localUnreadAlertsCount > 99 ? '99+' : localUnreadAlertsCount}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('security.alertsSub', 'New logins, password, passkey, and 2-step events')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>

              {/* 2. Your devices */}
              <button
                type="button"
                onClick={() => setSubView('security_devices')}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                    <MonitorSmartphone className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-blue-600 transition-colors">
                      {t('security.yourDevices', 'Your devices')}
                    </h5>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('security.yourDevicesSub', 'Manage active signed-in devices')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>

              {/* 3. 2-step verification */}
              <button
                type="button"
                onClick={() => setSubView('security_two_step')}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 transition-colors">
                        {t('security.twoStep', '2-step verification')}
                      </h5>
                      <span
                        className={cn(
                          'text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider',
                          securityState?.twoStepEnabled
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500'
                        )}
                      >
                        {securityState?.twoStepEnabled ? t('status.on', 'On') : t('status.off', 'Off')}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('security.twoStepSub', 'Protect login with email, password, or authenticator')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>

              {/* 4. Save login info */}
              <div className="w-full p-4 md:px-6 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
                    <Save className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      {t('security.saveLoginInfo', 'Save login info')}
                    </h5>
                    <p className="text-xs text-neutral-500">
                      {t(
                        'security.saveLoginInfoSub',
                        'Remember your account on this device (never saves password)'
                      )}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={saveLoginEnabled}
                  aria-label={t('security.saveLoginInfo', 'Save login info')}
                  onClick={() => {
                    const next = !saveLoginEnabled;
                    setSaveLoginInfoEnabled(next);
                    setSaveLoginEnabled(next);
                    onSaveLoginInfoToggleChanged?.();
                  }}
                  className={cn(
                    'relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200',
                    saveLoginEnabled ? 'bg-blue-600' : 'bg-neutral-300 dark:bg-neutral-700'
                  )}
                >
                  <span
                    className={cn(
                      'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition duration-200',
                      saveLoginEnabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                    )}
                  />
                </button>
              </div>

              {/* 5. Backup codes */}
              <button
                type="button"
                onClick={() => setSubView('security_backup_codes')}
                className="w-full p-4 md:px-6 flex items-center justify-between hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors text-start group cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 group-hover:text-sky-600 transition-colors">
                      {t('security.backupCodes', 'Backup codes')}
                    </h5>
                    <p className="text-xs text-neutral-500 truncate">
                      {t('security.backupCodesSub', 'View remaining codes or generate new recovery codes')}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
              </button>
            </div>
          )}

          {/* DETAIL SUB-VIEWS FOR PARTS A, B, C, D */}
          {(subView === 'account_info' ||
            subView === 'account_password' ||
            subView === 'account_passkeys' ||
            subView === 'security_alerts' ||
            subView === 'security_devices' ||
            subView === 'security_two_step' ||
            subView === 'security_backup_codes') && (
            <AccountSecuritySubViews
              view={subView}
              currentUser={currentUser}
              securityState={securityState}
              pendingSetPasswordToken={pendingSetPasswordToken}
              onConsumeSetPasswordToken={handleConsumeSetPasswordToken}
              onRefreshSecurityState={refreshSecurityState}
              onPatchSecurityState={patchSecurityState}
              onUpdateUnreadCount={handleUpdateUnreadCount}
              onRequestStepUp={handleRequestStepUp}
              onSignOut={onSignOut}
              selectedAlert={selectedSecurityAlert}
              onSelectAlert={setSelectedSecurityAlert}
            />
          )}

          {/* SUB-VIEW 1: ACCOUNT PRIVACY (PUBLIC / PRIVATE + LOCATION) */}
          {subView === 'account_privacy' && (
            <div className="space-y-4">
              {privacyError && (
                <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 font-medium">
                  {privacyError}
                </div>
              )}

              <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
                <div>
                  <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                    Choose Account Visibility
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                    Decide whether anyone can follow you immediately or only people you approve.
                  </p>
                </div>

                {/* Public Option Card */}
                <button
                  type="button"
                  disabled={savingKey === 'private'}
                  onClick={() => handleSetPrivacyMode(false)}
                  className={cn(
                    'w-full p-4 rounded-2xl border text-start flex items-center justify-between gap-3 transition-all cursor-pointer disabled:opacity-60',
                    !isPrivate
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-500/60 ring-1 ring-emerald-500/30'
                      : 'bg-neutral-50 dark:bg-neutral-800/50 border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  )}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={cn(
                        'p-2.5 rounded-2xl shrink-0',
                        !isPrivate
                          ? 'bg-emerald-500 text-white'
                          : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-500'
                      )}
                    >
                      <Globe className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        Public Account
                      </h4>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        Anyone can follow you and view your profile. Switching from Private to Public approves pending follow requests.
                      </p>
                    </div>
                  </div>
                  <div
                    className={cn(
                      'w-6 h-6 rounded-full flex items-center justify-center shrink-0 border',
                      !isPrivate
                        ? 'bg-emerald-500 border-emerald-500 text-white'
                        : 'border-neutral-300 dark:border-neutral-600'
                    )}
                  >
                    {!isPrivate && <Check className="w-3.5 h-3.5" />}
                  </div>
                </button>

                {/* Private Option Card */}
                <button
                  type="button"
                  disabled={savingKey === 'private'}
                  onClick={() => handleSetPrivacyMode(true)}
                  className={cn(
                    'w-full p-4 rounded-2xl border text-start flex items-center justify-between gap-3 transition-all cursor-pointer disabled:opacity-60',
                    isPrivate
                      ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60 ring-1 ring-blue-500/30'
                      : 'bg-neutral-50 dark:bg-neutral-800/50 border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  )}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={cn(
                        'p-2.5 rounded-2xl shrink-0',
                        isPrivate
                          ? 'bg-blue-600 text-white'
                          : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-500'
                      )}
                    >
                      <Lock className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        Private Account
                      </h4>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        Only people you approve can follow you and see your bio, followers, and following lists.
                      </p>
                    </div>
                  </div>
                  <div
                    className={cn(
                      'w-6 h-6 rounded-full flex items-center justify-center shrink-0 border',
                      isPrivate
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-neutral-300 dark:border-neutral-600'
                    )}
                  >
                    {isPrivate && <Check className="w-3.5 h-3.5" />}
                  </div>
                </button>
              </div>

              {/* Location Discovery Toggle Card */}
              <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={cn(
                      'p-2.5 rounded-2xl shrink-0',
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
                      Suggest people near your approximate city/region without storing exact GPS coordinates
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={useMyLocation}
                  disabled={savingKey === 'location'}
                  onClick={handleToggleLocation}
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

          {/* SUB-VIEW 2: APPEARANCE */}
          {subView === 'appearance' && (
            <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-3">
              <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                Choose Theme
              </h3>

              <button
                type="button"
                onClick={() => onSetTheme(false)}
                className={cn(
                  'w-full p-4 rounded-2xl border flex items-center justify-between cursor-pointer transition-all',
                  !isDarkMode
                    ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-500/60'
                    : 'bg-neutral-50 dark:bg-neutral-800/50 border-neutral-200 dark:border-neutral-700'
                )}
              >
                <div className="flex items-center gap-3">
                  <Sun className="w-5 h-5 text-amber-500" />
                  <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    Light Mode
                  </span>
                </div>
                {!isDarkMode && <Check className="w-5 h-5 text-amber-500" />}
              </button>

              <button
                type="button"
                onClick={() => onSetTheme(true)}
                className={cn(
                  'w-full p-4 rounded-2xl border flex items-center justify-between cursor-pointer transition-all',
                  isDarkMode
                    ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60'
                    : 'bg-neutral-50 dark:bg-neutral-800/50 border-neutral-200 dark:border-neutral-700'
                )}
              >
                <div className="flex items-center gap-3">
                  <Moon className="w-5 h-5 text-blue-500" />
                  <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    Dark Mode
                  </span>
                </div>
                {isDarkMode && <Check className="w-5 h-5 text-blue-500" />}
              </button>
            </div>
          )}

          {/* SUB-VIEW 2B: SOCIAL MEDIA HANDLES */}
          {subView === 'social_handles' && (
            <div className="space-y-4">
              <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
                <div>
                  <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                    Connect with LiveConnect
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                    Follow our official social handles for updates, community highlights, and announcements.
                  </p>
                </div>

                {visibleHandles.length === 0 ? (
                  <div className="py-8 text-center text-xs text-neutral-500">
                    No social media handles are configured right now.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleHandles.map((item) => {
                      const safeUrl = getSafeSocialUrl(item.url);
                      const isCopied = copiedHandleId === item.id;
                      return (
                        <div
                          key={item.id}
                          className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <SocialHandleLogo iconType={item.iconType} size="lg" />
                            <div className="min-w-0">
                              <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                                {item.name}
                              </h4>
                              {item.handle && (
                                <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                                  {item.handle}
                                </p>
                              )}
                              {!safeUrl && (
                                <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">
                                  Link not added yet
                                </p>
                              )}
                            </div>
                          </div>

                          {safeUrl && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(safeUrl);
                                    setCopiedHandleId(item.id);
                                    setTimeout(() => setCopiedHandleId(null), 2000);
                                  } catch {}
                                }}
                                className="min-h-[40px] px-3 py-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                                title="Copy link"
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>

                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[40px] px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition-colors"
                              >
                                <span>Open</span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SUB-VIEW 3: DELETE ACCOUNT */}
          {subView === 'delete_account' && (
            <div className="p-6 rounded-3xl bg-white dark:bg-neutral-900 border border-red-200 dark:border-red-900/50 shadow-xs space-y-4">
              <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
                <div className="p-2.5 rounded-2xl bg-red-500/10">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold">Delete Account Permanently?</h3>
                  <p className="text-xs text-neutral-500">This action cannot be undone</p>
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                This will permanently erase your profile, phone number, age, location data, follow requests, messages, and call history.
              </div>

              <div>
                <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                  Type <span className="font-mono text-red-600 dark:text-red-400">DELETE</span> to confirm
                </label>
                <input
                  type="text"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="DELETE"
                  disabled={isDeleting}
                  className="w-full px-4 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-sm text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              {deleteError && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium">{deleteError}</p>
              )}

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setSubView('menu')}
                  disabled={isDeleting}
                  className="flex-1 py-2.5 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 font-bold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteAccount}
                  disabled={isDeleting || deleteConfirmText.trim() !== 'DELETE'}
                  className="flex-1 py-2.5 rounded-2xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Delete Forever</span>
                </button>
              </div>
            </div>
          )}

          {/* SUB-VIEW 4: LOG OUT */}
          {subView === 'logout' && (
            <div className="p-6 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4 text-center">
              <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 mx-auto flex items-center justify-center">
                <LogOut className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                  {t('desc.signOutConfirm', 'Are you sure you want to sign out?')}
                </h3>
                <p className="text-xs text-neutral-500 mt-1">
                  You can sign back in anytime with your Google account.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSubView('menu')}
                  className="py-2.5 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 font-bold text-xs cursor-pointer"
                >
                  {t('action.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="py-2.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs cursor-pointer"
                >
                  {t('action.confirmSignOut', 'Confirm Sign Out')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Step-Up Identity Confirmation Sheet (Part A3) */}
      <StepUpConfirmModal
        isOpen={Boolean(stepUpModal)}
        purpose={stepUpModal?.purpose || '*'}
        expectedEmail={securityState?.email || currentUser.email || null}
        title={stepUpModal?.title}
        subtitle={stepUpModal?.subtitle}
        onClose={() => setStepUpModal(null)}
        onVerified={(stepUpToken, verifiedMethod) => {
          const handler = stepUpModal?.onSuccess;
          setStepUpModal(null);
          if (handler) {
            void handler(stepUpToken, verifiedMethod);
          }
        }}
      />
    </div>
  );
};
