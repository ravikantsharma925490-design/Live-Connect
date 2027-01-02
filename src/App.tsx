import React, { useState, useMemo, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@/src/components/ui/SplashScreen';
import { useAuth } from '@/src/hooks/useAuth';
import { usePresence } from '@/src/hooks/usePresence';
import { useConversations } from '@/src/hooks/useConversations';
import { useCall } from '@/src/hooks/useCall';
import { useCallHistory } from '@/src/hooks/useCallHistory';
import { useSocialRelations } from '@/src/hooks/useSocialRelations';
import { useNotifications } from '@/src/hooks/useNotifications';
import { useFamilies } from '@/src/hooks/useFamilies';
import { useOfficialChat, OFFICIAL_CHAT_ID } from '@/src/hooks/useOfficialChat';
import { AuthPage } from '@/src/components/auth/AuthPage';
import { BottomNav, TabType } from '@/src/components/navigation/BottomNav';
import { SidebarNav } from '@/src/components/navigation/SidebarNav';
import { MobileHeader } from '@/src/components/navigation/MobileHeader';
import { MessagesTab } from '@/src/components/tabs/MessagesTab';
import { SearchTab } from '@/src/components/tabs/SearchTab';
import { CallsTab } from '@/src/components/tabs/CallsTab';
import { ProfileTab } from '@/src/components/tabs/ProfileTab';
import { FamilyTab } from '@/src/components/family/FamilyTab';
import { JoinFamilyModal } from '@/src/components/family/JoinFamilyModal';
import { UserSearchModal } from '@/src/components/chat/UserSearchModal';
import { ForwardMessageModal } from '@/src/components/chat/ForwardMessageModal';
import { IncomingCallModal } from '@/src/components/calls/IncomingCallModal';
import { AudioCallScreen } from '@/src/components/calls/AudioCallScreen';
import { VideoCallScreen } from '@/src/components/calls/VideoCallScreen';
import { CallEndedPanel } from '@/src/components/calls/CallEndedPanel';
import { SupportTicketsModal } from '@/src/components/support/SupportTicketsModal';
import { ProfileModal } from '@/src/components/profile/ProfileModal';
import { QrScannerModal } from '@/src/components/profile/QrScannerModal';
import { RequestVerificationModal } from '@/src/components/profile/RequestVerificationModal';
import { NotificationModal } from '@/src/components/notifications/NotificationModal';
import { LanguageSelectorModal } from '@/src/components/language/LanguageSelectorModal';
import { Toast } from '@/src/components/ui/Toast';
import { PushBanner } from '@/src/components/ui/PushBanner';
import { PwaInstallBanner } from '@/src/components/pwa/PwaInstallBanner';
import { PwaUpdateToast } from '@/src/components/pwa/PwaUpdateToast';
import { usePwaLifecycle } from '@/src/hooks/usePwaLifecycle';
import { OnboardingScreen } from '@/src/components/auth/OnboardingScreen';
import { VerifyEmailLinkScreen } from '@/src/components/auth/VerifyEmailLinkScreen';
import { CompleteProfileModal } from '@/src/components/auth/CompleteProfileModal';
import { AddFriendsScreen } from '@/src/components/friends/AddFriendsScreen';
import { LocationPermissionPromptModal } from '@/src/components/friends/LocationPermissionPromptModal';
import { AppPermissionsPromptModal } from '@/src/components/permissions/AppPermissionsPromptModal';
import {
  checkAllAppPermissions,
  isAppPermissionsPromptDone,
  markAppPermissionsPromptDone,
} from '@/src/lib/appPermissions';
import { BannedScreen } from '@/src/components/auth/BannedScreen';
import { AccountStatusModal } from '@/src/components/moderation/AccountStatusModal';
import { AccountRestoredModal } from '@/src/components/moderation/AccountRestoredModal';
import { ReportUserModal } from '@/src/components/moderation/ReportUserModal';
import { UnderMaintenanceScreen } from '@/src/components/moderation/UnderMaintenanceScreen';
import { WarningsBannerModal } from '@/src/components/moderation/WarningsBannerModal';
import { AppUpdateModal } from '@/src/components/ui/AppUpdateModal';

const AdminRoot = lazy(() =>
  import('@/src/components/admin/AdminRoot').then((m) => ({ default: m.AdminRoot }))
);
const SettingsModal = lazy(() =>
  import('@/src/components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const BlockedUsersModal = lazy(() =>
  import('@/src/components/settings/BlockedUsersModal').then((m) => ({ default: m.BlockedUsersModal }))
);
const MyFriendsModal = lazy(() =>
  import('@/src/components/settings/MyFriendsModal').then((m) => ({ default: m.MyFriendsModal }))
);
const TermsConditions = lazy(() =>
  import('@/src/components/legal/TermsConditions').then((m) => ({ default: m.TermsConditions }))
);
const PrivacyPolicy = lazy(() =>
  import('@/src/components/legal/PrivacyPolicy').then((m) => ({ default: m.PrivacyPolicy }))
);
const LegalModal = lazy(() =>
  import('@/src/components/legal/LegalModal').then((m) => ({ default: m.LegalModal }))
);
const DeleteAccountPage = lazy(() =>
  import('@/src/components/legal/DeleteAccountPage').then((m) => ({ default: m.DeleteAccountPage }))
);
import { applyRuntimeChatThemes } from '@/src/lib/chatThemes';
import { fetchAppConfigSnapshot, AppConfigSnapshot } from '@/src/lib/bannedWordsCheck';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { sendMessageToFirestoreFs } from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { isFamilyMembershipMuted } from '@/src/lib/family/constants';
import { isConversationMuted } from '@/src/lib/conversationState';
import { initAppTheme, applyAppTheme } from '@/src/lib/theme';
import { BubbleStylePickerModal } from '@/src/components/chat/BubbleStylePickerModal';
import { useLanguage } from '@/src/lib/LanguageContext';
import { getSecurityAlertsApi } from '@/src/lib/securityApi';
import {
  PENDING_PROFILE_LINK_STORAGE_KEY,
  fetchResolvedProfileForLink,
  isValidShareProfileId,
  normalizeProfileLinkTarget,
} from '@/src/lib/profileShare';
import { Profile, UserReportSource } from '@/src/types';
import {
  BACK_PRIORITY,
  exitCapacitorApp,
  initBackNavigation,
  useBackHandler,
} from '@/src/lib/backNavigation';

// Ensures the cinematic launch animation plays strictly once on cold app launch
let launchSplashCompleted = false;

export default function App() {
  const isAdminPath =
    typeof window !== 'undefined' &&
    (window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/'));

  if (isAdminPath) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen-safe w-full bg-neutral-950 text-white flex items-center justify-center">
            <div className="w-8 h-8 rounded-full border-2 border-sky-500/30 border-t-sky-400 animate-spin" />
          </div>
        }
      >
        <AdminRoot />
      </Suspense>
    );
  }

  return <LiveConnectApp />;
}

function LiveConnectApp() {
  const {
    user,
    profile,
    loading: authLoading,
    authError,
    setAuthError,
    signInWithGoogle,
    getSignupVerificationStatus,
    precheckSignupDetails,
    sendSignupOtp,
    verifySignupOtp,
    signUpWithEmailOtp,
    checkEmailLinkVerification,
    resendEmailVerificationLink,
    getVerifyLinkCooldownSeconds,
    signInWithEmailOrUsername,
    sendPasswordResetLink,
    signOut,
    needsOnboarding,
    needsEmailLinkVerification,
    pendingVerificationEmail,
    initialLinkSendError,
    onboardingUser,
    profileCheckPending,
    bannedUntilDate,
    suspensionInfo,
    restoredNoticePending,
    acknowledgeRestored,
    completeOnboarding,
    needsCompleteProfile,
    selfMeta,
    completeRequiredProfile,
    updatePrivateDetails,
    updatePrivacyAndFriendSettings,
    updateProfile,
    updateBubbleStyle,
    refreshProfile,
    twoStepChallenge,
    completeTwoStepLogin,
    completeTwoStepGoogleLogin,
    checkTwoStepLinkLogin,
    resendTwoStepLink,
    resendTwoStepOtp,
    clearTwoStepChallenge,
    loginWithPasskey,
    savedLoginHint,
    dismissSavedLoginHint,
    refreshSavedLoginHint,
  } = useAuth();
  const { t } = useLanguage();
  const pwa = usePwaLifecycle();

  const readyUserId =
    !authLoading &&
    !profileCheckPending &&
    user &&
    profile &&
    !needsOnboarding &&
    !needsEmailLinkVerification
      ? user.id
      : undefined;

  const [appConfig, setAppConfig] = useState<AppConfigSnapshot | null>(null);

  const refreshAppConfig = useCallback(async () => {
    const snap = await fetchAppConfigSnapshot(Boolean(readyUserId));
    if (!snap) return;
    if (snap.forceLogout && readyUserId) {
      await signOut();
      return;
    }
    if (snap.chatThemes) {
      applyRuntimeChatThemes(snap.chatThemes);
    }
    setAppConfig(snap);
  }, [readyUserId, signOut]);

  useEffect(() => {
    void refreshAppConfig();
    const timer = setInterval(() => void refreshAppConfig(), 45_000);
    const onFocus = () => void refreshAppConfig();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshAppConfig]);

  // Security Alerts unread counter + instant notice for newly triggered alerts (Part C1)
  const [unreadSecurityAlertsCount, setUnreadSecurityAlertsCount] = useState(0);
  const [securityAlertToast, setSecurityAlertToast] = useState<{ title: string; detail: string } | null>(null);
  const seenSecurityAlertsRef = useRef<Set<string> | null>(null);

  const pollSecurityAlerts = useCallback(async () => {
    if (!readyUserId) {
      setUnreadSecurityAlertsCount(0);
      seenSecurityAlertsRef.current = null;
      return;
    }
    try {
      const res = await getSecurityAlertsApi();
      setUnreadSecurityAlertsCount(res.unreadCount || 0);
      const list = res.alerts || [];
      if (!seenSecurityAlertsRef.current) {
        seenSecurityAlertsRef.current = new Set(list.map((a) => a.id));
        return;
      }
      const newestUnread = list.find((a) => !a.readAt && !seenSecurityAlertsRef.current!.has(a.id));
      for (const a of list) {
        seenSecurityAlertsRef.current.add(a.id);
      }
      if (newestUnread) {
        setSecurityAlertToast({
          title: newestUnread.title,
          detail: newestUnread.detail || 'Review in Settings & Privacy > Security > Security alerts.',
        });
      }
    } catch {}
  }, [readyUserId]);

  useEffect(() => {
    void pollSecurityAlerts();
    if (!readyUserId) return;
    const timer = setInterval(() => void pollSecurityAlerts(), 60_000);
    const onFocus = () => void pollSecurityAlerts();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [pollSecurityAlerts, readyUserId]);

  useEffect(() => {
    if (!securityAlertToast) return;
    const timer = setTimeout(() => setSecurityAlertToast(null), 4500);
    return () => clearTimeout(timer);
  }, [securityAlertToast]);

  useEffect(() => {
    initAppTheme();
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'theme') {
        applyAppTheme(e.newValue === 'dark', false);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const { isUserOnline, getUserLastSeen } = usePresence(readyUserId);

  const activeUserProfile = useMemo<Profile | null>(() => {
    if (profile) return profile;
    if (user) {
      const email = user.email || '';
      const baseName = email.split('@')[0] || 'user';
      return {
        id: user.id,
        username: user.user_metadata?.username || baseName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase(),
        display_name: user.user_metadata?.display_name || user.user_metadata?.full_name || baseName,
        avatar_url: user.user_metadata?.avatar_url || null,
        bio: 'Hey there! I am using LiveConnect.',
        is_online: true,
        last_seen: new Date().toISOString(),
        created_at: user.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    }
    return null;
  }, [profile, user]);

  const readyProfile = readyUserId ? activeUserProfile : null;

  // Social Relations (Follow, Follow-Back, Mutual, Block/Unblock)
  const socialRelations = useSocialRelations(readyProfile);

  // Late-bound conversation mute check so useNotifications suppresses sound/push for muted chats
  const isConvMutedRef = useRef<(conversationId: string) => boolean>(() => false);
  const checkConversationMuted = useCallback(
    (conversationId: string) => isConvMutedRef.current(conversationId),
    []
  );

  // Real-time In-App Notifications (excluding blocked actors & muted conversations)
  const {
    notifications,
    unreadCount: unreadNotificationsCount,
    fetchNotifications,
    markAsRead: markNotificationAsRead,
    markAllAsRead: markAllNotificationsAsRead,
    deleteNotification,
  } = useNotifications(readyUserId, socialRelations.isBlocked, checkConversationMuted);

  const [isNotificationOpen, setIsNotificationOpen] = useState(false);
  const [isGuidelinesOpen, setIsGuidelinesOpen] = useState(false);

  // Automatically refresh profile when a verification approval notification arrives
  const seenVerificationNotifRef = React.useRef<Set<string>>(new Set());
  useEffect(() => {
    const approved = notifications.find(
      (n) => n.type === 'verification_approved' && !seenVerificationNotifRef.current.has(n.id)
    );
    if (approved) {
      seenVerificationNotifRef.current.add(approved.id);
      void refreshProfile({ silent: true });
    }
  }, [notifications, refreshProfile]);

  // Family Groups State & Realtime Hook
  const {
    memberships: familyMemberships,
    invites: familyInvites,
    activeFamilyId,
    setActiveFamilyId,
    familyBadgeCount: rawFamilyBadgeCount,
    loading: familiesLoading,
    refreshFamilies,
    createNewFamily,
    respondInvite: respondFamilyInvite,
    joinByInviteCode,
  } = useFamilies(readyProfile);

  // Detect ?joinFamily=<code> URL invite link parameter
  const [urlJoinFamilyCode, setUrlJoinFamilyCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    return params.get('joinFamily')?.trim() || null;
  });

  // Detect ?profile=<userId> deep-link parameter (persist temporarily in sessionStorage while logged out)
  const [pendingProfileUserId, setPendingProfileUserId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const params = new URLSearchParams(window.location.search);
      const rawFromUrl = params.get('profile')?.trim();
      const fromUrl = normalizeProfileLinkTarget(rawFromUrl);
      if (fromUrl && isValidShareProfileId(fromUrl)) {
        sessionStorage.setItem(PENDING_PROFILE_LINK_STORAGE_KEY, fromUrl);
        return fromUrl;
      }
      if (params.has('profile') && window.history?.replaceState) {
        params.delete('profile');
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.delete('profile');
        window.history.replaceState({}, '', nextUrl.toString());
      }
      const fromSession = sessionStorage.getItem(PENDING_PROFILE_LINK_STORAGE_KEY)?.trim();
      return fromSession || null;
    } catch {
      return null;
    }
  });

  // Active Tab: 1. Messages, 2. Search ID, 3. Calls, 4. Family, 5. Profile
  const [activeTab, setActiveTab] = useState<TabType>('messages');

  const {
    conversations,
    loading: convLoading,
    activeConversationId,
    setActiveConversationId,
    fetchConversations,
    searchUsers,
    startConversation,
    deleteConversation,
    pinConversations,
    muteConversations,
    clearConversations,
    batchDeleteConversations,
    setDisappearingMessages,
    setChatTheme,
  } = useConversations(readyUserId, activeTab, readyProfile);

  isConvMutedRef.current = (conversationId: string) => {
    const conv = conversations.find((c) => c.id === conversationId);
    return isConversationMuted(conv);
  };

  const officialChat = useOfficialChat(readyUserId);

  const {
    incomingCall,
    activeCallState,
    endedCallSummary,
    connectionState,
    callError,
    localStreamVersion,
    remoteStreamVersion,
    hasRemoteVideo,
    remoteAudioLevel,
    localVideoRef,
    remoteVideoRef,
    remoteAudioRef,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    dismissEndedCall,
    toggleMicrophone,
    toggleCamera,
    switchCamera,
    clearCallError,
  } = useCall(readyProfile);

  const {
    history: callHistory,
    loading: historyLoading,
    missedCount: missedCallsCount,
    refetch: refetchCallHistory,
    deleteCall,
    clearAllHistory,
    markHistoryAsViewed,
  } = useCallHistory(readyUserId);

  const handleRefreshMessages = useCallback(async () => {
    await Promise.allSettled([
      fetchConversations(),
      officialChat.refreshOfficialChat(),
      fetchNotifications(),
      refreshAppConfig(),
    ]);
  }, [fetchConversations, officialChat.refreshOfficialChat, fetchNotifications, refreshAppConfig]);

  const handleRefreshProfile = useCallback(async () => {
    await Promise.allSettled([
      refreshProfile({ silent: true }),
      refreshAppConfig(),
      pollSecurityAlerts(),
    ]);
  }, [refreshProfile, refreshAppConfig, pollSecurityAlerts]);

  useEffect(() => {
    if (!readyUserId || typeof window === 'undefined') return;
    const handleOnline = () => {
      void Promise.allSettled([
        fetchConversations(),
        officialChat.refreshOfficialChat(),
        refetchCallHistory(),
        refreshFamilies(),
        fetchNotifications(),
        refreshProfile({ silent: true }),
        refreshAppConfig(),
      ]);
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [
    readyUserId,
    fetchConversations,
    officialChat.refreshOfficialChat,
    refetchCallHistory,
    refreshFamilies,
    fetchNotifications,
    refreshProfile,
    refreshAppConfig,
  ]);

  // Modals state
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [forwardingMessage, setForwardingMessage] = useState<any>(null);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isBlockedModalOpen, setIsBlockedModalOpen] = useState(false);
  const [isAccountStatusOpen, setIsAccountStatusOpen] = useState(false);
  const [isRequestVerificationOpen, setIsRequestVerificationOpen] = useState(false);
  const [isBubblePickerOpen, setIsBubblePickerOpen] = useState(false);
  const [bubbleToast, setBubbleToast] = useState<string | null>(null);
  const [profileLinkToast, setProfileLinkToast] = useState<string | null>(null);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [showAddFriends, setShowAddFriends] = useState(false);
  const [addFriendsInitialRequests, setAddFriendsInitialRequests] = useState(false);
  const [isMyFriendsOpen, setIsMyFriendsOpen] = useState(false);
  const [isAdSupportModalOpen, setIsAdSupportModalOpen] = useState(false);

  useEffect(() => {
    if (!bubbleToast) return;
    const timer = setTimeout(() => setBubbleToast(null), 2600);
    return () => clearTimeout(timer);
  }, [bubbleToast]);

  useEffect(() => {
    if (!profileLinkToast) return;
    const timer = setTimeout(() => setProfileLinkToast(null), 3200);
    return () => clearTimeout(timer);
  }, [profileLinkToast]);

  const [showLocationPrompt, setShowLocationPrompt] = useState(false);
  const [showPermissionsPrompt, setShowPermissionsPrompt] = useState(false);
  const [viewingProfile, setViewingProfile] = useState<Profile | null>(null);
  const [reportingTarget, setReportingTarget] = useState<{
    user: Profile;
    source: UserReportSource;
    conversationId?: string | null;
    reportedMessage?: import('@/src/types').ReportedMessageContext | null;
  } | null>(null);

  // Two-way visibility: exclude blocked peers from conversations, unread badge, search, and calls
  const visibleConversations = useMemo(() => {
    return conversations.filter((c) => !c.other_member?.id || !socialRelations.isBlocked(c.other_member.id));
  }, [conversations, socialRelations.isBlocked]);

  const visibleFriendIds = useMemo(
    () => Array.from(socialRelations.friendsSet).filter((id) => !socialRelations.isBlocked(id)),
    [socialRelations.friendsSet, socialRelations.isBlocked]
  );

  const shareableDmConversations = useMemo(() => {
    return visibleConversations.filter((c) => {
      if (c.id === OFFICIAL_CHAT_ID || c.type === 'group') return false;
      const peerId = c.other_member?.id;
      if (!peerId) return false;
      return peerId === readyProfile?.id || socialRelations.isFriend(peerId);
    });
  }, [visibleConversations, readyProfile?.id, socialRelations.isFriend]);

  useEffect(() => {
    if (!activeConversationId) return;
    if (activeConversationId === OFFICIAL_CHAT_ID) {
      return;
    }
    const activeConv = conversations.find((c) => c.id === activeConversationId);
    if (activeConv?.other_member?.id && socialRelations.isBlocked(activeConv.other_member.id)) {
      setActiveConversationId(null);
    }
  }, [
    activeConversationId,
    conversations,
    socialRelations.isBlocked,
    setActiveConversationId,
  ]);

  const filteredSearchUsers = useCallback(
    async (queryText: string) => {
      const results = await searchUsers(queryText);
      return results.filter((u) => !socialRelations.isBlocked(u.id));
    },
    [searchUsers, socialRelations.isBlocked]
  );

  const safeStartConversation = useCallback(
    async (targetId: string, targetProfile?: Profile) => {
      if (socialRelations.isBlocked(targetId)) return null;
      const isSelfChat = Boolean(readyProfile?.id && targetId === readyProfile.id);
      if (!isSelfChat && !socialRelations.isFriend(targetId)) {
        setProfileLinkToast('Add each other as friends first to chat.');
        return null;
      }
      return startConversation(targetId, targetProfile);
    },
    [startConversation, socialRelations.isBlocked, socialRelations.isFriend, readyProfile?.id]
  );

  const safeStartCall = useCallback(
    (peer: Profile, callType: 'audio' | 'video') => {
      if (peer?.id && socialRelations.isBlocked(peer.id)) return;
      const isSelfCall = Boolean(readyProfile?.id && peer?.id === readyProfile.id);
      if (peer?.id && !isSelfCall && !socialRelations.isFriend(peer.id)) {
        setProfileLinkToast('Add each other as friends first to call.');
        return;
      }
      startCall(peer, callType);
    },
    [startCall, socialRelations.isBlocked, socialRelations.isFriend, readyProfile?.id]
  );

  const stripProfileParamFromUrl = useCallback(() => {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has('profile')) {
      url.searchParams.delete('profile');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const openProfileByUserId = useCallback(
    async (rawTargetId: string) => {
      const targetId = normalizeProfileLinkTarget(rawTargetId);
      stripProfileParamFromUrl();
      if (!targetId || !readyProfile) {
        setProfileLinkToast('Profile not available');
        return;
      }

      if (
        targetId === readyProfile.id ||
        (readyProfile.username && targetId.toLowerCase() === readyProfile.username.toLowerCase())
      ) {
        setIsSearchOpen(false);
        setShowAddFriends(false);
        setIsNotificationOpen(false);
        setViewingProfile(null);
        setIsProfileOpen(true);
        return;
      }

      const resolved = await fetchResolvedProfileForLink(targetId, readyProfile, {
        isBlocked: socialRelations.isBlocked,
      });

      if (!resolved.available || !resolved.profile) {
        setProfileLinkToast('Profile not available');
        return;
      }

      setIsSearchOpen(false);
      setShowAddFriends(false);
      setIsNotificationOpen(false);
      setViewingProfile(resolved.profile);
      setIsProfileOpen(true);
    },
    [readyProfile, socialRelations.isBlocked, stripProfileParamFromUrl]
  );

  useEffect(() => {
    if (!readyProfile || needsCompleteProfile) return;
    let storedId: string | null = null;
    try {
      storedId = sessionStorage.getItem(PENDING_PROFILE_LINK_STORAGE_KEY)?.trim() || null;
    } catch {}
    const targetId = pendingProfileUserId || storedId;
    if (!targetId) return;

    setPendingProfileUserId(null);
    try {
      sessionStorage.removeItem(PENDING_PROFILE_LINK_STORAGE_KEY);
    } catch {}
    stripProfileParamFromUrl();
    void openProfileByUserId(targetId);
  }, [
    readyProfile,
    needsCompleteProfile,
    pendingProfileUserId,
    openProfileByUserId,
    stripProfileParamFromUrl,
  ]);

  // Calculate total unread messages count (active open chat messages are only excluded if currently viewing messages tab)
  const totalUnreadCount = useMemo(() => {
    const dmUnread = visibleConversations.reduce((acc, c) => {
      const isActivelyViewingThisChat =
        typeof document !== 'undefined' &&
        !document.hidden &&
        activeTab === 'messages' &&
        c.id === activeConversationId;

      if (isActivelyViewingThisChat) return acc;
      return acc + (c.unread_count || 0);
    }, 0);

    const isActivelyViewingOfficial =
      typeof document !== 'undefined' &&
      !document.hidden &&
      activeTab === 'messages' &&
      activeConversationId === OFFICIAL_CHAT_ID;

    const officialUnread =
      officialChat.isVisible && !isActivelyViewingOfficial ? officialChat.unreadCount : 0;

    return dmUnread + officialUnread;
  }, [
    visibleConversations,
    activeConversationId,
    activeTab,
    officialChat.isVisible,
    officialChat.unreadCount,
  ]);

  const adjustedFamilyBadgeCount = useMemo(() => {
    if (!activeFamilyId || activeTab !== 'family') return rawFamilyBadgeCount;
    const isHidden = typeof document !== 'undefined' && document.hidden;
    if (isHidden) return rawFamilyBadgeCount;
    const openMem = familyMemberships.find((m) => m.familyId === activeFamilyId);
    if (!openMem || openMem.status !== 'active' || isFamilyMembershipMuted(openMem)) {
      return rawFamilyBadgeCount;
    }
    return Math.max(0, rawFamilyBadgeCount - (openMem.unreadCount || 0));
  }, [rawFamilyBadgeCount, activeFamilyId, activeTab, familyMemberships]);

  const handleShareInviteToDm = useCallback(
    async (conversationId: string, inviteText: string) => {
      if (!readyProfile) return;
      const targetConv = visibleConversations.find((c) => c.id === conversationId);
      if (!targetConv || !targetConv.other_member?.id) {
        throw new Error('Conversation not found.');
      }
      const peer = targetConv.other_member;
      const isSelfChat = peer.id === readyProfile.id;

      const sendViaBackend = async () => {
        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/messages/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            message: {
              id: `fshare-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              conversation_id: targetConv.id,
              sender_id: readyProfile.id,
              content: inviteText,
              created_at: new Date().toISOString(),
            },
            recipientId: peer.id,
            senderProfile: readyProfile,
            recipientProfile: peer,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || 'Could not share invite link.');
        }
      };

      if (isFirebaseSessionActive(readyProfile.id)) {
        let shouldFallbackToBackend = false;
        try {
          await sendMessageToFirestoreFs({
            conversationId: targetConv.id,
            content: inviteText,
            senderProfile: readyProfile,
            receiverId: peer.id,
            receiverProfile: peer,
          });
        } catch (err: any) {
          const msg = String(err?.message || '');
          if (!isSelfChat && msg.toLowerCase().includes('friend')) {
            try {
              const authHeaders = await getAuthHeaders();
              const statusRes = await fetch('/api/relations/status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({
                  userId: readyProfile.id,
                  targetUserId: peer.id,
                }),
              });
              if (statusRes.ok) {
                const statusData = await statusRes.json().catch(() => null);
                if (statusData?.isFriend && !statusData?.isBlocked) {
                  shouldFallbackToBackend = true;
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('liveconnect:friend-accepted', { detail: { userId: peer.id } })
                    );
                  }
                }
              }
            } catch {
              // ignore status lookup failure and rethrow original error
            }
          }
          if (!shouldFallbackToBackend) {
            throw err;
          }
          await sendViaBackend();
        }
      } else {
        await sendViaBackend();
      }
      fetchConversations();
    },
    [readyProfile, visibleConversations, fetchConversations]
  );

  // Sync browser path & PWA shortcut query (?tab=) for routing consistency
  const resolveTabFromPath = useCallback(
    (path: string): TabType | null => {
      if (path === '/app/messages') return 'messages';
      if (path === '/app/search') return 'search';
      if (path === '/app/calls' || path === '/app/call-history') return 'calls';
      if (path === '/app/family') return 'family';
      if (path === '/app/profile' || path.startsWith('/app/help') || path === '/app/subscription') {
        return 'profile';
      }
      if (path === '/app' || path === '/' || path === '') return 'messages';
      return null;
    },
    []
  );

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const path = window.location.pathname;
      const tabParam = new URLSearchParams(window.location.search).get('tab');

      if (tabParam === 'messages') {
        setActiveTab('messages');
      } else if (tabParam === 'search') {
        setActiveTab('search');
      } else if (tabParam === 'calls') {
        setActiveTab('calls');
        markHistoryAsViewed();
      } else if (tabParam === 'family') {
        setActiveTab('family');
      } else if (tabParam === 'profile') {
        setActiveTab('profile');
      } else {
        const resolved = resolveTabFromPath(path);
        if (resolved) {
          setActiveTab(resolved);
          if (resolved === 'calls') {
            markHistoryAsViewed();
          }
        }
      }
    }
  }, [markHistoryAsViewed, resolveTabFromPath]);

  const handleTabChange = (tab: TabType) => {
    const nextTab = tab === 'call-history' ? 'calls' : tab;
    setActiveTab(nextTab);
    if (nextTab === 'calls') {
      markHistoryAsViewed();
    }
    if (typeof window !== 'undefined' && window.history?.pushState) {
      const targetRoute = nextTab === 'messages' ? '/app' : `/app/${nextTab}`;
      if (window.location.pathname !== targetRoute) {
        window.history.pushState({ __lcTab: nextTab }, '', targetRoute);
      }
    }
  };

  // Unified Back Button / Gesture State (Android APK @capacitor/app + Web popstate + Escape)
  const [exitAppToast, setExitAppToast] = useState(false);
  const lastRootBackAtRef = useRef(0);

  useEffect(() => {
    if (!exitAppToast) return;
    const timer = setTimeout(() => setExitAppToast(false), 2000);
    return () => clearTimeout(timer);
  }, [exitAppToast]);

  useEffect(() => {
    initBackNavigation({
      onRootBack: () => {
        const now = Date.now();
        if (now - lastRootBackAtRef.current < 2000) {
          setExitAppToast(false);
          void exitCapacitorApp();
        } else {
          lastRootBackAtRef.current = now;
          setExitAppToast(true);
        }
      },
      onUrlPopState: (pathname) => {
        const resolved = resolveTabFromPath(pathname);
        if (resolved) {
          setActiveTab(resolved);
          if (resolved === 'calls') {
            markHistoryAsViewed();
          }
        }
      },
    });
  }, [resolveTabFromPath, markHistoryAsViewed]);

  // Keep active calls & incoming call screens protected from accidental Back exit
  useBackHandler(
    Boolean(activeCallState || incomingCall),
    () => {
      if (incomingCall && !activeCallState) {
        return true;
      }
      return true;
    },
    BACK_PRIORITY.CALL_GUARD,
    { syncHistory: false }
  );

  // Guard mandatory moderation warnings banner from accidental dismissal
  useBackHandler(
    Boolean(appConfig?.unreadWarnings && appConfig.unreadWarnings.length > 0),
    () => true,
    BACK_PRIORITY.CRITICAL_MODAL,
    { syncHistory: false }
  );

  // Standalone public legal pages (/terms, /privacy, /delete-account) with reload-free SPA navigation
  const [currentPathname, setCurrentPathname] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const navigateToPath = useCallback((nextPath: string) => {
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== nextPath) {
        window.history.pushState({}, '', nextPath);
      }
      setCurrentPathname(nextPath);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => setCurrentPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const isStandaloneLegalPath =
    currentPathname === '/terms' ||
    currentPathname === '/privacy' ||
    currentPathname === '/delete-account' ||
    currentPathname === '/app/help/delete-account' ||
    ((!user || (!profile && !needsOnboarding)) &&
      (currentPathname === '/app/help/terms' || currentPathname === '/app/help/privacy'));

  useBackHandler(
    isStandaloneLegalPath,
    () => {
      navigateToPath('/');
    },
    BACK_PRIORITY.PANEL,
    { syncHistory: false }
  );

  // Top-level app modals & sub-screens controlled in App.tsx
  useBackHandler(
    Boolean(reportingTarget),
    () => setReportingTarget(null),
    BACK_PRIORITY.NESTED_MODAL
  );
  useBackHandler(
    isRequestVerificationOpen,
    () => setIsRequestVerificationOpen(false),
    BACK_PRIORITY.NESTED_MODAL
  );
  useBackHandler(
    isAccountStatusOpen,
    () => setIsAccountStatusOpen(false),
    BACK_PRIORITY.NESTED_MODAL
  );
  useBackHandler(
    isQrScannerOpen,
    () => setIsQrScannerOpen(false),
    BACK_PRIORITY.NESTED_MODAL
  );
  useBackHandler(
    isAdSupportModalOpen,
    () => setIsAdSupportModalOpen(false),
    BACK_PRIORITY.NESTED_MODAL
  );
  useBackHandler(
    Boolean(forwardingMessage),
    () => setForwardingMessage(null),
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    isSearchOpen,
    () => setIsSearchOpen(false),
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    isNotificationOpen,
    () => setIsNotificationOpen(false),
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    isGuidelinesOpen,
    () => setIsGuidelinesOpen(false),
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    isSettingsOpen && !isBlockedModalOpen && !isAccountStatusOpen && !isRequestVerificationOpen && !isBubblePickerOpen,
    () => setIsSettingsOpen(false),
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    showPermissionsPrompt,
    () => {
      setShowPermissionsPrompt(false);
      markAppPermissionsPromptDone(readyProfile?.id);
    },
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    showLocationPrompt && !showPermissionsPrompt,
    () => {
      setShowLocationPrompt(false);
      if (readyProfile?.id && typeof window !== 'undefined') {
        localStorage.setItem(`liveconnect_loc_prompt_done_${readyProfile.id}`, '1');
      }
    },
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    Boolean(!activeCallState && endedCallSummary && !isSettingsOpen && !isBlockedModalOpen && !isAccountStatusOpen),
    dismissEndedCall,
    BACK_PRIORITY.MODAL
  );

  // Open chat / family room back navigation
  useBackHandler(
    Boolean(readyProfile) && activeTab === 'messages' && Boolean(activeConversationId),
    () => setActiveConversationId(null),
    BACK_PRIORITY.CHAT_VIEW
  );
  useBackHandler(
    Boolean(readyProfile) && activeTab === 'family' && Boolean(activeFamilyId),
    () => setActiveFamilyId(null),
    BACK_PRIORITY.CHAT_VIEW
  );

  // Non-home tab -> Messages tab (native Android / fallback without creating duplicate browser entries)
  useBackHandler(
    Boolean(readyProfile) && activeTab !== 'messages',
    () => handleTabChange('messages'),
    BACK_PRIORITY.TAB,
    { syncHistory: false }
  );

  // Prompt coarse location once per user after profile completion if enabled (only after main permissions prompt)
  useEffect(() => {
    if (!readyProfile?.id || !selfMeta?.profileCompleted || !selfMeta?.useMyLocation || showPermissionsPrompt) {
      setShowLocationPrompt(false);
      return;
    }
    if (typeof window === 'undefined') return;
    if (!isAppPermissionsPromptDone(readyProfile.id)) return;
    const key = `liveconnect_loc_prompt_done_${readyProfile.id}`;
    if (!localStorage.getItem(key)) {
      setShowLocationPrompt(true);
    }
  }, [readyProfile?.id, selfMeta?.profileCompleted, selfMeta?.useMyLocation, showPermissionsPrompt]);

  // Splash screen state: Web 1650ms + 320ms exit, Android native 1050ms + 300ms exit (after native launch screen)
  const [minSplashDone, setMinSplashDone] = useState(() => launchSplashCompleted);
  const [splashExiting, setSplashExiting] = useState(false);
  const [splashMounted, setSplashMounted] = useState(() => !launchSplashCompleted);

  // First-launch / post-login unified App Permissions prompt (Allow on top, Deny below)
  useEffect(() => {
    if (!readyProfile?.id || !selfMeta?.profileCompleted || splashMounted) {
      return;
    }
    if (isAppPermissionsPromptDone(readyProfile.id)) {
      return;
    }
    let cancelled = false;
    void checkAllAppPermissions().then((status) => {
      if (cancelled) return;
      const needsPrompt = Object.values(status).some((s) => s === 'prompt');
      if (needsPrompt) {
        setShowPermissionsPrompt(true);
      } else {
        markAppPermissionsPromptDone(readyProfile.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [readyProfile?.id, selfMeta?.profileCompleted, splashMounted]);

  useEffect(() => {
    if (launchSplashCompleted) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    let isNative = false;
    try {
      isNative = Capacitor.isNativePlatform();
    } catch {
      isNative = false;
    }
    const timer = setTimeout(() => {
      setMinSplashDone(true);
    }, prefersReduced ? 400 : isNative ? 1050 : 1650);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!splashMounted) return;
    if (minSplashDone && !authLoading && !profileCheckPending) {
      setSplashExiting(true);
    }
  }, [minSplashDone, authLoading, profileCheckPending, splashMounted]);

  useEffect(() => {
    if (!splashExiting) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    let isNative = false;
    try {
      isNative = Capacitor.isNativePlatform();
    } catch {
      isNative = false;
    }
    const unmountTimer = setTimeout(() => {
      launchSplashCompleted = true;
      setSplashMounted(false);
    }, prefersReduced ? 150 : isNative ? 300 : 320);
    return () => clearTimeout(unmountTimer);
  }, [splashExiting]);

  const renderContent = () => {
    if (authLoading || profileCheckPending) {
      if (splashMounted) return null;
      return (
        <div className="min-h-screen-safe w-full bg-neutral-950 text-white flex items-center justify-center">
          <div className="w-8 h-8 rounded-full border-2 border-sky-500/30 border-t-sky-400 animate-spin" />
        </div>
      );
    }

    if (suspensionInfo || (bannedUntilDate && new Date(bannedUntilDate).getTime() > Date.now())) {
      return (
        <BannedScreen
          status={suspensionInfo?.status || 'suspended'}
          bannedUntil={suspensionInfo?.banUntil || bannedUntilDate}
          banReason={suspensionInfo?.banReason}
          ruleLabel={suspensionInfo?.ruleLabel}
          scheduledDeletionAt={suspensionInfo?.scheduledDeletionAt}
          strikeCount={suspensionInfo?.strikeCount}
          appealToken={suspensionInfo?.appealToken}
          onSignOut={signOut}
        />
      );
    }

  // Public standalone view of Terms, Privacy & Delete Account Policy
  if (typeof window !== 'undefined') {
    const legalFallback = (
      <div className="h-screen-safe w-screen bg-neutral-950 text-white flex items-center justify-center">
        <div className="w-7 h-7 rounded-full border-2 border-sky-500/30 border-t-sky-400 animate-spin" />
      </div>
    );
    if (currentPathname === '/app/help/delete-account' || currentPathname === '/delete-account') {
      return (
        <div className="h-screen-safe w-screen bg-neutral-950 text-white overflow-hidden">
          <Suspense fallback={legalFallback}>
            <DeleteAccountPage onBack={() => navigateToPath('/')} />
          </Suspense>
        </div>
      );
    }
    if (currentPathname === '/terms') {
      return (
        <div className="h-screen-safe w-screen bg-neutral-950 text-white overflow-hidden">
          <Suspense fallback={legalFallback}>
            <TermsConditions onBack={() => navigateToPath('/')} />
          </Suspense>
        </div>
      );
    }
    if (currentPathname === '/privacy') {
      return (
        <div className="h-screen-safe w-screen bg-neutral-950 text-white overflow-hidden">
          <Suspense fallback={legalFallback}>
            <PrivacyPolicy onBack={() => navigateToPath('/')} />
          </Suspense>
        </div>
      );
    }
  }

  // Maintenance mode gate for non-admin users
  const isStaffMember =
    (appConfig?.adminRole && appConfig.adminRole !== 'none') ||
    (profile?.admin_role && profile.admin_role !== 'none') ||
    (user?.admin_role && user.admin_role !== 'none');

  if (appConfig?.maintenanceMode && !isStaffMember) {
    return (
      <UnderMaintenanceScreen
        message={appConfig.maintenanceMessage}
        onRetry={refreshAppConfig}
        onSignOut={user ? signOut : undefined}
      />
    );
  }

  if (user && needsEmailLinkVerification) {
    return (
      <VerifyEmailLinkScreen
        email={pendingVerificationEmail || user.email || ''}
        initialCooldownSeconds={getVerifyLinkCooldownSeconds(user.id)}
        initialError={initialLinkSendError}
        onCheckVerified={checkEmailLinkVerification}
        onResendLink={resendEmailVerificationLink}
        onSignOut={signOut}
      />
    );
  }

  // Unauthenticated view (Support public standalone view of Terms & Privacy for App Store / Play Store Review)
  if (!user || (!profile && !needsOnboarding)) {
    if (typeof window !== 'undefined') {
      const legalFallback = (
        <div className="h-screen-safe w-screen bg-neutral-950 text-white flex items-center justify-center">
          <div className="w-7 h-7 rounded-full border-2 border-sky-500/30 border-t-sky-400 animate-spin" />
        </div>
      );
      if (currentPathname === '/app/help/terms' || currentPathname === '/terms') {
        return (
          <div className="h-screen-safe w-screen bg-neutral-950 text-white overflow-hidden">
            <Suspense fallback={legalFallback}>
              <TermsConditions onBack={() => navigateToPath('/')} />
            </Suspense>
          </div>
        );
      }
      if (currentPathname === '/app/help/privacy' || currentPathname === '/privacy') {
        return (
          <div className="h-screen-safe w-screen bg-neutral-950 text-white overflow-hidden">
            <Suspense fallback={legalFallback}>
              <PrivacyPolicy onBack={() => navigateToPath('/')} />
            </Suspense>
          </div>
        );
      }
    }

    return (
      <>
        <AuthPage
          onGoogleSignIn={signInWithGoogle}
          onEmailOrUsernameLogin={signInWithEmailOrUsername}
          onGetSignupVerificationStatus={getSignupVerificationStatus}
          onPrecheckSignupDetails={precheckSignupDetails}
          onSendSignupOtp={sendSignupOtp}
          onVerifySignupOtp={verifySignupOtp}
          onSignUpWithEmailOtp={signUpWithEmailOtp}
          onSendPasswordResetLink={sendPasswordResetLink}
          onPasskeySignIn={loginWithPasskey}
          twoStepChallenge={twoStepChallenge}
          onVerifyTwoStep={completeTwoStepLogin}
          onVerifyTwoStepGoogle={completeTwoStepGoogleLogin}
          onCheckTwoStepLink={checkTwoStepLinkLogin}
          onResendTwoStepLink={resendTwoStepLink}
          onResendTwoStepOtp={resendTwoStepOtp}
          onCancelTwoStep={clearTwoStepChallenge}
          savedLoginHint={savedLoginHint}
          onDismissSavedLoginHint={dismissSavedLoginHint}
          canPromptInstall={pwa.canPromptInstall}
          onInstallApp={pwa.promptInstall}
          authError={authError}
          clearError={() => setAuthError(null)}
        />
        <LanguageSelectorModal />
        {callError && (
          <Toast
            title="Notice"
            message={callError}
            type="error"
            onClose={clearCallError}
          />
        )}
      </>
    );
  }

  // Onboarding view for brand-new users (Google OAuth / missing profile)
  if (needsOnboarding && (onboardingUser || user)) {
    const activeUser = onboardingUser || user;
    const prefillName =
      activeUser?.user_metadata?.full_name ||
      activeUser?.user_metadata?.name ||
      activeUser?.user_metadata?.display_name ||
      activeUser?.email?.split('@')[0] ||
      '';
    const prefillAvatar =
      activeUser?.user_metadata?.avatar_url ||
      activeUser?.user_metadata?.picture ||
      '';
    const prefillEmail = activeUser?.email || '';

    return (
      <OnboardingScreen
        prefillName={prefillName}
        prefillAvatar={prefillAvatar}
        prefillEmail={prefillEmail}
        onComplete={completeOnboarding}
      />
    );
  }

  // One-time Complete Your Profile gate for existing users missing required phone/age
  if (needsCompleteProfile && profile) {
    return (
      <CompleteProfileModal
        isOpen={true}
        defaultCountry={profile.country}
        onComplete={completeRequiredProfile}
        onSignOut={signOut}
      />
    );
  }

  const effectiveAdminRole =
    appConfig?.adminRole && appConfig.adminRole !== 'none'
      ? appConfig.adminRole
      : profile?.admin_role && profile.admin_role !== 'none'
        ? profile.admin_role
        : user?.admin_role || 'none';
  const canManageOfficialChat =
    effectiveAdminRole === 'super_admin' ||
    (effectiveAdminRole === 'moderator' && Boolean(appConfig?.officialChatModeratorsEnabled));
  const isAdminStaff =
    Boolean(appConfig?.isAdminStaff) ||
    effectiveAdminRole === 'super_admin' ||
    effectiveAdminRole === 'moderator' ||
    effectiveAdminRole === 'support';

  const isCallActive = Boolean(activeCallState || incomingCall);
  const hideBottomChrome =
    isCallActive ||
    (activeTab === 'messages' && Boolean(activeConversationId)) ||
    (activeTab === 'family' && Boolean(activeFamilyId));

  return (
    <div className="h-screen-safe w-screen flex flex-col md:flex-row bg-neutral-100 dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 overflow-hidden font-sans">
      {/* 1. Desktop Left Navigation Rail */}
      <SidebarNav
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        currentUser={profile}
        unreadCount={totalUnreadCount}
        missedCallsCount={missedCallsCount}
        familyBadgeCount={adjustedFamilyBadgeCount}
        unreadNotificationsCount={unreadNotificationsCount}
        onOpenNotifications={() => setIsNotificationOpen(true)}
        onSignOut={signOut}
      />

      {/* 2. Main Tab View Area */}
      <main
        className={`flex-1 flex flex-col min-h-0 min-w-0 h-full overflow-hidden relative ${
          !hideBottomChrome ? 'pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:pb-0' : ''
        }`}
      >
        <MobileHeader
          unreadNotificationsCount={unreadNotificationsCount}
          onOpenNotifications={() => setIsNotificationOpen(true)}
          hide={hideBottomChrome}
        />

        {/* Tab 1: Messages (💬) */}
        {activeTab === 'messages' && (
          <MessagesTab
            conversations={visibleConversations}
            activeConversationId={activeConversationId}
            loading={convLoading}
            currentUser={profile}
            onRefresh={handleRefreshMessages}
            officialChat={{
              messages: officialChat.messages,
              lastMessage: officialChat.lastMessage,
              unreadCount: officialChat.unreadCount,
              isVisible: officialChat.isVisible,
              loading: officialChat.loading,
              canManageOfficialChat,
              onMarkAsRead: officialChat.markAsRead,
              onDeleteMessageForMe: officialChat.deleteMessageForMe,
              onClearChatForMe: officialChat.clearChatForMe,
              onRefresh: officialChat.refreshOfficialChat,
            }}
            onSelectConversation={(id) => setActiveConversationId(id)}
            onOpenSearch={() => setIsSearchOpen(true)}
            onOpenAddFriends={() => {
              setAddFriendsInitialRequests(false);
              setShowAddFriends(true);
            }}
            onOpenFriendRequests={() => {
              setAddFriendsInitialRequests(true);
              setShowAddFriends(true);
            }}
            incomingRequestsCount={socialRelations.incomingRequestsCount}
            onOpenForwardModal={(m) => setForwardingMessage(m)}
            onStartCall={safeStartCall}
            onOpenProfileView={(p) => {
              setViewingProfile(p);
              setIsProfileOpen(true);
            }}
            onDeleteConversation={deleteConversation}
            onPinConversations={pinConversations}
            onMuteConversations={muteConversations}
            onClearConversations={clearConversations}
            onBatchDeleteConversations={batchDeleteConversations}
            onBlockUser={socialRelations.blockUser}
            onSetDisappearing={setDisappearingMessages}
            onSetChatTheme={setChatTheme}
            isUserOnline={isUserOnline}
            getUserLastSeen={getUserLastSeen}
            getRelationStatus={socialRelations.getRelationStatus}
            onUnblock={socialRelations.unblockUser}
            onSendFriendRequest={socialRelations.sendFriendRequest}
            onCancelFriendRequest={socialRelations.cancelFriendRequest}
            onRespondFriendRequest={socialRelations.respondFriendRequest}
            onRemoveFriend={socialRelations.removeFriend}
            onOpenBubblePicker={() => setIsBubblePickerOpen(true)}
            onReportUser={(peer, conversationId, reportedMessage) => {
              setReportingTarget({
                user: peer,
                source: 'chat',
                conversationId,
                reportedMessage: reportedMessage || null,
              });
            }}
          />
        )}

        {/* Tab 2: Search ID / Find Users (🔎) */}
        {activeTab === 'search' && (
          <SearchTab
            currentUser={profile}
            onSearchUsers={filteredSearchUsers}
            onStartChat={async (targetId, targetProfile) => {
              setActiveTab('messages');
              const convId = await safeStartConversation(targetId, targetProfile);
              if (convId) {
                setActiveConversationId(convId);
              }
            }}
            onStartCall={safeStartCall}
            onViewProfile={(p) => {
              setViewingProfile(p);
              setIsProfileOpen(true);
            }}
            isUserOnline={isUserOnline}
            getRelationStatus={socialRelations.getRelationStatus}
            onSendFriendRequest={socialRelations.sendFriendRequest}
            onCancelFriendRequest={socialRelations.cancelFriendRequest}
            onRespondFriendRequest={socialRelations.respondFriendRequest}
            onRemoveFriend={socialRelations.removeFriend}
            onReportUser={(peer) => {
              setReportingTarget({ user: peer, source: 'search' });
            }}
            onOpenQrScanner={() => setIsQrScannerOpen(true)}
          />
        )}

        {/* Tab 3: Unified Calls & Call History (📞 / 🕘) */}
        {(activeTab === 'calls' || (activeTab as any) === 'call-history') && (
          <CallsTab
            currentUser={profile}
            conversations={visibleConversations}
            onStartCall={safeStartCall}
            onOpenProfileView={(p) => {
              setViewingProfile(p);
              setIsProfileOpen(true);
            }}
            isUserOnline={isUserOnline}
            onOpenSearchModal={() => setIsSearchOpen(true)}
            isBlocked={socialRelations.isBlocked}
            history={callHistory}
            historyLoading={historyLoading}
            onRefreshHistory={refetchCallHistory}
            onDeleteCall={deleteCall}
            onClearAllHistory={clearAllHistory}
            onMarkHistoryAsViewed={markHistoryAsViewed}
            missedCallsCount={missedCallsCount}
            onReportUser={(peer) => {
              setReportingTarget({ user: peer, source: 'call' });
            }}
            onStartChat={async (targetId, targetProfile) => {
              setActiveTab('messages');
              const convId = await safeStartConversation(targetId, targetProfile);
              if (convId) {
                setActiveConversationId(convId);
              }
            }}
          />
        )}

        {/* Tab 4: Family Groups (👨‍👩‍👧‍👦) */}
        {activeTab === 'family' && (
          <FamilyTab
            currentUser={profile}
            memberships={familyMemberships}
            invites={familyInvites}
            activeFamilyId={activeFamilyId}
            loading={familiesLoading}
            dmConversations={shareableDmConversations}
            onSelectFamily={(fid) => setActiveFamilyId(fid)}
            onCreateFamily={createNewFamily}
            onRespondInvite={respondFamilyInvite}
            onJoinByCode={joinByInviteCode}
            onSearchUsers={filteredSearchUsers}
            onShareInviteToDm={handleShareInviteToDm}
            onRefreshFamilies={refreshFamilies}
            onOpenBubblePicker={() => setIsBubblePickerOpen(true)}
          />
        )}

        {/* Tab 5: Profile (👤) */}
        {activeTab === 'profile' && (
          <ProfileTab
            currentUser={profile}
            blockedUserIds={socialRelations.blockedByMeSet}
            onUnblockUser={socialRelations.unblockUser}
            onEditProfile={() => {
              setViewingProfile(null);
              setIsProfileOpen(true);
            }}
            onOpenSettingsModal={() => setIsSettingsOpen(true)}
            onOpenAccountStatus={() => setIsAccountStatusOpen(true)}
            onOpenRequestVerification={() => setIsRequestVerificationOpen(true)}
            onSignOut={signOut}
            isPrivate={Boolean(selfMeta?.isPrivate ?? profile?.is_private)}
            useMyLocation={Boolean(selfMeta?.useMyLocation ?? profile?.use_my_location ?? true)}
            onUpdatePrivacySettings={updatePrivacyAndFriendSettings}
            socialMediaHandles={appConfig?.socialMediaHandles}
            onRefreshSocialHandles={refreshAppConfig}
            onOpenBubblePicker={() => setIsBubblePickerOpen(true)}
            unreadSecurityAlertsCount={unreadSecurityAlertsCount}
            onSecurityAlertsCountChange={setUnreadSecurityAlertsCount}
            onSaveLoginInfoToggleChanged={refreshSavedLoginHint}
            onOpenQrScanner={() => setIsQrScannerOpen(true)}
            isPwaInstalled={pwa.isInstalled}
            canPromptInstall={pwa.canPromptInstall}
            onInstallApp={pwa.promptInstall}
            onRefreshProfile={handleRefreshProfile}
            isAdminStaff={isAdminStaff}
            friendsCount={visibleFriendIds.length}
            onOpenMyFriends={() => setIsMyFriendsOpen(true)}
          />
        )}
      </main>

      {/* 3. Mobile Bottom Navigation Bar (Tabs) */}
      <BottomNav
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        unreadCount={totalUnreadCount}
        missedCallsCount={missedCallsCount}
        familyBadgeCount={adjustedFamilyBadgeCount}
        hide={hideBottomChrome}
      />

      {/* 4. Realtime Incoming Call Modal */}
      <IncomingCallModal
        incomingCall={incomingCall}
        onAccept={acceptCall}
        onReject={rejectCall}
        onOpenProfile={(p) => {
          setViewingProfile(p);
          setIsProfileOpen(true);
        }}
      />

      {/* 5. Active Call Screens */}
      {activeCallState && activeCallState.call.call_type === 'audio' && (
        <AudioCallScreen
          activeCallState={activeCallState}
          callState={activeCallState}
          connectionState={connectionState}
          remoteAudioRef={remoteAudioRef}
          remoteStreamVersion={remoteStreamVersion}
          remoteAudioLevel={remoteAudioLevel}
          callError={callError}
          onClearCallError={clearCallError}
          onToggleMicrophone={toggleMicrophone}
          onToggleMic={toggleMicrophone}
          onEndCall={endCall}
        />
      )}

      {activeCallState && activeCallState.call.call_type === 'video' && (
        <VideoCallScreen
          activeCallState={activeCallState}
          callState={activeCallState}
          connectionState={connectionState}
          localVideoRef={localVideoRef}
          remoteVideoRef={remoteVideoRef}
          remoteAudioRef={remoteAudioRef}
          localStreamVersion={localStreamVersion}
          remoteStreamVersion={remoteStreamVersion}
          hasRemoteVideo={hasRemoteVideo}
          callError={callError}
          onClearCallError={clearCallError}
          onToggleMicrophone={toggleMicrophone}
          onToggleMic={toggleMicrophone}
          onToggleCamera={toggleCamera}
          onSwitchCamera={switchCamera}
          onEndCall={endCall}
        />
      )}

      {/* 5b. Post-Call Summary Panel (Call ended + gated CallEndedAd) */}
      {!activeCallState &&
        endedCallSummary &&
        !isSettingsOpen &&
        !isBlockedModalOpen &&
        !isAccountStatusOpen && (
        <CallEndedPanel
          summary={endedCallSummary}
          onCallAgain={(peer, callType) => {
            dismissEndedCall();
            safeStartCall(peer, callType);
          }}
          onBackToChat={async (peer) => {
            dismissEndedCall();
            handleTabChange('messages');
            if (peer?.id) {
              const convId = await safeStartConversation(peer.id, peer);
              if (convId) {
                setActiveConversationId(convId);
              }
            }
          }}
          onClose={dismissEndedCall}
          onReportAd={() => {
            dismissEndedCall();
            setIsAdSupportModalOpen(true);
          }}
        />
      )}

      {/* 6. Modals */}
      <NotificationModal
        isOpen={isNotificationOpen}
        onClose={() => setIsNotificationOpen(false)}
        notifications={notifications}
        unreadCount={unreadNotificationsCount}
        onMarkAsRead={markNotificationAsRead}
        onMarkAllAsRead={markAllNotificationsAsRead}
        onDeleteNotification={deleteNotification}
        onSelectUser={(u) => {
          setIsNotificationOpen(false);
          setViewingProfile(u);
          setIsProfileOpen(true);
        }}
        onOpenChat={async (userId, actorProfile) => {
          setIsNotificationOpen(false);
          setActiveTab('messages');
          const convId = await safeStartConversation(userId, actorProfile);
          if (convId) {
            setActiveConversationId(convId);
          }
        }}
        onOpenOfficialChat={() => {
          setIsNotificationOpen(false);
          handleTabChange('messages');
          setActiveConversationId(OFFICIAL_CHAT_ID);
        }}
        onOpenFamily={(familyId) => {
          setIsNotificationOpen(false);
          handleTabChange('family');
          if (familyId) {
            setActiveFamilyId(familyId);
          }
        }}
        onRespondFamilyInvite={respondFamilyInvite}
        onRespondFriendRequest={socialRelations.respondFriendRequest}
        getRelationStatus={socialRelations.getRelationStatus}
        relationsLoading={socialRelations.loading}
        onOpenFriendRequests={() => {
          setIsNotificationOpen(false);
          setAddFriendsInitialRequests(true);
          setShowAddFriends(true);
        }}
        onOpenGuidelines={() => {
          setIsNotificationOpen(false);
          setIsGuidelinesOpen(true);
        }}
      />

      {isGuidelinesOpen && (
        <Suspense fallback={null}>
          <LegalModal
            isOpen={isGuidelinesOpen}
            onClose={() => setIsGuidelinesOpen(false)}
            initialTab="terms"
          />
        </Suspense>
      )}

      {/* Deep-Link ?joinFamily=<code> Invite Confirmation Modal */}
      <JoinFamilyModal
        isOpen={Boolean(urlJoinFamilyCode && readyProfile)}
        currentUser={profile}
        initialInviteCode={urlJoinFamilyCode}
        onClose={() => {
          setUrlJoinFamilyCode(null);
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            const url = new URL(window.location.href);
            url.searchParams.delete('joinFamily');
            window.history.replaceState({}, '', url.toString());
          }
        }}
        onConfirmJoin={joinByInviteCode}
        onOpenFamily={(fid) => {
          handleTabChange('family');
          setActiveFamilyId(fid);
        }}
      />

      <UserSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onSelectUser={async (targetUserId, targetUserProfile) => {
          setIsSearchOpen(false);
          setActiveTab('messages');
          const convId = await safeStartConversation(targetUserId, targetUserProfile);
          if (convId) {
            setActiveConversationId(convId);
          }
        }}
        onStartCall={(targetUser, type) => {
          setIsSearchOpen(false);
          safeStartCall(targetUser, type);
        }}
        onSearch={filteredSearchUsers}
        isUserOnline={isUserOnline}
        currentUserId={profile?.id}
        getRelationStatus={socialRelations.getRelationStatus}
        onSendFriendRequest={socialRelations.sendFriendRequest}
        onCancelFriendRequest={socialRelations.cancelFriendRequest}
        onRespondFriendRequest={socialRelations.respondFriendRequest}
        onRemoveFriend={socialRelations.removeFriend}
      />

      <ProfileModal
        isOpen={isProfileOpen}
        currentUser={profile}
        viewingProfile={viewingProfile}
        selfMeta={selfMeta}
        onClose={() => {
          setIsProfileOpen(false);
          setViewingProfile(null);
        }}
        onUpdateProfile={async (updates) => {
          return await updateProfile(updates);
        }}
        onUpdatePrivateDetails={updatePrivateDetails}
        onStartChat={async (targetId, targetProfile) => {
          setIsProfileOpen(false);
          setViewingProfile(null);
          setIsMyFriendsOpen(false);
          setActiveTab('messages');
          const convId = await safeStartConversation(targetId, targetProfile);
          if (convId) {
            setActiveConversationId(convId);
          }
        }}
        onStartAudioCall={(peer) => {
          setIsProfileOpen(false);
          setViewingProfile(null);
          setIsMyFriendsOpen(false);
          safeStartCall(peer, 'audio');
        }}
        onStartVideoCall={(peer) => {
          setIsProfileOpen(false);
          setViewingProfile(null);
          setIsMyFriendsOpen(false);
          safeStartCall(peer, 'video');
        }}
        relationStatus={
          viewingProfile
            ? socialRelations.getRelationStatus(viewingProfile.id)
            : profile
            ? socialRelations.getRelationStatus(profile.id)
            : undefined
        }
        isUserOnline={isUserOnline}
        onBlock={socialRelations.blockUser}
        onUnblock={socialRelations.unblockUser}
        onSendFriendRequest={socialRelations.sendFriendRequest}
        onCancelFriendRequest={socialRelations.cancelFriendRequest}
        onRespondFriendRequest={socialRelations.respondFriendRequest}
        onRemoveFriend={socialRelations.removeFriend}
        onReportUser={(peer) => {
          setIsMyFriendsOpen(false);
          setReportingTarget({ user: peer, source: 'profile' });
        }}
        onOpenQrScanner={() => setIsQrScannerOpen(true)}
      />

      <ReportUserModal
        isOpen={Boolean(reportingTarget)}
        currentUserId={profile?.id}
        targetUser={reportingTarget?.user || null}
        source={reportingTarget?.source || 'profile'}
        conversationId={reportingTarget?.conversationId || null}
        reportedMessage={reportingTarget?.reportedMessage || null}
        isAlreadyBlocked={
          reportingTarget?.user?.id
            ? socialRelations.isBlocked(reportingTarget.user.id)
            : false
        }
        onBlockUser={socialRelations.blockUser}
        onClose={() => setReportingTarget(null)}
      />

      <ForwardMessageModal
        isOpen={Boolean(forwardingMessage)}
        onClose={() => setForwardingMessage(null)}
        messageToForward={forwardingMessage}
        conversations={visibleConversations}
        currentUser={profile}
        onForwardSuccess={() => {
          setForwardingMessage(null);
          fetchConversations();
        }}
      />

      {isSettingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            currentUser={profile}
            onSignOut={signOut}
            blockedCount={socialRelations.blockedByMeSet.size}
            onOpenBlockedUsers={() => setIsBlockedModalOpen(true)}
            onOpenAccountStatus={() => setIsAccountStatusOpen(true)}
            onOpenRequestVerification={() => setIsRequestVerificationOpen(true)}
            isPrivate={Boolean(selfMeta?.isPrivate ?? profile?.is_private)}
            useMyLocation={Boolean(selfMeta?.useMyLocation ?? profile?.use_my_location ?? true)}
            onUpdatePrivacySettings={updatePrivacyAndFriendSettings}
            socialMediaHandles={appConfig?.socialMediaHandles}
            onRefreshSocialHandles={refreshAppConfig}
            onOpenBubblePicker={() => setIsBubblePickerOpen(true)}
            friendIds={Array.from(socialRelations.friendsSet).filter(
              (id) => !socialRelations.isBlocked(id)
            )}
            onSelectUser={(p) => {
              setViewingProfile(p);
              setIsProfileOpen(true);
            }}
            onStartChat={async (targetId, targetProfile) => {
              setActiveTab('messages');
              const convId = await safeStartConversation(targetId, targetProfile);
              if (convId) {
                setActiveConversationId(convId);
              }
            }}
            onRemoveFriend={socialRelations.removeFriend}
            onOpenAddFriends={() => {
              setAddFriendsInitialRequests(false);
              setShowAddFriends(true);
            }}
          />
        </Suspense>
      )}

      <AddFriendsScreen
        isOpen={showAddFriends}
        onClose={() => {
          setShowAddFriends(false);
          setAddFriendsInitialRequests(false);
        }}
        currentUser={profile}
        findFriendsEnabled={Boolean(
          selfMeta?.findFriendsEnabled ?? profile?.find_friends_enabled ?? true
        )}
        onToggleFindFriends={(enabled) =>
          updatePrivacyAndFriendSettings({ findFriendsEnabled: enabled })
        }
        onSelectUser={(p) => {
          setViewingProfile(p);
          setIsProfileOpen(true);
        }}
        onStartChat={async (targetId, targetProfile) => {
          setActiveTab('messages');
          const convId = await safeStartConversation(targetId, targetProfile);
          if (convId) {
            setActiveConversationId(convId);
          }
        }}
        onOpenQrScanner={() => setIsQrScannerOpen(true)}
        incomingRequests={socialRelations.incomingRequests}
        incomingRequestsCount={socialRelations.incomingRequestsCount}
        initialShowRequests={addFriendsInitialRequests}
        getRelationStatus={socialRelations.getRelationStatus}
        onSendFriendRequest={socialRelations.sendFriendRequest}
        onCancelFriendRequest={socialRelations.cancelFriendRequest}
        onRespondFriendRequest={socialRelations.respondFriendRequest}
        onRemoveFriend={socialRelations.removeFriend}
      />

      <AppPermissionsPromptModal
        isOpen={showPermissionsPrompt}
        syncLocationOnGrant={Boolean(selfMeta?.useMyLocation ?? profile?.use_my_location ?? true)}
        onAllowComplete={() => {
          setShowPermissionsPrompt(false);
          markAppPermissionsPromptDone(readyProfile?.id);
        }}
        onDeny={() => {
          setShowPermissionsPrompt(false);
          markAppPermissionsPromptDone(readyProfile?.id);
        }}
      />

      <LocationPermissionPromptModal
        isOpen={showLocationPrompt && !showPermissionsPrompt}
        onDismiss={() => {
          setShowLocationPrompt(false);
          if (readyProfile?.id && typeof window !== 'undefined') {
            localStorage.setItem(`liveconnect_loc_prompt_done_${readyProfile.id}`, '1');
          }
        }}
      />

      <RequestVerificationModal
        isOpen={isRequestVerificationOpen}
        onClose={() => setIsRequestVerificationOpen(false)}
        currentUser={profile}
        onVerificationUpdated={() => {
          void refreshProfile({ silent: true });
        }}
      />

      {isBlockedModalOpen && (
        <Suspense fallback={null}>
          <BlockedUsersModal
            isOpen={isBlockedModalOpen}
            onClose={() => setIsBlockedModalOpen(false)}
            blockedUserIds={socialRelations.blockedByMeSet}
            onUnblock={socialRelations.unblockUser}
            currentUserId={profile?.id}
          />
        </Suspense>
      )}

      {isMyFriendsOpen && (
        <Suspense fallback={null}>
          <MyFriendsModal
            isOpen={isMyFriendsOpen}
            onClose={() => setIsMyFriendsOpen(false)}
            currentUserId={profile?.id}
            friendIds={visibleFriendIds}
            isUserOnline={isUserOnline}
            onSelectUser={(friendProfile) => {
              setViewingProfile(friendProfile);
              setIsProfileOpen(true);
            }}
            onStartChat={async (targetId, targetProfile) => {
              setIsMyFriendsOpen(false);
              setActiveTab('messages');
              const convId = await safeStartConversation(targetId, targetProfile);
              if (convId) {
                setActiveConversationId(convId);
              }
            }}
            onRemoveFriend={socialRelations.removeFriend}
            onOpenAddFriends={() => {
              setIsMyFriendsOpen(false);
              setAddFriendsInitialRequests(false);
              setShowAddFriends(true);
            }}
          />
        </Suspense>
      )}

      <AccountStatusModal
        isOpen={isAccountStatusOpen}
        onClose={() => setIsAccountStatusOpen(false)}
        onSignOut={signOut}
      />

      <WarningsBannerModal
        warnings={appConfig?.unreadWarnings || []}
        onAcknowledged={refreshAppConfig}
      />

      <AccountRestoredModal
        isOpen={restoredNoticePending}
        strikeCount={profile?.strike_count || user?.strike_count || 0}
        onContinue={acknowledgeRestored}
      />

      <LanguageSelectorModal />

      <BubbleStylePickerModal
        isOpen={isBubblePickerOpen}
        currentStyleId={profile?.bubble_style}
        onClose={() => setIsBubblePickerOpen(false)}
        onSave={async (styleId) => {
          await updateBubbleStyle(styleId);
          setBubbleToast(t('toast.bubbleStyleSaved', 'Chat bubble style updated'));
        }}
      />

      <QrScannerModal
        isOpen={isQrScannerOpen}
        onClose={() => setIsQrScannerOpen(false)}
        onDetectedUserId={(detectedId) => {
          void openProfileByUserId(detectedId);
        }}
      />

      <SupportTicketsModal
        isOpen={isAdSupportModalOpen}
        onClose={() => setIsAdSupportModalOpen(false)}
        initialView="new"
        initialCategory="problem"
        initialSubject="Ad Feedback / Report an Ad"
      />

      {bubbleToast && (
        <Toast
          type="success"
          message={bubbleToast}
          onClose={() => setBubbleToast(null)}
        />
      )}

      {profileLinkToast && (
        <Toast
          type="error"
          message={profileLinkToast}
          onClose={() => setProfileLinkToast(null)}
        />
      )}

      {securityAlertToast && (
        <Toast
          title={securityAlertToast.title}
          message={securityAlertToast.detail}
          type="info"
          onClose={() => setSecurityAlertToast(null)}
        />
      )}

      {/* Global Call Error Toast */}
      {callError && (
        <Toast
          title="Call Notice"
          message={callError}
          type="error"
          onClose={clearCallError}
        />
      )}

      {/* PWA / Notification Prompt */}
      <PushBanner />
    </div>
    );
  };

  return (
    <>
      {/* Desktop Window Controls Overlay draggable titlebar strip (hidden outside WCO mode) */}
      <div className="wco-titlebar-drag bg-white/95 dark:bg-neutral-900/95 border-b border-neutral-200 dark:border-neutral-800 text-xs font-bold text-neutral-700 dark:text-neutral-200 select-none">
        <span>LiveConnect</span>
      </div>
      {renderContent()}
      {!appConfig?.maintenanceMode && <AppUpdateModal config={appConfig?.appUpdate} />}
      <PwaUpdateToast
        visible={pwa.updateAvailable}
        onReload={pwa.applyUpdate}
        onDismiss={pwa.dismissUpdateToast}
      />
      <PwaInstallBanner
        visible={pwa.showInstallBanner}
        onInstall={pwa.promptInstall}
        onDismiss={pwa.dismissInstallBanner}
      />
      {exitAppToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[120] px-4 py-2 rounded-full bg-neutral-900/95 dark:bg-neutral-100/95 text-white dark:text-neutral-900 text-xs font-semibold shadow-xl border border-white/10 dark:border-black/10 pointer-events-none animate-in fade-in duration-150"
        >
          {t('toast.pressBackToExit', 'Press back again to exit')}
        </div>
      )}
      {splashMounted && <SplashScreen isExiting={splashExiting} />}
    </>
  );
}

