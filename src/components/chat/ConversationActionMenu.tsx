import React, { useEffect, useState } from 'react';
import {
  Pin,
  PinOff,
  Bell,
  BellOff,
  Trash2,
  Ban,
  Eraser,
  CheckSquare,
  ChevronRight,
  ArrowLeft,
  X,
} from 'lucide-react';
import { Conversation, ConversationMuteDuration } from '@/src/types';
import { CONV_MUTE_OPTIONS, isConversationMuted } from '@/src/lib/conversationState';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { cn } from '@/src/lib/utils';
import { useLanguage } from '@/src/lib/LanguageContext';

export type ActionMenuTargetKind = 'direct' | 'official' | 'family' | 'group' | 'bulk';

interface ConversationActionMenuProps {
  isOpen: boolean;
  initialView?: 'menu' | 'mute';
  targetKind: ActionMenuTargetKind;
  conversation?: Conversation | null;
  anchorPoint?: { x: number; y: number } | null;
  selectedCount?: number;
  onClose: () => void;
  onPinToggle?: () => void;
  onMuteSelect?: (duration: ConversationMuteDuration) => void;
  onUnmute?: () => void;
  onDelete?: () => void;
  onBlock?: () => void;
  onClearChat?: () => void;
  onSelectAll?: () => void;
}

export const ConversationActionMenu: React.FC<ConversationActionMenuProps> = ({
  isOpen,
  initialView = 'menu',
  targetKind,
  conversation,
  anchorPoint,
  selectedCount = 0,
  onClose,
  onPinToggle,
  onMuteSelect,
  onUnmute,
  onDelete,
  onBlock,
  onClearChat,
  onSelectAll,
}) => {
  const { t } = useLanguage();
  const [view, setView] = useState<'menu' | 'mute'>(initialView);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );

  useEffect(() => {
    if (isOpen) {
      setView(initialView);
    }
  }, [isOpen, initialView, conversation?.id, targetKind]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsDesktop(window.innerWidth >= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isPinned = Boolean(conversation?.is_pinned);
  const isMuted = isConversationMuted(conversation);
  const isOfficial = targetKind === 'official';
  const isDirect = targetKind === 'direct';
  const isBulk = targetKind === 'bulk';
  const isGroupOrFamily = targetKind === 'family' || targetKind === 'group';

  const otherUser = conversation?.other_member;
  const displayName = isOfficial
    ? 'LiveConnect'
    : isBulk
    ? t('desc.selectedCount', '{count} selected', { count: selectedCount })
    : otherUser?.display_name || otherUser?.username || 'Conversation';

  // Calculate clamped desktop popup coordinates
  let popupStyle: React.CSSProperties | undefined;
  if (isDesktop && anchorPoint && typeof window !== 'undefined') {
    const menuWidth = 272;
    const estimatedHeight = view === 'mute' ? 280 : isOfficial ? 190 : 350;
    const pad = 12;
    const left = Math.min(Math.max(anchorPoint.x, pad), window.innerWidth - menuWidth - pad);
    const top = Math.min(Math.max(anchorPoint.y, pad), window.innerHeight - estimatedHeight - pad);
    popupStyle = {
      position: 'fixed',
      left,
      top,
      width: menuWidth,
    };
  }

  const renderHeader = () => (
    <div className="flex items-center justify-between pb-2.5 mb-2 border-b border-neutral-100 dark:border-neutral-800 px-1">
      <div className="flex items-center gap-2.5 min-w-0">
        {view === 'mute' && !isBulk && initialView === 'menu' ? (
          <button
            type="button"
            onClick={() => setView('menu')}
            className="p-1.5 rounded-full text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
            aria-label={t('action.back', 'Back')}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        ) : isOfficial ? (
          <img
            src="/icon.svg"
            alt="LiveConnect"
            className="w-9 h-9 rounded-xl object-cover border border-black/10 dark:border-white/10 bg-neutral-900 shrink-0"
          />
        ) : !isBulk && conversation ? (
          <UserAvatar
            src={otherUser?.avatar_url}
            name={displayName}
            id={otherUser?.id || conversation.id}
            className="w-9 h-9 shrink-0"
          />
        ) : null}

        <div className="min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            <h3 className="font-semibold text-sm text-neutral-900 dark:text-neutral-100 truncate">
              {view === 'mute'
                ? t('desc.muteNotificationsTitle', 'Mute notifications')
                : displayName}
            </h3>
            {view === 'menu' && (isOfficial || otherUser?.is_verified) && (
              <VerifiedBadge size="xs" />
            )}
          </div>
          {view === 'mute' && !isBulk && (
            <p className="text-[11px] text-neutral-400 truncate">{displayName}</p>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onClose}
        className="p-1.5 rounded-full text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
        aria-label={t('action.close', 'Close')}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  const renderMuteOptions = () => (
    <div className="space-y-1">
      {CONV_MUTE_OPTIONS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          onClick={() => {
            onMuteSelect?.(opt.id);
            onClose();
          }}
          className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-3">
            <BellOff className="w-4 h-4 text-neutral-500 dark:text-neutral-400" />
            <span>{t(opt.labelKey as any, opt.defaultLabel)}</span>
          </span>
        </button>
      ))}
      <button
        type="button"
        onClick={onClose}
        className="w-full text-center py-2 mt-1 text-xs font-medium text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 cursor-pointer"
      >
        {t('action.cancel', 'Cancel')}
      </button>
    </div>
  );

  const renderMenuOptions = () => (
    <div className="space-y-1">
      {/* 1. Pin / Unpin (Direct + Family/Group; NOT Official) */}
      {(isDirect || isGroupOrFamily) && onPinToggle && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onPinToggle();
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          {isPinned ? (
            <>
              <PinOff className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>{t('action.unpinChat', 'Unpin')}</span>
            </>
          ) : (
            <>
              <Pin className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>{t('action.pinChat', 'Pin')}</span>
            </>
          )}
        </button>
      )}

      {/* 2. Mute / Unmute (Direct + Family/Group; NOT Official) */}
      {(isDirect || isGroupOrFamily) && (
        <button
          type="button"
          onClick={() => {
            if (isMuted) {
              onClose();
              onUnmute?.();
            } else {
              setView('mute');
            }
          }}
          className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-3">
            {isMuted ? (
              <>
                <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{t('action.unmute', 'Unmute')}</span>
              </>
            ) : (
              <>
                <BellOff className="w-4 h-4 text-neutral-600 dark:text-neutral-400 shrink-0" />
                <span>{t('action.mute', 'Mute')}</span>
              </>
            )}
          </span>
          {!isMuted && <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0" />}
        </button>
      )}

      {/* 3. Clear Chat (Direct + Official + Family/Group) */}
      {onClearChat && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onClearChat();
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <Eraser className="w-4 h-4 text-neutral-600 dark:text-neutral-400 shrink-0" />
          <span>{t('action.clearChat', 'Clear Chat')}</span>
        </button>
      )}

      {/* 4. Select All (Direct + Family/Group; NOT Official) */}
      {(isDirect || isGroupOrFamily) && onSelectAll && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onSelectAll();
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <CheckSquare className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>{t('action.selectAll', 'Select all')}</span>
        </button>
      )}

      {/* 5. Block (Direct 1-to-1 ONLY; NEVER Official or Family/Group) */}
      {isDirect && onBlock && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onBlock();
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors cursor-pointer"
        >
          <Ban className="w-4 h-4 shrink-0" />
          <span>{t('action.block', 'Block')}</span>
        </button>
      )}

      {/* 6. Delete (Direct + Official; NEVER Family/Group) */}
      {(isDirect || isOfficial) && onDelete && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onDelete();
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
        >
          <Trash2 className="w-4 h-4 shrink-0" />
          <span>{t('action.delete', 'Delete')}</span>
        </button>
      )}
    </div>
  );

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        'fixed inset-0 z-50 animate-in fade-in duration-150',
        isDesktop
          ? 'bg-black/20 flex items-center justify-center'
          : 'bg-black/50 backdrop-blur-xs flex items-end justify-center'
      )}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={isDesktop && popupStyle ? popupStyle : undefined}
        className={cn(
          'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl',
          isDesktop
            ? 'rounded-2xl p-3 w-72 animate-in zoom-in-95 duration-150'
            : 'w-full max-w-md rounded-t-3xl p-4 pb-6 animate-in slide-in-from-bottom duration-200'
        )}
      >
        {!isDesktop && (
          <div className="w-10 h-1 rounded-full bg-neutral-300 dark:bg-neutral-700 mx-auto mb-3" />
        )}
        {renderHeader()}
        {view === 'mute' ? renderMuteOptions() : renderMenuOptions()}
      </div>
    </div>
  );
};
