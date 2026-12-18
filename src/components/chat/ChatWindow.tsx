import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import {
  Phone,
  Video,
  ArrowLeft,
  MoreVertical,
  AlertCircle,
  Trash2,
  Eraser,
  UserCheck,
  ShieldAlert,
  Users,
  Pin,
  X,
  Flag,
  Languages,
  Globe,
  Check,
  Search,
  Image as ImageIcon,
  BellOff,
  Bell,
  Timer,
  Palette,
  ChevronRight,
  Ban,
} from 'lucide-react';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import {
  Conversation,
  ConversationMuteDuration,
  Profile,
  CallType,
  UserRelationStatus,
  Message,
  ReportedMessageContext,
} from '@/src/types';
import { MessageBubble } from './MessageBubble';
import { TypingBubble } from './TypingBubble';
import { ChatInput } from './ChatInput';
import { ImageViewerModal } from './ImageViewerModal';
import { ChatSearchBar } from './ChatSearchBar';
import { SharedMediaModal } from './SharedMediaModal';
import { ChatThemePickerModal } from './ChatThemePickerModal';
import { ChatThemeBackground } from './ChatThemeBackground';
import { ChatSkeleton } from '../ui/LoadingSkeleton';
import { EmptyState } from '../ui/EmptyState';
import {
  cn,
  formatLastSeen,
  formatChatDateHeader,
  isDifferentDay,
  formatMessagePreview,
} from '@/src/lib/utils';
import { UserAvatar } from '../ui/UserAvatar';
import { VerifiedBadge } from '../ui/VerifiedBadge';
import { useMessages } from '@/src/hooks/useMessages';
import { db, isFirebaseSessionActive } from '@/src/lib/firebase/client';
import {
  cancelFollowRequestFs,
  fetchRelationStatusFs,
  followUserFs,
  unfollowUserFs,
  pinConversationMessageFs,
  inboxMessageDocToMessage,
} from '@/src/lib/firebase/services';
import { FollowButton, FollowStatus } from '../profile/FollowButton';
import { restGetDocument, isOfflineOrUnavailableError } from '@/src/lib/firebase/restFallback';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { useLanguage } from '@/src/lib/LanguageContext';
import { WorldLanguage } from '@/src/lib/worldData';
import {
  getChatTranslationSettings,
  saveChatTranslationSettings,
  resolveWorldLanguage,
} from '@/src/lib/messageTranslation';
import { TranslateLanguageModal } from './TranslateLanguageModal';
import { CONV_MUTE_OPTIONS, isConversationMuted } from '@/src/lib/conversationState';
import { getChatTheme, getChatThemeTilePreviewStyle, isValidChatThemeId } from '@/src/lib/chatThemes';
import {
  DISAPPEARING_OPTIONS,
  formatDisappearingShortBadge,
} from '@/src/lib/messageContentUtils';

interface ChatWindowProps {
  conversation: Conversation | null;
  currentUser: Profile | null;
  isOnline: boolean;
  lastSeenString: string;
  onBack: () => void;
  onStartCall: (peer: Profile, type: CallType) => void;
  onOpenProfileView?: (profile: Profile) => void;
  onDeleteConversation?: (conversationId: string) => void;
  onMuteConversations?: (
    conversationIds: string[],
    duration: ConversationMuteDuration
  ) => Promise<boolean>;
  onBlockUser?: (peerId: string) => Promise<boolean>;
  onSetDisappearing?: (
    conversationId: string,
    seconds: number,
    senderProfile?: Profile | null
  ) => Promise<{ ok: boolean; systemMessage?: Message }>;
  onSetChatTheme?: (conversationId: string, themeId: string) => Promise<boolean>;
  onShowToast?: (type: 'info' | 'success' | 'error', message: string) => void;
  onOpenForwardModal?: (message: any) => void;
  relationStatus?: UserRelationStatus;
  onFollow?: (peer: Profile) => Promise<boolean>;
  onUnfollow?: (peer: Profile | string) => Promise<boolean>;
  onCancelRequest?: (peer: Profile | string) => Promise<boolean | void>;
  onUnblock?: (peerId: string) => Promise<boolean>;
  onReportUser?: (
    peer: Profile,
    conversationId?: string,
    reportedMessage?: ReportedMessageContext
  ) => void;
  onOpenBubblePicker?: () => void;
}

export const ChatWindow: React.FC<ChatWindowProps> = ({
  conversation,
  currentUser,
  isOnline,
  lastSeenString,
  onBack,
  onStartCall,
  onOpenProfileView,
  onDeleteConversation,
  onMuteConversations,
  onBlockUser,
  onSetDisappearing,
  onSetChatTheme,
  onShowToast,
  onOpenForwardModal,
  relationStatus,
  onFollow,
  onUnfollow,
  onUnblock,
  onReportUser,
  onCancelRequest,
  onOpenBubblePicker,
}) => {
  const { t, currentLanguage } = useLanguage();
  const [showOptionsDropdown, setShowOptionsDropdown] = useState(false);
  const [optionsMenuView, setOptionsMenuView] = useState<'main' | 'more'>('main');
  const [confirmAction, setConfirmAction] = useState<'clear' | 'delete' | 'block' | null>(null);
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [searchHighlightQuery, setSearchHighlightQuery] = useState('');
  const [showSharedMedia, setShowSharedMedia] = useState(false);
  const [showMuteSheet, setShowMuteSheet] = useState(false);
  const [showDisappearingSheet, setShowDisappearingSheet] = useState(false);
  const [showThemePicker, setShowThemePicker] = useState(false);
  const [savingOption, setSavingOption] = useState(false);
  const [followLoading, setFollowLoading] = useState(false);
  const [liveRelation, setLiveRelation] = useState<UserRelationStatus | null>(null);
  const [viewingImage, setViewingImage] = useState<{ url: string; caption?: string } | null>(null);
  const [livePinnedMessageId, setLivePinnedMessageId] = useState<string | null>(
    conversation?.pinned_message_id || null
  );
  const [liveDisappearingSeconds, setLiveDisappearingSeconds] = useState<number>(
    conversation?.disappearing_seconds || 0
  );
  const [liveThemeId, setLiveThemeId] = useState<string>(conversation?.theme_id || 'default');
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );
  const [remotePinnedFallback, setRemotePinnedFallback] = useState<Message | null>(
    conversation?.pinned_message || null
  );
  const [replyingToMessage, setReplyingToMessage] = useState<Message | null>(null);
  const [translationSettings, setTranslationSettings] = useState(() =>
    getChatTranslationSettings(conversation?.id)
  );
  const [translatePickerState, setTranslatePickerState] = useState<{
    isOpen: boolean;
    selectedCode: string;
    title?: string;
    onPicked?: (lang: WorldLanguage) => void;
  }>({ isOpen: false, selectedCode: currentLanguage.code });
  const chatContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const justSentRef = useRef(false);
  const prevLastMessageKeyRef = useRef<string | null>(null);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticRafRef = useRef<number | null>(null);
  const historyPushedForOverlayRef = useRef(false);

  const isChatVisible = Boolean(conversation?.id) && (typeof document === 'undefined' || !document.hidden);

  const {
    messages,
    loading,
    error,
    messagesEndRef,
    sendMessage,
    deleteMessage,
    clearAllMessages,
    fetchMessages,
    loadMessagesAround,
    markMessagesAsRead,
    typingUserId,
    sendTypingSignal,
  } = useMessages(conversation?.id || null, currentUser?.id, isChatVisible, conversation);

  const otherUser = conversation?.other_member;
  const isSelf = Boolean(currentUser && otherUser && otherUser.id === currentUser.id);
  const rawDisplayName = otherUser?.display_name || otherUser?.username || 'Chat';
  const displayName = isSelf ? `${rawDisplayName} (You)` : rawDisplayName;
  const username = otherUser?.username || '';
  const avatarUrl = otherUser?.avatar_url;

  const effectiveRelation = liveRelation || relationStatus;
  const isBlocked = Boolean(effectiveRelation?.isBlocked);
  const isFollowingUser = !isBlocked && Boolean(effectiveRelation?.isFollowing);
  const isRequestedUser = !isBlocked && !isFollowingUser && Boolean(effectiveRelation?.isRequested);
  const isFollowedByUser = !isBlocked && Boolean(effectiveRelation?.isFollowedBy);
  const isMutual =
    isSelf ||
    (!isBlocked &&
      Boolean(effectiveRelation?.isMutual || (isFollowingUser && isFollowedByUser)));

  const canChat = !isBlocked && (isSelf || isMutual);
  const canCall = !isBlocked && (isSelf || isMutual);
  const showTypingBubble = Boolean(typingUserId && !isSelf && !isBlocked && otherUser);

  const lastMessage = messages[messages.length - 1];
  const lastMessageKey = lastMessage ? (lastMessage.client_id || lastMessage.id) : null;

  // Track dark mode class on <html> live
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    setIsDarkMode(root.classList.contains('dark'));
    const observer = new MutationObserver(() => {
      setIsDarkMode(root.classList.contains('dark'));
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  // Reset transient state on conversation change
  useEffect(() => {
    setLivePinnedMessageId(conversation?.pinned_message_id || null);
    setLiveDisappearingSeconds(conversation?.disappearing_seconds || 0);
    setLiveThemeId(conversation?.theme_id || 'default');
    setRemotePinnedFallback(conversation?.pinned_message || null);
    setReplyingToMessage(null);
    setTranslationSettings(getChatTranslationSettings(conversation?.id));
    setTranslatePickerState({ isOpen: false, selectedCode: currentLanguage.code });
    setShowSearchBar(false);
    setSearchHighlightQuery('');
    setShowSharedMedia(false);
    setShowMuteSheet(false);
    setShowDisappearingSheet(false);
    setShowThemePicker(false);
    setShowOptionsDropdown(false);
    setOptionsMenuView('main');
    setConfirmAction(null);
    isNearBottomRef.current = true;
    justSentRef.current = false;
    prevLastMessageKeyRef.current = null;
  }, [conversation?.id, currentLanguage.code]);

  // Keep livePinnedMessageId, disappearing, and theme synced with conversation prop updates
  useEffect(() => {
    if (conversation?.pinned_message_id !== undefined) {
      setLivePinnedMessageId(conversation.pinned_message_id || null);
    }
    if (conversation?.pinned_message) {
      setRemotePinnedFallback(conversation.pinned_message);
    }
    if (typeof conversation?.disappearing_seconds === 'number') {
      setLiveDisappearingSeconds(conversation.disappearing_seconds);
    }
    if (conversation?.theme_id !== undefined) {
      setLiveThemeId(conversation.theme_id || 'default');
    }
  }, [
    conversation?.pinned_message_id,
    conversation?.pinned_message,
    conversation?.disappearing_seconds,
    conversation?.theme_id,
  ]);

  // Real-time Firestore listener on conversations/{id} for pin/unpin, disappearing & shared theme
  useEffect(() => {
    if (!conversation?.id || !currentUser?.id) return;

    if (isFirebaseSessionActive(currentUser.id)) {
      const convRef = doc(db, 'conversations', conversation.id);
      const unsub = onSnapshot(
        convRef,
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data();
          const nextPinnedId = (data?.pinnedMessageId as string | null) || null;
          setLivePinnedMessageId(nextPinnedId);
          if (typeof data?.disappearingSeconds === 'number') {
            setLiveDisappearingSeconds(data.disappearingSeconds);
          }
          if (typeof data?.themeId === 'string' && isValidChatThemeId(data.themeId)) {
            const nextTheme = data.themeId;
            setLiveThemeId(nextTheme);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('liveconnect_conversation_theme', {
                  detail: { conversationId: conversation.id, themeId: nextTheme },
                })
              );
            }
          }
        },
        () => {}
      );
      return () => unsub();
    }

    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel('liveconnect_messages_sync');
      bus.onmessage = (event) => {
        const data = event.data;
        if (data?.type === 'message_pinned' && data.conversationId === conversation.id) {
          setLivePinnedMessageId(data.pinnedMessageId || null);
          setRemotePinnedFallback(data.pinnedMessage || null);
        } else if (
          data?.type === 'theme_updated' &&
          data.conversationId === conversation.id &&
          typeof data.themeId === 'string' &&
          isValidChatThemeId(data.themeId)
        ) {
          setLiveThemeId(data.themeId);
        }
      };
      return () => bus.close();
    }
  }, [conversation?.id, currentUser?.id]);

  // Fetch shared conversation theme cleanly (Firestore authoritative in Firebase mode, SQLite in local mode)
  useEffect(() => {
    if (!conversation?.id || !currentUser?.id) return;
    let cancelled = false;
    (async () => {
      if (isFirebaseSessionActive(currentUser.id)) {
        try {
          let convData: Record<string, any> | undefined;
          try {
            const snap = await getDoc(doc(db, 'conversations', conversation.id));
            if (snap.exists()) convData = snap.data();
          } catch (err) {
            if (isOfflineOrUnavailableError(err)) {
              const restRes = await restGetDocument(`conversations/${conversation.id}`).catch(() => ({
                exists: false,
                data: undefined,
              }));
              if (restRes.exists) convData = restRes.data;
            }
          }
          if (cancelled) return;

          if (typeof convData?.themeId === 'string' && isValidChatThemeId(convData.themeId)) {
            setLiveThemeId(convData.themeId);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('liveconnect_conversation_theme', {
                  detail: { conversationId: conversation.id, themeId: convData.themeId },
                })
              );
            }
            return;
          }

          // Legacy fallback: check user's inbox entry or non-default SQLite theme without overwriting to 'default'
          try {
            const inboxSnap = await getDoc(
              doc(db, 'users', currentUser.id, 'inbox', conversation.id)
            ).catch(() => null);
            const inboxTheme = inboxSnap?.exists() ? inboxSnap.data()?.themeId : null;
            if (!cancelled && typeof inboxTheme === 'string' && isValidChatThemeId(inboxTheme) && inboxTheme !== 'default') {
              setLiveThemeId(inboxTheme);
              return;
            }
          } catch {}
        } catch {}

        try {
          const authHeaders = await getAuthHeaders();
          if (!authHeaders.Authorization || cancelled) return;
          const qs = otherUser?.id ? `?otherUserId=${encodeURIComponent(otherUser.id)}` : '';
          const res = await fetch(
            `/api/conversations/${encodeURIComponent(conversation.id)}/theme${qs}`,
            { headers: authHeaders }
          );
          if (!res.ok || cancelled) return;
          const data = await res.json();
          const serverThemeId = typeof data?.themeId === 'string' ? data.themeId : '';
          if (!cancelled && serverThemeId && serverThemeId !== 'default' && isValidChatThemeId(serverThemeId)) {
            setLiveThemeId(serverThemeId);
          }
        } catch {}
        return;
      }

      try {
        const authHeaders = await getAuthHeaders();
        const qs = otherUser?.id ? `?otherUserId=${encodeURIComponent(otherUser.id)}` : '';
        const res = await fetch(
          `/api/conversations/${encodeURIComponent(conversation.id)}/theme${qs}`,
          { headers: authHeaders }
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const serverThemeId =
          typeof data?.themeId === 'string' && isValidChatThemeId(data.themeId)
            ? data.themeId
            : 'default';
        if (!cancelled) {
          setLiveThemeId(serverThemeId);
        }
      } catch {
        // Keep current/cached theme on offline failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversation?.id, currentUser?.id, otherUser?.id]);

  // Fetch pinned message doc from user's inbox if pinned ID exists outside current message window
  useEffect(() => {
    if (!livePinnedMessageId || !conversation?.id || !currentUser?.id) return;
    if (messages.some((m) => m.id === livePinnedMessageId)) return;
    if (conversation?.pinned_message?.id === livePinnedMessageId) return;
    if (remotePinnedFallback?.id === livePinnedMessageId) return;

    if (isFirebaseSessionActive(currentUser.id)) {
      let cancelled = false;
      getDoc(doc(db, 'users', currentUser.id, 'inbox', conversation.id, 'messages', livePinnedMessageId))
        .then((snap) => {
          if (!cancelled && snap.exists()) {
            setRemotePinnedFallback(inboxMessageDocToMessage(snap.data()));
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [livePinnedMessageId, conversation?.id, conversation?.pinned_message, currentUser?.id, messages, remotePinnedFallback?.id]);

  const pinnedMessage = useMemo(() => {
    if (!livePinnedMessageId) return null;
    return (
      messages.find((m) => m.id === livePinnedMessageId) ||
      (conversation?.pinned_message?.id === livePinnedMessageId ? conversation.pinned_message : null) ||
      (remotePinnedFallback?.id === livePinnedMessageId ? remotePinnedFallback : null)
    );
  }, [livePinnedMessageId, messages, conversation?.pinned_message, remotePinnedFallback]);

  const messagesMap = useMemo(() => {
    const map = new Map<string, Message>();
    messages.forEach((m) => map.set(m.id, m));
    return map;
  }, [messages]);

  const resolveReplyMessage = useCallback(
    (id: string) => messagesMap.get(id),
    [messagesMap]
  );

  // Scroll helpers
  const checkIsNearBottom = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return true;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    return distanceToBottom < 60;
  }, []);

  const handleContainerScroll = useCallback(() => {
    if (isProgrammaticScrollRef.current || justSentRef.current) return;
    isNearBottomRef.current = checkIsNearBottom();
  }, [checkIsNearBottom]);

  const snapToBottom = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    if (programmaticRafRef.current !== null) {
      cancelAnimationFrame(programmaticRafRef.current);
    }
    programmaticRafRef.current = requestAnimationFrame(() => {
      programmaticRafRef.current = null;
      if (chatContainerRef.current && isNearBottomRef.current) {
        chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
      }
      isProgrammaticScrollRef.current = false;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (programmaticRafRef.current !== null) {
        cancelAnimationFrame(programmaticRafRef.current);
        programmaticRafRef.current = null;
      }
    };
  }, []);

  // Synchronous instant snap on mount & conversation change BEFORE browser paints
  useLayoutEffect(() => {
    isNearBottomRef.current = true;
    snapToBottom();
  }, [conversation?.id, snapToBottom]);

  // Auto-scroll when I send a message (always) or when a new message arrives while already near bottom
  useLayoutEffect(() => {
    if (!lastMessageKey) {
      prevLastMessageKeyRef.current = null;
      return;
    }

    const isNewTailMessage = prevLastMessageKeyRef.current !== lastMessageKey;
    prevLastMessageKeyRef.current = lastMessageKey;

    if (justSentRef.current) {
      justSentRef.current = false;
      isNearBottomRef.current = true;
      snapToBottom();
      return;
    }

    if (isNewTailMessage && isNearBottomRef.current) {
      snapToBottom();
    }
  }, [lastMessageKey, messages.length, snapToBottom]);

  // Keep pinned smoothly at the bottom when typing bubble appears or disappears if user is near bottom
  useLayoutEffect(() => {
    if (isNearBottomRef.current) {
      snapToBottom();
    }
  }, [showTypingBubble, snapToBottom]);

  // Watch both scroll container and inner container so footer/content height changes never cause jumps
  useLayoutEffect(() => {
    const el = chatContainerRef.current;
    if (!el) return;

    const innerContainer = el.firstElementChild;
    const resizeObserver = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        snapToBottom();
      }
    });

    resizeObserver.observe(el);
    if (innerContainer) {
      resizeObserver.observe(innerContainer);
    }

    const handleWindowResize = () => {
      if (isNearBottomRef.current) {
        snapToBottom();
      }
    };
    window.addEventListener('resize', handleWindowResize);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [conversation?.id, snapToBottom]);

  // Ensure unread messages are marked as read when ChatWindow is actively visible
  useEffect(() => {
    if (
      conversation?.id &&
      currentUser?.id &&
      (typeof document === 'undefined' || !document.hidden)
    ) {
      markMessagesAsRead();
    }
  }, [conversation?.id, currentUser?.id, messages.length, markMessagesAsRead]);

  const currentConvKeyRef = useRef<string | null>(null);
  const relationCheckSeqRef = useRef<number>(0);

  // Direct Live Relation Check from backend (only updates state when relation flags change)
  const updateLiveRelationIfChanged = useCallback((data: UserRelationStatus) => {
    setLiveRelation((prev) => {
      if (
        prev &&
        Boolean(prev.isBlocked) === Boolean(data.isBlocked) &&
        Boolean(prev.isBlockedByMe) === Boolean(data.isBlockedByMe) &&
        Boolean(prev.isBlockedByThem) === Boolean(data.isBlockedByThem) &&
        Boolean(prev.isFollowing) === Boolean(data.isFollowing) &&
        Boolean(prev.isRequested) === Boolean(data.isRequested) &&
        Boolean(prev.isFollowedBy) === Boolean(data.isFollowedBy) &&
        Boolean(prev.isMutual) === Boolean(data.isMutual)
      ) {
        return prev;
      }
      return data;
    });
  }, []);

  const checkLiveRelation = useCallback(async () => {
    if (!currentUser?.id || !otherUser?.id || isSelf) return;
    const seq = ++relationCheckSeqRef.current;
    try {
      if (isFirebaseSessionActive(currentUser.id)) {
        const data = await fetchRelationStatusFs(currentUser.id, otherUser.id);
        if (seq !== relationCheckSeqRef.current) return;
        updateLiveRelationIfChanged(data);
      } else {
        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/relations/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUser.id,
            targetUserId: otherUser.id,
            userUsername: currentUser.username,
            targetUsername: otherUser.username,
          }),
        });
        if (seq !== relationCheckSeqRef.current) return;
        if (res.ok) {
          const data = await res.json();
          updateLiveRelationIfChanged(data);
        }
      }
    } catch {
      // ignore
    }
  }, [currentUser?.id, currentUser?.username, otherUser?.id, otherUser?.username, isSelf, updateLiveRelationIfChanged]);

  useEffect(() => {
    const convKey = `${conversation?.id || ''}:${otherUser?.id || ''}`;
    if (currentConvKeyRef.current !== convKey) {
      currentConvKeyRef.current = convKey;
      relationCheckSeqRef.current += 1;
      setLiveRelation(null);
      setShowOptionsDropdown(false);
      setConfirmAction(null);
    }
    void checkLiveRelation();
  }, [conversation?.id, otherUser?.id, checkLiveRelation]);

  // Keep liveRelation synced with upstream relationStatus updates too
  useEffect(() => {
    if (relationStatus) {
      relationCheckSeqRef.current += 1;
      updateLiveRelationIfChanged(relationStatus);
    }
  }, [relationStatus, updateLiveRelationIfChanged]);

  // Polling fallback when not using live Firebase listeners
  useEffect(() => {
    if (!otherUser?.id || isSelf || (currentUser?.id && isFirebaseSessionActive(currentUser.id))) return;
    const interval = setInterval(() => {
      void checkLiveRelation();
    }, 3500);
    return () => clearInterval(interval);
  }, [currentUser?.id, otherUser?.id, isSelf, checkLiveRelation]);

  // Stable callbacks passed to memoized MessageBubble
  const handleViewImage = useCallback((url: string, caption?: string) => {
    setViewingImage({ url, caption });
  }, []);

  const handleReplyMessage = useCallback((msgToReply: Message) => {
    setReplyingToMessage(msgToReply);
  }, []);

  const persistPinnedMessage = useCallback(
    async (nextPinnedId: string | null, nextPinnedMsg: Message | null) => {
      if (!conversation?.id) return;
      const previousId = livePinnedMessageId;
      const previousFallback = remotePinnedFallback;

      setLivePinnedMessageId(nextPinnedId);
      setRemotePinnedFallback(nextPinnedMsg);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('liveconnect_conversation_pinned', {
            detail: {
              conversationId: conversation.id,
              pinnedMessageId: nextPinnedId,
              pinnedMessage: nextPinnedMsg,
            },
          })
        );
        if (typeof BroadcastChannel !== 'undefined') {
          try {
            const bus = new BroadcastChannel('liveconnect_messages_sync');
            bus.postMessage({
              type: 'message_pinned',
              conversationId: conversation.id,
              pinnedMessageId: nextPinnedId,
              pinnedMessage: nextPinnedMsg,
            });
            bus.close();
          } catch {}
        }
      }

      try {
        if (isFirebaseSessionActive(currentUser?.id)) {
          await pinConversationMessageFs(conversation.id, nextPinnedId);
        } else {
          const authHeaders = await getAuthHeaders();
          const res = await fetch('/api/conversations/pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              conversationId: conversation.id,
              messageId: nextPinnedId,
            }),
          });
          if (!res.ok) {
            throw new Error('Failed to persist pinned message');
          }
        }
      } catch (err) {
        console.warn('Pin message update notice:', err);
        setLivePinnedMessageId(previousId);
        setRemotePinnedFallback(previousFallback);
      }
    },
    [conversation?.id, currentUser?.id, livePinnedMessageId, remotePinnedFallback]
  );

  const handlePinMessage = useCallback(
    (msgToPin: Message) => {
      const isCurrentlyPinned = livePinnedMessageId === msgToPin.id;
      void persistPinnedMessage(isCurrentlyPinned ? null : msgToPin.id, isCurrentlyPinned ? null : msgToPin);
    },
    [livePinnedMessageId, persistPinnedMessage]
  );

  const handleUnpinMessage = useCallback(() => {
    void persistPinnedMessage(null, null);
  }, [persistPinnedMessage]);

  const handleDeleteMessageWithUnpin = useCallback(
    async (messageId: string) => {
      if (livePinnedMessageId === messageId) {
        void persistPinnedMessage(null, null);
      }
      await deleteMessage(messageId);
    },
    [deleteMessage, livePinnedMessageId, persistPinnedMessage]
  );

  const activeTargetLang = useMemo(
    () =>
      translationSettings.customLangCode
        ? resolveWorldLanguage(translationSettings.customLangCode)
        : currentLanguage,
    [translationSettings.customLangCode, currentLanguage]
  );

  const handleOpenTranslatePicker = useCallback(
    (selectedCode: string, onPicked: (lang: WorldLanguage) => void, title?: string) => {
      setTranslatePickerState({
        isOpen: true,
        selectedCode,
        title,
        onPicked,
      });
    },
    []
  );

  const handleToggleAutoTranslate = useCallback(() => {
    if (!conversation?.id) return;
    const updated = saveChatTranslationSettings(conversation.id, {
      autoTranslate: !translationSettings.autoTranslate,
    });
    setTranslationSettings(updated);
    setShowOptionsDropdown(false);
  }, [conversation?.id, translationSettings.autoTranslate]);

  const handleOpenChatTranslationLangPicker = useCallback(() => {
    setShowOptionsDropdown(false);
    if (!conversation?.id) return;
    const convId = conversation.id;
    handleOpenTranslatePicker(
      activeTargetLang.code,
      (picked) => {
        const updated = saveChatTranslationSettings(convId, {
          customLangCode: picked.code,
        });
        setTranslationSettings(updated);
      },
      t('action.translationLanguage', 'Chat Translation Language')
    );
  }, [conversation?.id, activeTargetLang.code, handleOpenTranslatePicker, t]);

  const handleReportMessage = useCallback(
    (msgToReport: Message) => {
      if (!conversation?.id || !onReportUser || isSelf) return;
      const reportedPeer = msgToReport.sender || otherUser;
      if (!reportedPeer) return;
      onReportUser(reportedPeer, conversation.id, {
        id: msgToReport.id,
        content: msgToReport.content,
        createdAt: msgToReport.created_at,
      });
    },
    [conversation?.id, onReportUser, isSelf, otherUser]
  );

  const activeTheme = useMemo(() => getChatTheme(liveThemeId), [liveThemeId]);
  const isThemedFeed = activeTheme.id !== 'default';
  const useDarkFeed = Boolean(activeTheme.forcesDarkFeed || isDarkMode);

  const isMuted = !isSelf && isConversationMuted(conversation);
  const disappearingBadge =
    liveDisappearingSeconds > 0 ? formatDisappearingShortBadge(liveDisappearingSeconds) : null;

  const candidateIds = useMemo(() => {
    if (!conversation?.id) return [];
    const list = [conversation.id];
    const orig = (conversation as Conversation & { original_id?: string }).original_id;
    if (orig && !list.includes(orig)) list.push(orig);
    if (currentUser?.id && otherUser?.id) {
      const sorted = [currentUser.id, otherUser.id].sort().join('_');
      if (!list.includes(sorted)) list.push(sorted);
    }
    return list;
  }, [conversation, currentUser?.id, otherUser?.id]);

  const hasOpenOverlay = Boolean(
    viewingImage ||
      translatePickerState.isOpen ||
      confirmAction ||
      showThemePicker ||
      showDisappearingSheet ||
      showMuteSheet ||
      showSharedMedia ||
      showOptionsDropdown ||
      showSearchBar
  );

  const closeTopOverlay = useCallback(() => {
    if (viewingImage) {
      setViewingImage(null);
      return true;
    }
    if (translatePickerState.isOpen) {
      setTranslatePickerState((prev) => ({ ...prev, isOpen: false }));
      return true;
    }
    if (confirmAction) {
      setConfirmAction(null);
      return true;
    }
    if (showThemePicker) {
      setShowThemePicker(false);
      return true;
    }
    if (showDisappearingSheet) {
      setShowDisappearingSheet(false);
      return true;
    }
    if (showMuteSheet) {
      setShowMuteSheet(false);
      return true;
    }
    if (showSharedMedia) {
      setShowSharedMedia(false);
      return true;
    }
    if (showOptionsDropdown) {
      if (optionsMenuView === 'more') {
        setOptionsMenuView('main');
      } else {
        setShowOptionsDropdown(false);
      }
      return true;
    }
    if (showSearchBar) {
      setShowSearchBar(false);
      setSearchHighlightQuery('');
      return true;
    }
    return false;
  }, [
    viewingImage,
    translatePickerState.isOpen,
    confirmAction,
    showThemePicker,
    showDisappearingSheet,
    showMuteSheet,
    showSharedMedia,
    showOptionsDropdown,
    optionsMenuView,
    showSearchBar,
  ]);

  // Handle Escape key, browser popstate, and Capacitor Android hardware backbutton for open overlays
  useEffect(() => {
    if (!hasOpenOverlay) {
      if (historyPushedForOverlayRef.current) {
        historyPushedForOverlayRef.current = false;
        try {
          if (typeof window !== 'undefined' && window.history?.state?.liveconnectChatOverlay) {
            window.history.back();
          }
        } catch {
          // ignore
        }
      }
      return;
    }

    if (
      typeof window !== 'undefined' &&
      window.history?.pushState &&
      !historyPushedForOverlayRef.current
    ) {
      try {
        window.history.pushState(
          { ...(window.history.state || {}), liveconnectChatOverlay: true },
          ''
        );
        historyPushedForOverlayRef.current = true;
      } catch {
        // ignore
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeTopOverlay();
      }
    };

    const onPopState = () => {
      if (historyPushedForOverlayRef.current) {
        historyPushedForOverlayRef.current = false;
        closeTopOverlay();
      }
    };

    const onCordovaBack = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeTopOverlay();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('backbutton', onCordovaBack, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('backbutton', onCordovaBack, true);
    };
  }, [hasOpenOverlay, closeTopOverlay]);

  const handleJumpToSearchMatch = useCallback(
    async (targetMessage: Message, queryStr: string) => {
      setSearchHighlightQuery(queryStr);
      if (!messages.some((m) => m.id === targetMessage.id)) {
        await loadMessagesAround(targetMessage.id);
      }
      const tryScrollHighlight = (attempt: number) => {
        const el = document.getElementById(`msg-${targetMessage.id}`);
        if (el) {
          isProgrammaticScrollRef.current = false;
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-2', 'ring-amber-400', 'bg-amber-100/50', 'dark:bg-amber-900/40');
          setTimeout(() => {
            el.classList.remove('ring-2', 'ring-amber-400', 'bg-amber-100/50', 'dark:bg-amber-900/40');
          }, 2000);
          return;
        }
        if (attempt < 4) {
          setTimeout(() => tryScrollHighlight(attempt + 1), 80);
        }
      };
      setTimeout(() => tryScrollHighlight(0), 60);
    },
    [messages, loadMessagesAround]
  );

  if (!conversation) {
    return (
      <div className="flex-1 flex flex-col h-full bg-white dark:bg-neutral-900 items-center justify-center">
        <EmptyState type="no-conversation-selected" />
      </div>
    );
  }

  const handleSendMessage = async (content: string) => {
    if (!content.trim()) return;
    if (isBlocked || !canChat) return;

    isNearBottomRef.current = true;
    justSentRef.current = true;
    sendMessage(
      content,
      currentUser || undefined,
      otherUser?.id,
      otherUser || undefined
    );
    snapToBottom();
  };

  const handleClearMessages = async () => {
    await clearAllMessages();
    setConfirmAction(null);
    setShowOptionsDropdown(false);
    setOptionsMenuView('main');
    onShowToast?.('success', t('desc.chatCleared', 'Chat cleared for you'));
  };

  const handleDeleteConversation = async () => {
    if (onDeleteConversation && conversation) {
      onDeleteConversation(conversation.id);
    }
    setConfirmAction(null);
    setShowOptionsDropdown(false);
    setOptionsMenuView('main');
  };

  const handleBlockUserConfirm = async () => {
    if (!otherUser?.id || !onBlockUser || savingOption) return;
    setSavingOption(true);
    try {
      const ok = await onBlockUser(otherUser.id);
      if (ok) {
        onShowToast?.('info', t('desc.userBlocked', 'User blocked'));
        await checkLiveRelation();
      } else {
        onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
      }
    } finally {
      setSavingOption(false);
      setConfirmAction(null);
      setShowOptionsDropdown(false);
      setOptionsMenuView('main');
    }
  };

  const handleSelectMute = async (duration: ConversationMuteDuration) => {
    if (!conversation?.id || !onMuteConversations || savingOption) return;
    setSavingOption(true);
    try {
      const ok = await onMuteConversations([conversation.id], duration);
      if (ok) {
        onShowToast?.(
          'success',
          duration === 'off'
            ? t('desc.chatUnmuted', 'Notifications unmuted')
            : t('desc.chatMuted', 'Notifications muted')
        );
        setShowMuteSheet(false);
      } else {
        onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
      }
    } finally {
      setSavingOption(false);
    }
  };

  const handleSelectDisappearing = async (seconds: number) => {
    if (!conversation?.id || !onSetDisappearing || savingOption) return;
    if (seconds === liveDisappearingSeconds) {
      setShowDisappearingSheet(false);
      return;
    }
    const prev = liveDisappearingSeconds;
    setLiveDisappearingSeconds(seconds);
    setSavingOption(true);
    try {
      const res = await onSetDisappearing(conversation.id, seconds, currentUser);
      if (res?.ok) {
        setShowDisappearingSheet(false);
        await fetchMessages();
      } else {
        setLiveDisappearingSeconds(prev);
        onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
      }
    } finally {
      setSavingOption(false);
    }
  };

  const handleApplyChatTheme = async (themeId: string): Promise<boolean> => {
    if (!conversation?.id || !onSetChatTheme) return false;
    const prevTheme = liveThemeId;
    setLiveThemeId(themeId);
    const ok = await onSetChatTheme(conversation.id, themeId);
    if (!ok) {
      setLiveThemeId(prevTheme);
      onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
      return false;
    }
    return true;
  };

  const handleFollowAction = async () => {
    if (!otherUser || !currentUser || followLoading) return;
    setFollowLoading(true);
    try {
      if (onFollow) {
        const ok = await onFollow(otherUser);
        if (ok === false) {
          onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
          return;
        }
      } else if (isFirebaseSessionActive(currentUser.id)) {
        const followData = await followUserFs(currentUser.id, otherUser.id, currentUser, otherUser);
        if (followData.isMutual && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('liveconnect_conversation_created', {
              detail: {
                conversationId: followData.conversationId,
                conversation: followData.conversation,
                targetUserId: otherUser.id,
                targetProfile: otherUser,
              },
            })
          );
        }
      } else {
        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/relations/follow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUser.id,
            targetUserId: otherUser.id,
            userMeta: currentUser,
            targetMeta: otherUser,
          }),
        });
        const followData = await res.json().catch(() => null);
        if (!res.ok) {
          onShowToast?.('error', followData?.error || t('desc.actionFailed', 'Could not complete action'));
          return;
        }
        if (followData?.isMutual && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('liveconnect_conversation_created', {
              detail: {
                conversationId: followData.conversationId,
                conversation: followData.conversation,
                targetUserId: otherUser.id,
                targetProfile: otherUser,
              },
            })
          );
        }
      }

      await checkLiveRelation();
    } finally {
      setFollowLoading(false);
    }
  };

  const handleCancelRequestAction = async () => {
    if (!otherUser || !currentUser || followLoading) return;
    setFollowLoading(true);
    try {
      if (onCancelRequest) {
        const ok = await onCancelRequest(otherUser);
        if (ok === false) {
          onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
          return;
        }
      } else if (isFirebaseSessionActive(currentUser.id)) {
        await cancelFollowRequestFs(currentUser.id, otherUser.id);
      } else {
        const authHeaders = await getAuthHeaders();
        await fetch(`/api/relations/follow-request/${encodeURIComponent(otherUser.id)}`, {
          method: 'DELETE',
          headers: authHeaders,
        });
      }
      await checkLiveRelation();
    } finally {
      setFollowLoading(false);
    }
  };

  const handleUnfollowAction = async () => {
    if (!otherUser || !currentUser || followLoading) return;
    setFollowLoading(true);
    try {
      if (onUnfollow) {
        const ok = await onUnfollow(otherUser);
        if (ok === false) {
          onShowToast?.('error', t('desc.actionFailed', 'Could not complete action'));
          return;
        }
      } else if (isFirebaseSessionActive(currentUser.id)) {
        await unfollowUserFs(currentUser.id, otherUser.id);
      } else {
        const authHeaders = await getAuthHeaders();
        await fetch('/api/relations/unfollow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUser.id,
            targetUserId: otherUser.id,
          }),
        });
      }
      await checkLiveRelation();
    } finally {
      setFollowLoading(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-neutral-50 dark:bg-neutral-950 overflow-hidden relative">
      {/* Confirmation Modal */}
      {confirmAction && (
        <div
          onClick={() => setConfirmAction(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4"
          >
            <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
              {confirmAction === 'clear' ? (
                <Eraser className="w-6 h-6" />
              ) : confirmAction === 'block' ? (
                <Ban className="w-6 h-6" />
              ) : (
                <Trash2 className="w-6 h-6" />
              )}
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {confirmAction === 'clear'
                  ? t('desc.clearChatTitle', 'Clear Chat?')
                  : confirmAction === 'block'
                  ? t('desc.blockUserTitle', 'Block this user?')
                  : t('desc.deleteConversationTitle', 'Delete Conversation?')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {confirmAction === 'clear'
                  ? t(
                      'desc.clearChatBody',
                      'This clears messages for you only. New messages sent later will appear normally.'
                    )
                  : confirmAction === 'block'
                  ? t(
                      'desc.blockUserConfirm',
                      'Block this user? They will not be able to message or call you.'
                    )
                  : displayName}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                disabled={savingOption}
                onClick={() => setConfirmAction(null)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={savingOption}
                onClick={
                  confirmAction === 'clear'
                    ? handleClearMessages
                    : confirmAction === 'block'
                    ? handleBlockUserConfirm
                    : handleDeleteConversation
                }
                className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-md shadow-red-500/20 transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
              >
                {confirmAction === 'clear'
                  ? t('action.clearChat', 'Clear Chat')
                  : confirmAction === 'block'
                  ? t('action.block', 'Block')
                  : t('action.delete', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chat Header */}
      <header className="px-4 py-3 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between shadow-xs z-20">
        <div className="flex items-center gap-3 min-w-0">
          {/* Mobile Back Button */}
          <button
            onClick={onBack}
            className="md:hidden p-2 rounded-xl text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <ArrowLeft className="w-5 h-5 rtl:rotate-180" />
          </button>

          {/* Avatar */}
          <div
            onClick={() => {
              if (otherUser) {
                onOpenProfileView?.(otherUser);
              }
            }}
            className="cursor-pointer shrink-0"
          >
            <UserAvatar
              src={avatarUrl}
              name={displayName}
              id={otherUser?.id || conversation.id}
              className="w-10 h-10 border border-neutral-200 dark:border-neutral-700"
              showStatus
              isOnline={isOnline}
            />
          </div>

          {/* Details */}
          <div
            onClick={() => {
              if (otherUser) {
                onOpenProfileView?.(otherUser);
              }
            }}
            className="min-w-0 cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              <h3 className="font-bold text-sm text-neutral-900 dark:text-neutral-100 truncate hover:text-blue-600 transition-colors">
                {displayName}
              </h3>
              {otherUser?.is_verified && <VerifiedBadge size="sm" />}
              {isMuted && (
                <span
                  title={t('desc.chatMuted', 'Notifications muted')}
                  className="inline-flex items-center justify-center text-neutral-400 dark:text-neutral-500 shrink-0"
                >
                  <BellOff className="w-3.5 h-3.5" />
                </span>
              )}
              {disappearingBadge && (
                <span
                  title={t('action.disappearingMessages', 'Disappearing Messages')}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 shrink-0"
                >
                  <Timer className="w-2.5 h-2.5" />
                  <span>{disappearingBadge}</span>
                </span>
              )}
              {!isSelf && isMutual && !isBlocked ? (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0">
                  <UserCheck className="w-3 h-3" /> {t('action.mutual', 'Friends (Mutual)')}
                </span>
              ) : null}
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate flex items-center gap-1.5">
              {isSelf ? (
                <span className="text-blue-600 dark:text-blue-400 font-medium">
                  {t('status.personalNotes', 'Message yourself (Personal notes)')}
                </span>
              ) : isOnline ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  {t('status.online', 'Online')}
                </span>
              ) : (
                <span>{formatLastSeen(lastSeenString, isOnline)}</span>
              )}
              {username && !isSelf && username !== displayName && <span className="opacity-60 font-mono">@{username}</span>}
            </p>
          </div>
        </div>

        {/* Call Controls & Actions Dropdown */}
        <div className="flex items-center gap-1.5 shrink-0 relative">
          {isSelf ? (
            <button
              onClick={() => {
                if (!currentUser) return;
                onStartCall(currentUser, 'audio');
              }}
              title={t('action.callOtherDevice', 'Call Other Device')}
              className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>{t('action.callOtherDevice', 'Call Other Device')}</span>
            </button>
          ) : (
            <>
              {/* Audio Call Button */}
              <button
                onClick={() => {
                  if (!otherUser || !canCall) return;
                  onStartCall(otherUser, 'audio');
                }}
                title={isBlocked ? t('action.blocked', 'Blocked') : t('action.audioCall', 'Audio Call')}
                disabled={!otherUser || !canCall}
                className={cn(
                  'p-2.5 rounded-xl transition-all shadow-xs',
                  canCall
                    ? 'bg-neutral-100 dark:bg-neutral-800 hover:bg-emerald-500 hover:text-white dark:hover:bg-emerald-600 text-neutral-700 dark:text-neutral-200 hover:scale-105 active:scale-95 cursor-pointer'
                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-300 dark:text-neutral-600 cursor-not-allowed opacity-60'
                )}
              >
                <Phone className="w-4 h-4" />
              </button>

              {/* Video Call Button */}
              <button
                onClick={() => {
                  if (!otherUser || !canCall) return;
                  onStartCall(otherUser, 'video');
                }}
                title={isBlocked ? t('action.blocked', 'Blocked') : t('action.videoCall', 'Video Call')}
                disabled={!otherUser || !canCall}
                className={cn(
                  'p-2.5 rounded-xl transition-all shadow-xs flex items-center gap-1.5 font-medium text-xs px-3',
                  canCall
                    ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/20 hover:scale-105 active:scale-95 cursor-pointer'
                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-300 dark:text-neutral-600 cursor-not-allowed opacity-60'
                )}
              >
                <Video className="w-4 h-4" />
                <span className="hidden sm:inline">{t('label.call', 'Call')}</span>
              </button>
            </>
          )}

          {/* More Options Dropdown Toggle */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setOptionsMenuView('main');
                setShowOptionsDropdown((prev) => !prev);
              }}
              title={t('label.chatOptions', 'Chat Options')}
              className="p-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 transition-colors cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {/* Dropdown Menu */}
            {showOptionsDropdown && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => {
                    setShowOptionsDropdown(false);
                    setOptionsMenuView('main');
                  }}
                />
                <div className="absolute end-0 top-full mt-1.5 w-64 bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200 dark:border-neutral-800 shadow-xl py-1.5 z-30 animate-in fade-in slide-in-from-top-2 duration-150">
                  {optionsMenuView === 'main' ? (
                    <>
                      {/* 1. Search */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setShowSearchBar(true);
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <Search className="w-4 h-4 text-neutral-500 shrink-0" />
                        <span className="truncate">{t('action.search', 'Search')}</span>
                      </button>

                      {/* 2. Media, Links, Docs */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setShowSharedMedia(true);
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <ImageIcon className="w-4 h-4 text-blue-500 shrink-0" />
                        <span className="truncate">
                          {t('action.mediaLinksDocs', 'Media, Links, Docs')}
                        </span>
                      </button>

                      {/* 3. Mute Notifications (hidden in self-chat) */}
                      {!isSelf && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowOptionsDropdown(false);
                            setShowMuteSheet(true);
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            {isMuted ? (
                              <BellOff className="w-4 h-4 text-amber-500 shrink-0" />
                            ) : (
                              <Bell className="w-4 h-4 text-neutral-500 shrink-0" />
                            )}
                            <span className="truncate">
                              {t('action.muteNotifications', 'Mute Notifications')}
                            </span>
                          </span>
                          {isMuted && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 shrink-0">
                              {t('label.muted', 'Muted')}
                            </span>
                          )}
                        </button>
                      )}

                      {/* 4. Disappearing Messages */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setShowDisappearingSheet(true);
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Timer className="w-4 h-4 text-sky-500 shrink-0" />
                          <span className="truncate">
                            {t('action.disappearingMessages', 'Disappearing Messages')}
                          </span>
                        </span>
                        <span
                          className={cn(
                            'text-[10px] font-bold px-1.5 py-0.5 rounded-md shrink-0',
                            disappearingBadge
                              ? 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300'
                              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500'
                          )}
                        >
                          {disappearingBadge || t('disappearing.off', 'Off')}
                        </span>
                      </button>

                      {/* 5. Chat Theme */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setShowThemePicker(true);
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors border-b border-neutral-100 dark:border-neutral-800 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Palette className="w-4 h-4 text-purple-500 shrink-0" />
                          <span className="truncate">{t('action.chatTheme', 'Chat Theme')}</span>
                        </span>
                        <span
                          className="w-4 h-4 rounded-full border border-black/15 dark:border-white/20 shrink-0"
                          style={getChatThemeTilePreviewStyle(activeTheme, useDarkFeed)}
                        />
                      </button>

                      {/* 6. Auto-Translate (existing) */}
                      <button
                        type="button"
                        onClick={handleToggleAutoTranslate}
                        className="w-full px-3.5 py-2 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Languages className="w-4 h-4 text-indigo-500 shrink-0" />
                          <span className="truncate">{t('action.autoTranslate', 'Auto-Translate')}</span>
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold shrink-0',
                            translationSettings.autoTranslate
                              ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500'
                          )}
                        >
                          {translationSettings.autoTranslate && <Check className="w-2.5 h-2.5" />}
                          {translationSettings.autoTranslate ? 'ON' : 'OFF'}
                        </span>
                      </button>

                      {/* 7. Translate To (existing) */}
                      <button
                        type="button"
                        onClick={handleOpenChatTranslationLangPicker}
                        className="w-full px-3.5 py-2 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors border-b border-neutral-100 dark:border-neutral-800 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Globe className="w-4 h-4 text-sky-500 shrink-0" />
                          <span className="truncate">{t('action.translationLang', 'Translate To')}</span>
                        </span>
                        <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 truncate max-w-[92px]">
                          {activeTargetLang.flag} {activeTargetLang.nativeName}
                        </span>
                      </button>

                      {/* 8. More -> Sub-menu */}
                      <button
                        type="button"
                        onClick={() => setOptionsMenuView('more')}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                      >
                        <span className="truncate">{t('action.more', 'More')}</span>
                        <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0 rtl:rotate-180" />
                      </button>
                    </>
                  ) : (
                    <>
                      {/* More Sub-menu Header */}
                      <button
                        type="button"
                        onClick={() => setOptionsMenuView('main')}
                        className="w-full px-3.5 py-2 text-start text-xs font-bold text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 border-b border-neutral-100 dark:border-neutral-800 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                        <span>{t('action.more', 'More')}</span>
                      </button>

                      {/* Report (hidden in self-chat) */}
                      {!isSelf && otherUser && onReportUser && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowOptionsDropdown(false);
                            setOptionsMenuView('main');
                            onReportUser(otherUser, conversation.id);
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 flex items-center gap-2.5 transition-colors cursor-pointer"
                        >
                          <Flag className="w-4 h-4 shrink-0" />
                          <span>{t('action.report', 'Report')}</span>
                        </button>
                      )}

                      {/* Block (hidden in self-chat or already blocked) */}
                      {!isSelf && !isBlocked && otherUser && onBlockUser && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowOptionsDropdown(false);
                            setOptionsMenuView('main');
                            setConfirmAction('block');
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-2.5 transition-colors cursor-pointer"
                        >
                          <Ban className="w-4 h-4 shrink-0" />
                          <span>{t('action.block', 'Block')}</span>
                        </button>
                      )}

                      {/* Clear Chat */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setOptionsMenuView('main');
                          setConfirmAction('clear');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 transition-colors border-t border-neutral-100 dark:border-neutral-800 cursor-pointer"
                      >
                        <Eraser className="w-4 h-4 text-neutral-400 shrink-0" />
                        <span>{t('action.clearChat', 'Clear Chat')}</span>
                      </button>

                      {/* Delete */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowOptionsDropdown(false);
                          setOptionsMenuView('main');
                          setConfirmAction('delete');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-2.5 transition-colors border-t border-neutral-100 dark:border-neutral-800 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        <span>{t('action.delete', 'Delete')}</span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* In-Chat Search Bar */}
      {showSearchBar && (
        <ChatSearchBar
          conversationId={conversation.id}
          currentUserId={currentUser?.id}
          otherUserId={otherUser?.id}
          clearedAt={conversation.cleared_at}
          candidateIds={candidateIds}
          onSelectMatch={handleJumpToSearchMatch}
          onQueryChange={setSearchHighlightQuery}
          onClose={() => {
            setShowSearchBar(false);
            setSearchHighlightQuery('');
          }}
        />
      )}

      {/* Pinned Message Banner */}
      {pinnedMessage && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 px-4 py-2 flex items-center justify-between gap-2 text-xs shadow-xs z-10 animate-in fade-in slide-in-from-top duration-200">
          <div
            onClick={() => {
              const el = document.getElementById(`msg-${pinnedMessage.id}`);
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.classList.add('ring-2', 'ring-amber-400', 'bg-amber-100/50', 'dark:bg-amber-900/40');
                setTimeout(() => {
                  el.classList.remove('ring-2', 'ring-amber-400', 'bg-amber-100/50', 'dark:bg-amber-900/40');
                }, 2000);
              }
            }}
            className="flex items-center gap-2 min-w-0 cursor-pointer hover:opacity-80 transition-opacity flex-1"
          >
            <div className="p-1 rounded-md bg-amber-100 dark:bg-amber-900/80 text-amber-600 dark:text-amber-400 shrink-0">
              <Pin className="w-3.5 h-3.5 fill-amber-500" />
            </div>
            <div className="min-w-0 flex-1">
              <span className="font-bold text-amber-800 dark:text-amber-300 block text-[11px]">
                {t('label.pinnedMessage', 'Pinned Message')}
              </span>
              <p className="text-amber-900 dark:text-amber-200/90 truncate text-xs font-medium">
                {formatMessagePreview(pinnedMessage.content)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleUnpinMessage}
            className="p-1 rounded-lg text-amber-600 dark:text-amber-400 hover:bg-amber-200/50 dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
            title="Unpin message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Auto-Translate Active Banner */}
      {translationSettings.autoTranslate && (
        <div className="bg-indigo-50/90 dark:bg-indigo-950/40 border-b border-indigo-200/80 dark:border-indigo-800/50 px-4 py-1.5 flex items-center justify-between gap-2 text-xs z-10">
          <div className="flex items-center gap-2 min-w-0">
            <Languages className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="text-indigo-900 dark:text-indigo-200 truncate">
              {t('desc.autoTranslatingTo', 'Auto-translating to')}{' '}
              <strong>
                {activeTargetLang.flag} {activeTargetLang.nativeName}
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleOpenChatTranslationLangPicker}
              className="px-2 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-[11px] transition-colors cursor-pointer"
            >
              {t('action.change', 'Change')}
            </button>
            <button
              type="button"
              onClick={handleToggleAutoTranslate}
              className="p-1 rounded-lg text-indigo-600 dark:text-indigo-400 hover:bg-indigo-200/50 dark:hover:bg-indigo-900/50 transition-colors cursor-pointer"
              title="Turn off auto-translate"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Messages Feed + Background Theme Layer */}
      <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
        {isThemedFeed && (
          <ChatThemeBackground theme={activeTheme} isDarkMode={useDarkFeed} />
        )}
        <div
          ref={chatContainerRef}
          onScroll={handleContainerScroll}
          onWheel={() => {
            isProgrammaticScrollRef.current = false;
          }}
          onTouchMove={() => {
            isProgrammaticScrollRef.current = false;
          }}
          className="relative z-[1] flex-1 overflow-y-auto p-4 [scrollbar-gutter:stable] [overflow-anchor:none] bg-transparent transition-colors"
        >
        <div className="flex flex-col min-h-full">
          {/* Spacer pushing short message lists to bottom naturally without flex margin bugs */}
          <div className="flex-1 min-h-0 shrink-0" />

          {messages.length > 0 ? (
            <div className="space-y-1">
              {messages.map((msg, idx) => {
                const isMine = msg.sender_id === currentUser?.id;
                const prevMsg = messages[idx - 1];
                const showDateHeader = !prevMsg || isDifferentDay(prevMsg.created_at, msg.created_at);
                const showAvatar = !isMine && (!prevMsg || prevMsg.sender_id !== msg.sender_id || showDateHeader);

                return (
                  <React.Fragment key={msg.client_id || msg.id}>
                    {showDateHeader && (
                      <div className="flex items-center justify-center my-3 select-none">
                        <div
                          className={cn(
                            'px-3 py-1 rounded-full text-[11px] font-semibold shadow-2xs border backdrop-blur-xs',
                            activeTheme.forcesDarkFeed
                              ? 'bg-white/15 text-neutral-100 border-white/15'
                              : 'bg-neutral-200/90 dark:bg-neutral-800/90 text-neutral-600 dark:text-neutral-300 border-neutral-300/40 dark:border-neutral-700/60'
                          )}
                        >
                          {formatChatDateHeader(msg.created_at)}
                        </div>
                      </div>
                    )}
                    <MessageBubble
                      message={msg}
                      isMine={isMine}
                      showAvatar={showAvatar}
                      onDeleteMessage={handleDeleteMessageWithUnpin}
                      onStartCall={onStartCall}
                      onViewImage={handleViewImage}
                      otherUser={otherUser}
                      conversation={conversation}
                      onReplyMessage={handleReplyMessage}
                      onForwardMessage={onOpenForwardModal}
                      onPinMessage={handlePinMessage}
                      onReportMessage={!isSelf && otherUser && onReportUser ? handleReportMessage : undefined}
                      resolveReplyMessage={resolveReplyMessage}
                      isPinned={livePinnedMessageId === msg.id}
                      onOpenProfileView={onOpenProfileView}
                      shouldAnimate={msg.should_animate}
                      defaultTargetLang={activeTargetLang}
                      autoTranslate={translationSettings.autoTranslate}
                      onOpenTranslatePicker={handleOpenTranslatePicker}
                      chatTheme={isThemedFeed ? activeTheme : undefined}
                      highlightQuery={showSearchBar ? searchHighlightQuery : undefined}
                      onOpenBubblePicker={onOpenBubblePicker}
                    />
                  </React.Fragment>
                );
              })}
            </div>
          ) : loading ? (
            <div className="flex flex-col justify-end">
              <ChatSkeleton />
            </div>
          ) : error ? (
            <div className="p-6 text-center text-sm text-red-500 flex flex-col items-center justify-center my-auto gap-2">
              <AlertCircle className="w-6 h-6" />
              <span>{error}</span>
              <button
                onClick={fetchMessages}
                className="text-xs text-blue-600 hover:underline mt-2 font-medium cursor-pointer"
              >
                {t('action.tryAgain', 'Try Again')}
              </button>
            </div>
          ) : (
            <div
              className={cn(
                'my-auto flex flex-col items-center justify-center',
                activeTheme.forcesDarkFeed && '[&_h3]:text-neutral-200'
              )}
            >
              <EmptyState type="no-messages" />
            </div>
          )}

          {showTypingBubble && <TypingBubble user={otherUser} />}
          <div ref={messagesEndRef} className="h-0" />
        </div>
      </div>
      </div>

      {/* Footer Area */}
      <footer className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white dark:bg-neutral-900 border-t border-neutral-200 dark:border-neutral-800 space-y-2">
        {error && messages.length > 0 && (
          <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span className="flex-1">{error}</span>
          </div>
        )}
        {isBlocked ? (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 text-rose-500" />
              <span>{t('desc.communicationBlocked', 'Communication is blocked. You cannot send messages or make calls.')}</span>
            </div>
            {relationStatus?.isBlockedByMe && onUnblock && otherUser && (
              <button
                onClick={() => onUnblock(otherUser.id)}
                className="px-3 py-1 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow-xs transition-colors shrink-0 cursor-pointer"
              >
                {t('action.unblock', 'Unblock')}
              </button>
            )}
          </div>
        ) : !isSelf && !canChat ? (
          /* Case 2: Not Permitted to Chat (User has been unfollowed or not followed back) */
          <div className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700/80 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2.5 text-center sm:text-start">
              <div className="p-2 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <p className="font-bold text-neutral-900 dark:text-neutral-100">
                  {t('desc.mutualFollowRequired', 'Mutual follow required to call & chat')}
                </p>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  @{otherUser?.username || 'user'}
                </p>
              </div>
            </div>

            {/* Interactive Follow / Follow Back / Requested / Unfollow Action Button */}
            {otherUser && (
              <FollowButton
                currentUserId={currentUser?.id}
                targetUser={otherUser}
                followStatus={
                  (isFollowingUser
                    ? isFollowedByUser
                      ? 'mutual'
                      : 'following'
                    : isRequestedUser
                      ? 'requested'
                      : isFollowedByUser
                        ? 'followed_by'
                        : 'not_following') as FollowStatus
                }
                onFollow={async () => {
                  await handleFollowAction();
                }}
                onUnfollow={async () => {
                  await handleUnfollowAction();
                }}
                onCancelRequest={async () => {
                  await handleCancelRequestAction();
                }}
                size="sm"
              />
            )}
          </div>
        ) : (
          /* Active Messaging Form with Rich Inputs (Photos, Voice Notes, Stickers, Text) */
          <div className="space-y-2">
            {/* Optional gentle Follow Back banner if user is followed but hasn't followed back */}
            {!isSelf && isFollowedByUser && !isFollowingUser && !isRequestedUser && (
              <div className="px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200/60 dark:border-blue-900/40 flex items-center justify-between text-xs">
                <span className="text-[11px] text-blue-700 dark:text-blue-300 font-medium">
                  @{otherUser?.username || 'user'}
                </span>
                <button
                  type="button"
                  onClick={handleFollowAction}
                  disabled={followLoading}
                  className="px-2.5 py-1 text-[11px] font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-all cursor-pointer shrink-0"
                >
                  {followLoading ? '...' : t('action.followBack', 'Follow Back')}
                </button>
              </div>
            )}

            <ChatInput
              onSendMessage={handleSendMessage}
              displayName={displayName}
              disabled={!canChat || isBlocked}
              sending={false}
              onTyping={sendTypingSignal}
              conversation={conversation}
              replyingToMessage={replyingToMessage}
              onCancelReply={() => setReplyingToMessage(null)}
              defaultTargetLang={activeTargetLang}
              onOpenTranslatePicker={handleOpenTranslatePicker}
            />
          </div>
        )}
      </footer>

      {/* Fullscreen Lightbox Image Viewer */}
      <ImageViewerModal
        imageUrl={viewingImage?.url || null}
        caption={viewingImage?.caption}
        onClose={() => setViewingImage(null)}
      />

      {/* All 106+ Languages Message Translation Picker Modal */}
      <TranslateLanguageModal
        isOpen={translatePickerState.isOpen}
        selectedLanguageCode={translatePickerState.selectedCode}
        title={translatePickerState.title}
        onSelectLanguage={(lang) => {
          translatePickerState.onPicked?.(lang);
        }}
        onClose={() =>
          setTranslatePickerState((prev) => ({
            ...prev,
            isOpen: false,
          }))
        }
      />

      {/* Media, Links, Docs Modal */}
      <SharedMediaModal
        isOpen={showSharedMedia}
        conversationId={conversation.id}
        currentUserId={currentUser?.id}
        otherUserId={otherUser?.id}
        partnerName={displayName}
        clearedAt={conversation.cleared_at}
        candidateIds={candidateIds}
        onOpenImage={handleViewImage}
        onClose={() => setShowSharedMedia(false)}
      />

      {/* Mute Notifications Bottom Sheet / Modal */}
      {showMuteSheet && (
        <div
          onClick={() => setShowMuteSheet(false)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            <div className="px-5 py-4 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <BellOff className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-neutral-900 dark:text-neutral-100">
                    {t('action.muteNotifications', 'Mute Notifications')}
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate max-w-[200px]">
                    {displayName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMuteSheet(false)}
                className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-2 space-y-1">
              {CONV_MUTE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingOption}
                  onClick={() => void handleSelectMute(opt.id)}
                  className="w-full px-4 py-3 text-start text-sm font-medium text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-2xl flex items-center justify-between transition-colors cursor-pointer disabled:opacity-60"
                >
                  <span>{t(opt.labelKey, opt.defaultLabel)}</span>
                </button>
              ))}
              {isMuted && (
                <button
                  type="button"
                  disabled={savingOption}
                  onClick={() => void handleSelectMute('off')}
                  className="w-full px-4 py-3 text-start text-sm font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-2xl flex items-center gap-2 transition-colors border-t border-neutral-100 dark:border-neutral-800 mt-1 cursor-pointer disabled:opacity-60"
                >
                  <Bell className="w-4 h-4" />
                  <span>{t('action.unmute', 'Unmute')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Disappearing Messages Bottom Sheet / Modal */}
      {showDisappearingSheet && (
        <div
          onClick={() => setShowDisappearingSheet(false)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            <div className="px-5 py-4 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                  <Timer className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-neutral-900 dark:text-neutral-100">
                    {t('action.disappearingMessages', 'Disappearing Messages')}
                  </h3>
                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    {t('desc.disappearingAppliesNew', 'Applies to new messages sent in this chat.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDisappearingSheet(false)}
                className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-2 space-y-1">
              {DISAPPEARING_OPTIONS.map((opt) => {
                const selected = liveDisappearingSeconds === opt.seconds;
                return (
                  <button
                    key={opt.seconds}
                    type="button"
                    disabled={savingOption}
                    onClick={() => void handleSelectDisappearing(opt.seconds)}
                    className={cn(
                      'w-full px-4 py-3 text-start text-sm font-medium rounded-2xl flex items-center justify-between transition-colors cursor-pointer disabled:opacity-60',
                      selected
                        ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-semibold'
                        : 'text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                    )}
                  >
                    <span>{t(opt.labelKey, opt.defaultLabel)}</span>
                    {selected && <Check className="w-4 h-4 text-sky-600 dark:text-sky-400" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Chat Theme Picker Modal */}
      <ChatThemePickerModal
        isOpen={showThemePicker}
        currentThemeId={liveThemeId}
        onApply={handleApplyChatTheme}
        onClose={() => setShowThemePicker(false)}
      />
    </div>
  );
};
