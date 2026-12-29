import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search,
  MessageSquarePlus,
  Trash2,
  Pin,
  PinOff,
  Bell,
  BellOff,
  Eraser,
  Ban,
  UserPlus,
  X,
} from 'lucide-react';
import {
  Conversation,
  ConversationMuteDuration,
  Message,
  Profile,
  CallType,
  UserRelationStatus,
  ReportedMessageContext,
  OfficialMessage,
} from '@/src/types';
import { ConversationItem } from '../chat/ConversationItem';
import {
  ConversationActionMenu,
  ActionMenuTargetKind,
} from '../chat/ConversationActionMenu';
import { ChatWindow } from '../chat/ChatWindow';
import { FriendActionHandlers } from '../profile/AddFriendButton';
import { OfficialChatWindow } from '../chat/OfficialChatWindow';
import { ConversationSkeleton } from '../ui/LoadingSkeleton';
import { EmptyState } from '../ui/EmptyState';
import { VerifiedBadge } from '../ui/VerifiedBadge';
import { Toast } from '../ui/Toast';
import { PullToRefresh } from '../ui/PullToRefresh';
import { OFFICIAL_CHAT_ID } from '@/src/hooks/useOfficialChat';
import { isConversationMuted } from '@/src/lib/conversationState';
import { cn, formatDate } from '@/src/lib/utils';
import { useLanguage } from '@/src/lib/LanguageContext';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';

export interface OfficialChatTabState {
  messages: OfficialMessage[];
  lastMessage: OfficialMessage | null;
  unreadCount: number;
  isVisible: boolean;
  loading: boolean;
  canManageOfficialChat?: boolean;
  onMarkAsRead: () => Promise<void>;
  onDeleteMessageForMe: (messageId: string) => Promise<void>;
  onClearChatForMe: () => Promise<void>;
  onRefresh?: () => Promise<void>;
}

interface MessagesTabProps extends FriendActionHandlers {
  conversations: Conversation[];
  activeConversationId: string | null;
  loading: boolean;
  currentUser: Profile | null;
  officialChat?: OfficialChatTabState;
  onSelectConversation: (id: string | null) => void;
  onOpenSearch: () => void;
  onOpenAddFriends?: () => void;
  onOpenFriendRequests?: () => void;
  incomingRequestsCount?: number;
  onOpenForwardModal?: (message: any) => void;
  onStartCall: (peer: Profile, type: CallType) => void;
  onOpenProfileView: (profile: Profile) => void;
  onDeleteConversation?: (conversationId: string) => void;
  onPinConversations?: (
    conversationIds: string[],
    pinned: boolean
  ) => Promise<{
    ok: boolean;
    pinnedIds: string[];
    skippedCount: number;
    maxReached: boolean;
    message?: string;
  }>;
  onMuteConversations?: (
    conversationIds: string[],
    duration: ConversationMuteDuration
  ) => Promise<boolean>;
  onClearConversations?: (conversationIds: string[]) => Promise<boolean>;
  onBatchDeleteConversations?: (conversationIds: string[]) => Promise<boolean>;
  onBlockUser?: (peerId: string) => Promise<boolean>;
  onSetDisappearing?: (
    conversationId: string,
    seconds: number,
    senderProfile?: Profile | null
  ) => Promise<{ ok: boolean; systemMessage?: Message }>;
  onSetChatTheme?: (conversationId: string, themeId: string) => Promise<boolean>;
  isUserOnline: (profile?: Profile | null) => boolean;
  getUserLastSeen: (profile?: Profile | null) => string;
  getRelationStatus?: (userId: string) => UserRelationStatus;
  onUnblock?: (peerId: string) => Promise<boolean>;
  onReportUser?: (
    peer: Profile,
    conversationId?: string,
    reportedMessage?: ReportedMessageContext
  ) => void;
  onOpenBubblePicker?: () => void;
  onRefresh?: () => Promise<void> | void;
}

type ActionMenuState =
  | {
      kind: 'official';
      anchorPoint: { x: number; y: number };
      initialView: 'menu' | 'mute';
      conversation?: null;
    }
  | {
      kind: 'direct' | 'family' | 'group';
      conversation: Conversation;
      anchorPoint: { x: number; y: number };
      initialView: 'menu' | 'mute';
    }
  | {
      kind: 'bulk';
      anchorPoint: { x: number; y: number };
      initialView: 'mute';
      conversation?: null;
    };

export const MessagesTab: React.FC<MessagesTabProps> = ({
  conversations,
  activeConversationId,
  loading,
  currentUser,
  officialChat,
  onSelectConversation,
  onOpenSearch,
  onOpenAddFriends,
  onOpenFriendRequests,
  incomingRequestsCount = 0,
  onOpenForwardModal,
  onStartCall,
  onOpenProfileView,
  onDeleteConversation,
  onPinConversations,
  onMuteConversations,
  onClearConversations,
  onBatchDeleteConversations,
  onBlockUser,
  onSetDisappearing,
  onSetChatTheme,
  isUserOnline,
  getUserLastSeen,
  getRelationStatus,
  onUnblock,
  onReportUser,
  onOpenBubblePicker,
  onSendFriendRequest,
  onCancelFriendRequest,
  onRespondFriendRequest,
  onRemoveFriend,
  onRefresh,
}) => {
  const { t } = useLanguage();
  const [searchQuery, setSearchQuery] = useState('');
  const [convToDelete, setConvToDelete] = useState<Conversation | null>(null);
  const [confirmDeleteOfficial, setConfirmDeleteOfficial] = useState(false);

  // Action menu & confirmation dialogs
  const [actionMenu, setActionMenu] = useState<ActionMenuState | null>(null);
  const [clearTarget, setClearTarget] = useState<
    | { kind: 'official' }
    | { kind: 'single'; conversation: Conversation }
    | { kind: 'bulk'; ids: string[] }
    | null
  >(null);
  const [convToBlock, setConvToBlock] = useState<Conversation | null>(null);
  const [bulkDeleteIds, setBulkDeleteIds] = useState<string[] | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Multi-select mode state
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Toast feedback
  const [toastState, setToastState] = useState<{
    type: 'info' | 'success' | 'error';
    message: string;
  } | null>(null);

  // Official chat long press refs (600ms, 8px cancel tolerance)
  const officialPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const officialLongPressTriggeredRef = useRef(false);
  const officialTouchLongPressAtRef = useRef(0);
  const officialStartPosRef = useRef<{ x: number; y: number } | null>(null);

  const showToast = useCallback((type: 'info' | 'success' | 'error', message: string) => {
    setToastState({ type, message });
  }, []);

  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToastState(null), 3400);
    return () => clearTimeout(timer);
  }, [toastState]);

  const isOfficialActive = Boolean(
    activeConversationId === OFFICIAL_CHAT_ID && officialChat?.isVisible
  );

  const activeConversation =
    conversations.find(
      (c) =>
        c.id === activeConversationId ||
        (c as any).original_id === activeConversationId ||
        c.other_member?.id === activeConversationId
    ) || null;
  const activePeerId = activeConversation?.other_member?.id;
  const activeRelationStatus =
    activePeerId && getRelationStatus ? getRelationStatus(activePeerId) : undefined;

  const hasActiveChatOnMobile = Boolean(
    isOfficialActive || (activeConversationId && activeConversation)
  );

  const q = searchQuery.trim().toLowerCase();

  const showPinnedOfficialRow = Boolean(
    officialChat?.isVisible &&
      (!q ||
        'liveconnect official account'.includes(q) ||
        (officialChat.lastMessage?.text || '').toLowerCase().includes(q))
  );

  const filteredConversations = useMemo(
    () =>
      conversations.filter((c) => {
        if (!q) return true;
        const name = c.other_member?.display_name || '';
        const uname = c.other_member?.username || '';
        const lastContent = c.last_message?.content || '';
        return (
          name.toLowerCase().includes(q) ||
          uname.toLowerCase().includes(q) ||
          lastContent.toLowerCase().includes(q)
        );
      }),
    [conversations, q]
  );

  // Eligible conversations for multi-select (excludes Official Chat)
  const eligibleIds = useMemo(
    () =>
      filteredConversations
        .filter((c) => c.id !== OFFICIAL_CHAT_ID)
        .map((c) => c.id),
    [filteredConversations]
  );

  const allEligibleSelected =
    eligibleIds.length > 0 && eligibleIds.every((id) => selectedIds.has(id));

  // Prune any selected IDs that are no longer in the list
  useEffect(() => {
    if (!multiSelectMode) return;
    const availableSet = new Set(conversations.map((c) => c.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (availableSet.has(id) && id !== OFFICIAL_CHAT_ID) {
          next.add(id);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [conversations, multiSelectMode]);

  const exitMultiSelect = useCallback(() => {
    setMultiSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  const enterMultiSelect = useCallback((initialSelection: string[]) => {
    const cleanIds = initialSelection.filter((id) => id && id !== OFFICIAL_CHAT_ID);
    setSelectedIds(new Set(cleanIds));
    setMultiSelectMode(true);
  }, []);

  useBackHandler(
    multiSelectMode && !actionMenu && !clearTarget && !bulkDeleteIds,
    exitMultiSelect,
    BACK_PRIORITY.SUB_MODE
  );

  useBackHandler(
    Boolean(convToDelete || bulkDeleteIds || clearTarget || convToBlock || confirmDeleteOfficial),
    () => {
      setConvToDelete(null);
      setBulkDeleteIds(null);
      setClearTarget(null);
      setConvToBlock(null);
      setConfirmDeleteOfficial(false);
    },
    BACK_PRIORITY.TOP_OVERLAY
  );

  useEffect(() => {
    return () => {
      if (officialPressTimerRef.current) {
        clearTimeout(officialPressTimerRef.current);
      }
    };
  }, []);

  const toggleConversationSelected = (convId: string) => {
    if (convId === OFFICIAL_CHAT_ID) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(convId)) {
        next.delete(convId);
      } else {
        next.add(convId);
      }
      return next;
    });
  };

  const toggleSelectAllEligible = () => {
    if (allEligibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(eligibleIds));
    }
  };

  // Official chat long press handlers
  const clearOfficialPressTimer = () => {
    if (officialPressTimerRef.current) {
      clearTimeout(officialPressTimerRef.current);
      officialPressTimerRef.current = null;
    }
    officialStartPosRef.current = null;
  };

  const startOfficialPress = (x: number, y: number, isTouch: boolean) => {
    if (multiSelectMode) return;
    officialLongPressTriggeredRef.current = false;
    officialStartPosRef.current = { x, y };
    if (officialPressTimerRef.current) clearTimeout(officialPressTimerRef.current);
    officialPressTimerRef.current = setTimeout(() => {
      officialLongPressTriggeredRef.current = true;
      if (isTouch) officialTouchLongPressAtRef.current = Date.now();
      officialPressTimerRef.current = null;
      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate?.(40);
        }
      } catch {
        // ignore
      }
      setActionMenu({
        kind: 'official',
        anchorPoint: { x, y },
        initialView: 'menu',
        conversation: null,
      });
    }, 600);
  };

  // Action handlers
  const handlePinToggleIds = async (ids: string[], nextPinned: boolean) => {
    if (!onPinConversations || ids.length === 0) return;
    const res = await onPinConversations(ids, nextPinned);
    if (!res.ok && res.maxReached) {
      showToast('error', t('desc.maxPinnedChats', 'You can pin up to 3 chats'));
      return;
    }
    if (res.ok && res.maxReached && res.skippedCount > 0 && res.pinnedIds.length > 0) {
      showToast(
        'info',
        t('desc.bulkPinnedSummary', 'Pinned {pinned} chat(s). You can pin up to 3 chats.', {
          pinned: res.pinnedIds.length,
        })
      );
    }
    if (multiSelectMode) {
      exitMultiSelect(false);
    }
  };

  const handleMuteIds = async (ids: string[], duration: ConversationMuteDuration) => {
    if (!onMuteConversations || ids.length === 0) return;
    const ok = await onMuteConversations(ids, duration);
    if (ok) {
      showToast(
        'info',
        duration === 'off'
          ? t('desc.chatUnmuted', 'Notifications unmuted')
          : t('desc.chatMuted', 'Notifications muted')
      );
    }
    if (multiSelectMode) {
      exitMultiSelect(false);
    }
  };

  const confirmClearAction = async () => {
    if (!clearTarget || busyAction) return;
    setBusyAction(true);
    try {
      if (clearTarget.kind === 'official') {
        if (officialChat) {
          await officialChat.onClearChatForMe();
          showToast('success', t('desc.chatCleared', 'Chat cleared'));
        }
      } else if (clearTarget.kind === 'single') {
        if (onClearConversations) {
          await onClearConversations([clearTarget.conversation.id]);
          showToast('success', t('desc.chatCleared', 'Chat cleared'));
        }
      } else if (clearTarget.kind === 'bulk') {
        if (onClearConversations && clearTarget.ids.length > 0) {
          await onClearConversations(clearTarget.ids);
          showToast('success', t('desc.chatCleared', 'Chat cleared'));
        }
        exitMultiSelect(false);
      }
    } finally {
      setBusyAction(false);
      setClearTarget(null);
    }
  };

  const confirmBlockAction = async () => {
    if (!convToBlock?.other_member?.id || !onBlockUser || busyAction) return;
    setBusyAction(true);
    try {
      await onBlockUser(convToBlock.other_member.id);
      if (activeConversationId === convToBlock.id) {
        onSelectConversation(null);
      }
    } finally {
      setBusyAction(false);
      setConvToBlock(null);
    }
  };

  const confirmBulkDeleteAction = async () => {
    if (!bulkDeleteIds || bulkDeleteIds.length === 0 || busyAction) return;
    setBusyAction(true);
    try {
      if (onBatchDeleteConversations) {
        await onBatchDeleteConversations(bulkDeleteIds);
      } else if (onDeleteConversation) {
        for (const id of bulkDeleteIds) {
          onDeleteConversation(id);
        }
      }
      exitMultiSelect(false);
    } finally {
      setBusyAction(false);
      setBulkDeleteIds(null);
    }
  };

  const confirmDelete = () => {
    if (convToDelete && onDeleteConversation) {
      onDeleteConversation(convToDelete.id);
      setConvToDelete(null);
    }
  };

  const confirmOfficialDelete = async () => {
    if (!officialChat) return;
    await officialChat.onClearChatForMe();
    setConfirmDeleteOfficial(false);
    if (activeConversationId === OFFICIAL_CHAT_ID) {
      onSelectConversation(null);
    }
  };

  // Multi-select aggregate state for Pin & Mute buttons
  const selectedConvs = useMemo(
    () => conversations.filter((c) => selectedIds.has(c.id)),
    [conversations, selectedIds]
  );
  const allSelectedPinned =
    selectedConvs.length > 0 && selectedConvs.every((c) => Boolean(c.is_pinned));
  const allSelectedMuted =
    selectedConvs.length > 0 && selectedConvs.every((c) => isConversationMuted(c));

  const getRowTargetKind = (conv: Conversation): ActionMenuTargetKind => {
    if (conv.type === 'family') return 'family';
    if (conv.type === 'group') return 'group';
    return 'direct';
  };

  const officialPreviewText = (() => {
    const last = officialChat?.lastMessage;
    if (!last) return 'Official updates from LiveConnect';
    if (last.text?.trim()) return last.imageUrl ? `📷 ${last.text.trim()}` : last.text.trim();
    if (last.imageUrl) return '📷 Photo';
    return 'Official updates from LiveConnect';
  })();

  return (
    <div className="flex-1 flex min-h-0 min-w-0 h-full overflow-hidden relative">
      {/* Delete Conversation Confirmation Modal (Single) */}
      {convToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {t('desc.deleteConversationTitle', 'Delete Conversation?')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {convToDelete.other_member?.display_name ||
                  convToDelete.other_member?.username ||
                  'User'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConvToDelete(null)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-md shadow-red-500/20 transition-all active:scale-95 cursor-pointer"
              >
                {t('action.delete', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Conversations Confirmation Modal */}
      {bulkDeleteIds && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {t('desc.bulkDeleteTitle', 'Delete {count} chats?', {
                  count: bulkDeleteIds.length,
                })}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {t(
                  'desc.clearChatConfirm',
                  'This clears messages for you only. New messages sent later will appear normally.'
                )}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setBulkDeleteIds(null)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={confirmBulkDeleteAction}
                className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-md shadow-red-500/20 transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                {t('action.delete', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clear Chat Confirmation Modal (Single, Official, or Bulk) */}
      {clearTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 flex items-center justify-center mx-auto">
              <Eraser className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {clearTarget.kind === 'bulk'
                  ? t('desc.bulkClearTitle', 'Clear {count} chats?', {
                      count: clearTarget.ids.length,
                    })
                  : t('desc.clearChatTitle', 'Clear Chat?')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {t(
                  'desc.clearChatConfirm',
                  'This clears messages for you only. New messages sent later will appear normally.'
                )}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setClearTarget(null)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={confirmClearAction}
                className="py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                {t('action.clearChat', 'Clear Chat')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Block User Confirmation Modal */}
      {convToBlock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <Ban className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                {t('desc.blockUserConfirmTitle', 'Block this user?')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {t(
                  'desc.blockUserConfirmDesc',
                  'Block this user? They will not be able to message you.'
                )}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setConvToBlock(null)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={confirmBlockAction}
                className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-md shadow-red-500/20 transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                {t('action.block', 'Block')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Official Chat (Own Side Only) Modal */}
      {confirmDeleteOfficial && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                Delete LiveConnect Official Chat?
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                This clears the chat on your side only. If LiveConnect sends a new message later, it will appear again with only the new message.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteOfficial(false)}
                className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                {t('action.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={confirmOfficialDelete}
                className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-500/20 transition-all active:scale-95 cursor-pointer"
              >
                Delete for Me
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Long Press / Context Menu */}
      {actionMenu && (
        <ConversationActionMenu
          isOpen
          initialView={actionMenu.initialView}
          targetKind={actionMenu.kind}
          conversation={actionMenu.conversation}
          anchorPoint={actionMenu.anchorPoint}
          selectedCount={selectedIds.size}
          onClose={() => setActionMenu(null)}
          onPinToggle={
            actionMenu.kind !== 'official' && actionMenu.kind !== 'bulk' && actionMenu.conversation
              ? () => {
                  const conv = actionMenu.conversation;
                  void handlePinToggleIds([conv.id], !conv.is_pinned);
                }
              : undefined
          }
          onMuteSelect={(duration) => {
            if (actionMenu.kind === 'bulk') {
              void handleMuteIds(Array.from(selectedIds), duration);
            } else if (actionMenu.conversation) {
              void handleMuteIds([actionMenu.conversation.id], duration);
            }
          }}
          onUnmute={
            actionMenu.kind !== 'official' && actionMenu.kind !== 'bulk' && actionMenu.conversation
              ? () => {
                  void handleMuteIds([actionMenu.conversation.id], 'off');
                }
              : undefined
          }
          onClearChat={() => {
            if (actionMenu.kind === 'official') {
              setClearTarget({ kind: 'official' });
            } else if (actionMenu.conversation) {
              setClearTarget({ kind: 'single', conversation: actionMenu.conversation });
            }
          }}
          onSelectAll={
            actionMenu.kind !== 'official' && actionMenu.kind !== 'bulk'
              ? () => enterMultiSelect(eligibleIds)
              : undefined
          }
          onBlock={
            actionMenu.kind === 'direct' && actionMenu.conversation?.other_member?.id
              ? () => setConvToBlock(actionMenu.conversation)
              : undefined
          }
          onDelete={() => {
            if (actionMenu.kind === 'official') {
              setConfirmDeleteOfficial(true);
            } else if (actionMenu.kind === 'direct' && actionMenu.conversation) {
              setConvToDelete(actionMenu.conversation);
            }
          }}
        />
      )}

      {/* Conversation List Column */}
      <div
        className={`${
          hasActiveChatOnMobile ? 'hidden md:flex' : 'flex'
        } flex-col w-full md:w-80 lg:w-96 min-h-0 min-w-0 h-full bg-white dark:bg-neutral-900 border-e border-neutral-200 dark:border-neutral-800 shrink-0`}
      >
        {/* Header: Standard vs Multi-Select Action Bar */}
        {multiSelectMode ? (
          <div className="p-3.5 border-b border-neutral-200 dark:border-neutral-800 bg-blue-50/70 dark:bg-blue-950/20 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => exitMultiSelect(false)}
                aria-label={t('action.close', 'Close')}
                className="p-2 rounded-xl text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate tabular-nums">
                {t('desc.selectedCount', '{count} selected', { count: selectedIds.size })}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={toggleSelectAllEligible}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-100/70 dark:hover:bg-blue-900/40 transition-colors cursor-pointer"
              >
                {allEligibleSelected
                  ? t('action.deselectAll', 'Deselect all')
                  : t('action.selectAll', 'Select all')}
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() =>
                  void handlePinToggleIds(Array.from<string>(selectedIds), !allSelectedPinned)
                }
                title={
                  allSelectedPinned
                    ? t('action.unpinChat', 'Unpin')
                    : t('action.pinChat', 'Pin')
                }
                aria-label={
                  allSelectedPinned
                    ? t('action.unpinChat', 'Unpin')
                    : t('action.pinChat', 'Pin')
                }
                className="p-2 rounded-xl text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors cursor-pointer"
              >
                {allSelectedPinned ? (
                  <PinOff className="w-4 h-4" />
                ) : (
                  <Pin className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={(e) => {
                  const ids = Array.from<string>(selectedIds);
                  if (allSelectedMuted) {
                    void handleMuteIds(ids, 'off');
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setActionMenu({
                      kind: 'bulk',
                      initialView: 'mute',
                      anchorPoint: { x: rect.left, y: rect.bottom + 6 },
                      conversation: null,
                    });
                  }
                }}
                title={
                  allSelectedMuted
                    ? t('action.unmute', 'Unmute')
                    : t('action.mute', 'Mute')
                }
                aria-label={
                  allSelectedMuted
                    ? t('action.unmute', 'Unmute')
                    : t('action.mute', 'Mute')
                }
                className="p-2 rounded-xl text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors cursor-pointer"
              >
                {allSelectedMuted ? (
                  <Bell className="w-4 h-4" />
                ) : (
                  <BellOff className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() =>
                  setClearTarget({ kind: 'bulk', ids: Array.from<string>(selectedIds) })
                }
                title={t('action.clearChat', 'Clear Chat')}
                aria-label={t('action.clearChat', 'Clear Chat')}
                className="p-2 rounded-xl text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Eraser className="w-4 h-4" />
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => setBulkDeleteIds(Array.from<string>(selectedIds))}
                title={t('action.delete', 'Delete')}
                aria-label={t('action.delete', 'Delete')}
                className="p-2 rounded-xl text-red-600 dark:text-red-400 hover:bg-red-100/70 dark:hover:bg-red-950/50 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
            <div>
              <h2 className="text-xl font-extrabold text-neutral-900 dark:text-neutral-100 tracking-tight">
                {t('title.messages', 'Messages')}
              </h2>
              <p className="text-xs text-neutral-500 font-medium">
                {conversations.length} • {t('nav.messages', 'Messages')}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {onOpenAddFriends && (
                <button
                  type="button"
                  onClick={onOpenAddFriends}
                  title="Add Friends"
                  aria-label="Add Friends"
                  className="relative p-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 transition-all hover:scale-105 active:scale-95 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  {incomingRequestsCount > 0 && (
                    <span className="absolute -top-1 -end-1 min-w-4 h-4 px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums ring-2 ring-white dark:ring-neutral-900">
                      {incomingRequestsCount > 9 ? '9+' : incomingRequestsCount}
                    </span>
                  )}
                </button>
              )}
              <button
                onClick={onOpenSearch}
                title={t('action.newChat', 'New Chat')}
                className="p-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-500/20 transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                <MessageSquarePlus className="w-4 h-4" />
                <span>{t('action.newChat', 'New Chat')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Search Filter Input */}
        <div className="px-4 py-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={t('desc.searchConversations', 'Search conversations...')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full ps-9 pe-3.5 py-2 text-base rounded-xl bg-neutral-100 dark:bg-neutral-800/80 border border-transparent focus:border-neutral-300 dark:focus:border-neutral-700 text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 focus:outline-none focus:bg-white dark:focus:bg-neutral-900 transition-all"
            />
          </div>
        </div>

        {/* Conversation Items List */}
        <PullToRefresh
          onRefresh={onRefresh}
          disabled={multiSelectMode}
          className="flex-1 min-h-0 overflow-y-auto px-2 py-1 pb-4"
        >
          <div className="space-y-1">
          {/* Pending Incoming Friend Requests Banner */}
          {incomingRequestsCount > 0 && !multiSelectMode && (onOpenFriendRequests || onOpenAddFriends) && (
            <button
              type="button"
              onClick={onOpenFriendRequests || onOpenAddFriends}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-blue-50 hover:bg-blue-100/80 dark:bg-blue-950/35 dark:hover:bg-blue-950/55 border border-blue-200/80 dark:border-blue-800/50 flex items-center justify-between gap-2.5 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <UserPlus className="w-4 h-4" />
                </div>
                <div className="text-start min-w-0">
                  <p className="text-xs font-bold text-blue-900 dark:text-blue-200 truncate">
                    Friend Requests
                  </p>
                  <p className="text-[11px] text-blue-700/80 dark:text-blue-300/80 truncate">
                    {incomingRequestsCount === 1
                      ? '1 pending request'
                      : `${incomingRequestsCount} pending requests`}
                  </p>
                </div>
              </div>
              <span className="min-w-5 h-5 px-1.5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center tabular-nums shrink-0">
                {incomingRequestsCount > 99 ? '99+' : incomingRequestsCount}
              </span>
            </button>
          )}

          {/* Pinned Verified Official LiveConnect Chat (excluded from multi-select) */}
          {showPinnedOfficialRow && officialChat && (
            <div
              role="button"
              tabIndex={0}
              onClick={(e) => {
                if (officialLongPressTriggeredRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  officialLongPressTriggeredRef.current = false;
                  return;
                }
                if (multiSelectMode) return;
                onSelectConversation(OFFICIAL_CHAT_ID);
              }}
              onKeyDown={(e) => {
                if (multiSelectMode) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectConversation(OFFICIAL_CHAT_ID);
                }
              }}
              onTouchStart={(e) => {
                if (e.touches.length === 1) {
                  startOfficialPress(e.touches[0].clientX, e.touches[0].clientY, true);
                }
              }}
              onTouchMove={(e) => {
                if (!officialStartPosRef.current || !e.touches[0]) return;
                const dx = Math.abs(e.touches[0].clientX - officialStartPosRef.current.x);
                const dy = Math.abs(e.touches[0].clientY - officialStartPosRef.current.y);
                if (dx > 8 || dy > 8) clearOfficialPressTimer();
              }}
              onTouchEnd={clearOfficialPressTimer}
              onTouchCancel={clearOfficialPressTimer}
              onMouseDown={(e) => {
                if (e.button === 0) startOfficialPress(e.clientX, e.clientY, false);
              }}
              onMouseMove={(e) => {
                if (!officialStartPosRef.current) return;
                const dx = Math.abs(e.clientX - officialStartPosRef.current.x);
                const dy = Math.abs(e.clientY - officialStartPosRef.current.y);
                if (dx > 8 || dy > 8) clearOfficialPressTimer();
              }}
              onMouseUp={clearOfficialPressTimer}
              onMouseLeave={clearOfficialPressTimer}
              onContextMenu={(e) => {
                e.preventDefault();
                clearOfficialPressTimer();
                if (Date.now() - officialTouchLongPressAtRef.current < 800) return;
                if (multiSelectMode) return;
                setActionMenu({
                  kind: 'official',
                  anchorPoint: { x: e.clientX, y: e.clientY },
                  initialView: 'menu',
                  conversation: null,
                });
              }}
              className={cn(
                'w-full text-start p-3 rounded-2xl flex items-center gap-3 transition-all relative group select-none border',
                multiSelectMode ? 'opacity-60 cursor-default' : 'cursor-pointer',
                isOfficialActive && !multiSelectMode
                  ? 'bg-blue-600 text-white border-blue-500 shadow-md shadow-blue-500/10'
                  : 'bg-sky-50/70 dark:bg-sky-950/20 hover:bg-sky-100/70 dark:hover:bg-sky-950/35 border-sky-200/70 dark:border-sky-800/40 text-neutral-900 dark:text-neutral-100'
              )}
            >
              <div className="relative shrink-0">
                <img
                  src="/icon.svg"
                  alt="LiveConnect"
                  className="w-12 h-12 rounded-2xl object-cover border border-black/10 dark:border-white/10 bg-neutral-900"
                />
                <span
                  title="Pinned"
                  className={cn(
                    'absolute -bottom-1 -end-1 w-5 h-5 rounded-full flex items-center justify-center border shadow-xs',
                    isOfficialActive && !multiSelectMode
                      ? 'bg-white text-blue-600 border-blue-600'
                      : 'bg-white dark:bg-neutral-900 text-sky-600 dark:text-sky-400 border-sky-200 dark:border-sky-800'
                  )}
                >
                  <Pin className="w-2.5 h-2.5" />
                </span>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1 mb-1">
                  <div className="flex items-center gap-1 min-w-0 flex-1">
                    <h4
                      className={cn(
                        'font-bold text-sm truncate',
                        isOfficialActive && !multiSelectMode
                          ? 'text-white'
                          : 'text-neutral-900 dark:text-neutral-100'
                      )}
                    >
                      LiveConnect
                    </h4>
                    <VerifiedBadge
                      size="xs"
                      className={isOfficialActive && !multiSelectMode ? 'text-white' : undefined}
                    />
                  </div>
                  {officialChat.lastMessage?.createdAt && (
                    <span
                      className={cn(
                        'text-[11px] shrink-0 font-medium tabular-nums',
                        isOfficialActive && !multiSelectMode ? 'text-blue-100' : 'text-neutral-400'
                      )}
                    >
                      {formatDate(officialChat.lastMessage.createdAt)}
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <p
                    className={cn(
                      'text-xs truncate flex-1 min-w-0',
                      isOfficialActive && !multiSelectMode
                        ? 'text-blue-100'
                        : 'text-neutral-600 dark:text-neutral-400'
                    )}
                  >
                    {officialPreviewText}
                  </p>

                  {!multiSelectMode && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteOfficial(true);
                      }}
                      title="Delete Official Chat for me"
                      className={cn(
                        'hidden sm:flex opacity-0 group-hover:opacity-100 p-1.5 rounded-xl transition-all shrink-0 cursor-pointer',
                        isOfficialActive
                          ? 'hover:bg-blue-700 text-white'
                          : 'hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400 text-neutral-400'
                      )}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {!(isOfficialActive && !multiSelectMode) && officialChat.unreadCount > 0 && (
                    <span className="shrink-0 px-2 py-0.5 text-[11px] font-bold rounded-full min-w-[20px] text-center shadow-sm bg-blue-600 text-white tabular-nums">
                      {officialChat.unreadCount > 99 ? '99+' : officialChat.unreadCount}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {loading && conversations.length === 0 ? (
            <ConversationSkeleton />
          ) : filteredConversations.length > 0 ? (
            filteredConversations.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isSelected={conv.id === activeConversationId}
                isOnline={isUserOnline(conv.other_member)}
                currentUserId={currentUser?.id}
                isMultiSelectMode={multiSelectMode}
                isChecked={selectedIds.has(conv.id)}
                onToggleSelect={() => toggleConversationSelected(conv.id)}
                onSelect={() => onSelectConversation(conv.id)}
                onDelete={() => setConvToDelete(conv)}
                onOpenActionMenu={(targetConv, point) =>
                  setActionMenu({
                    kind: getRowTargetKind(targetConv) as 'direct' | 'family' | 'group',
                    conversation: targetConv,
                    anchorPoint: point,
                    initialView: 'menu',
                  })
                }
              />
            ))
          ) : conversations.length === 0 ? (
            showPinnedOfficialRow ? null : (
              <EmptyState
                type="no-conversations"
                onAction={onOpenSearch}
                actionLabel={t('desc.findPeopleToChat', 'Find People to Chat')}
              />
            )
          ) : !showPinnedOfficialRow ? (
            <div className="p-8 text-center text-xs text-neutral-400">
              {t('desc.noUsersFound', 'No user found')} &quot;{searchQuery}&quot;
            </div>
          ) : null}
          </div>
        </PullToRefresh>
      </div>

      {/* Active Conversation or Official Chat Window */}
      <div
        className={`${
          !hasActiveChatOnMobile ? 'hidden md:flex' : 'flex'
        } flex-1 min-h-0 min-w-0 h-full overflow-hidden`}
      >
        {isOfficialActive && officialChat ? (
          <OfficialChatWindow
            messages={officialChat.messages}
            unreadCount={officialChat.unreadCount}
            loading={officialChat.loading}
            canManageOfficialChat={Boolean(officialChat.canManageOfficialChat)}
            onBack={() => onSelectConversation(null)}
            onMarkAsRead={officialChat.onMarkAsRead}
            onDeleteMessageForMe={officialChat.onDeleteMessageForMe}
            onClearChatForMe={officialChat.onClearChatForMe}
            onRefreshOfficialChat={officialChat.onRefresh}
          />
        ) : (
          <ChatWindow
            key={activeConversationId || 'no-active-chat'}
            conversation={activeConversation}
            currentUser={currentUser}
            isOnline={isUserOnline(activeConversation?.other_member)}
            lastSeenString={getUserLastSeen(activeConversation?.other_member)}
            onBack={() => onSelectConversation(null)}
            onStartCall={onStartCall}
            onOpenProfileView={onOpenProfileView}
            onDeleteConversation={onDeleteConversation}
            onMuteConversations={onMuteConversations}
            onBlockUser={onBlockUser}
            onSetDisappearing={onSetDisappearing}
            onSetChatTheme={onSetChatTheme}
            onShowToast={showToast}
            onOpenForwardModal={onOpenForwardModal}
            relationStatus={activeRelationStatus}
            onUnblock={onUnblock}
            onReportUser={onReportUser}
            onOpenBubblePicker={onOpenBubblePicker}
            onSendFriendRequest={onSendFriendRequest}
            onCancelFriendRequest={onCancelFriendRequest}
            onRespondFriendRequest={onRespondFriendRequest}
            onRemoveFriend={onRemoveFriend}
          />
        )}
      </div>

      {toastState && (
        <Toast
          type={toastState.type}
          message={toastState.message}
          onClose={() => setToastState(null)}
        />
      )}
    </div>
  );
};
