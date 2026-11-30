import React, { useState, useRef, useEffect } from 'react';
import { Conversation } from '@/src/types';
import { cn, formatDate } from '@/src/lib/utils';
import { isConversationMuted } from '@/src/lib/conversationState';
import {
  Check,
  CheckCheck,
  Trash2,
  Video,
  PhoneMissed,
  PhoneOutgoing,
  PhoneIncoming,
  Pin,
  BellOff,
} from 'lucide-react';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { useLanguage } from '@/src/lib/LanguageContext';

interface ConversationItemProps {
  conversation: Conversation;
  isSelected: boolean;
  isOnline: boolean;
  currentUserId?: string;
  isMultiSelectMode?: boolean;
  isChecked?: boolean;
  onToggleSelect?: () => void;
  onSelect: () => void;
  onDelete?: (e: React.MouseEvent | React.TouchEvent) => void;
  onOpenActionMenu?: (conversation: Conversation, point: { x: number; y: number }) => void;
}

const LONG_PRESS_DURATION_MS = 600;
const MOVE_CANCEL_THRESHOLD_PX = 8;

export const ConversationItem: React.FC<ConversationItemProps> = ({
  conversation,
  isSelected,
  isOnline,
  currentUserId,
  isMultiSelectMode = false,
  isChecked = false,
  onToggleSelect,
  onSelect,
  onDelete,
  onOpenActionMenu,
}) => {
  const { t } = useLanguage();
  const [isPressing, setIsPressing] = useState(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef(false);
  const lastTouchLongPressAtRef = useRef(0);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);

  const otherUser = conversation.other_member;
  const lastMsg = conversation.last_message;
  const isLastMsgFromMe = lastMsg?.sender_id === currentUserId;
  const isPinned = Boolean(conversation.is_pinned);
  const isMuted = isConversationMuted(conversation);

  const isSelf = otherUser?.id === currentUserId;
  const rawDisplayName = otherUser?.display_name || otherUser?.username || 'Unknown User';
  const displayName = isSelf ? `${rawDisplayName} (You)` : rawDisplayName;
  const avatarUrl = otherUser?.avatar_url;

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
      }
    };
  }, []);

  const clearLongPressTimer = () => {
    setIsPressing(false);
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    startPosRef.current = null;
  };

  const startLongPress = (x: number, y: number, isTouch: boolean) => {
    if (isMultiSelectMode || !onOpenActionMenu) return;

    longPressTriggeredRef.current = false;
    setIsPressing(true);
    startPosRef.current = { x, y };

    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
    }

    longPressTimerRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      if (isTouch) {
        lastTouchLongPressAtRef.current = Date.now();
      }
      setIsPressing(false);
      longPressTimerRef.current = null;
      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate?.(40);
        }
      } catch {
        // ignore vibration errors
      }
      onOpenActionMenu(conversation, { x, y });
    }, LONG_PRESS_DURATION_MS);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) {
      clearLongPressTimer();
      return;
    }
    const touch = e.touches[0];
    startLongPress(touch.clientX, touch.clientY, true);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!startPosRef.current || !e.touches[0]) return;
    const dx = Math.abs(e.touches[0].clientX - startPosRef.current.x);
    const dy = Math.abs(e.touches[0].clientY - startPosRef.current.y);
    if (dx > MOVE_CANCEL_THRESHOLD_PX || dy > MOVE_CANCEL_THRESHOLD_PX) {
      clearLongPressTimer();
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    startLongPress(e.clientX, e.clientY, false);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!startPosRef.current) return;
    const dx = Math.abs(e.clientX - startPosRef.current.x);
    const dy = Math.abs(e.clientY - startPosRef.current.y);
    if (dx > MOVE_CANCEL_THRESHOLD_PX || dy > MOVE_CANCEL_THRESHOLD_PX) {
      clearLongPressTimer();
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if (longPressTriggeredRef.current) {
      e.preventDefault();
      e.stopPropagation();
      longPressTriggeredRef.current = false;
      return;
    }
    if (isMultiSelectMode) {
      onToggleSelect?.();
      return;
    }
    onSelect();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    clearLongPressTimer();
    // Skip duplicate contextmenu triggered immediately after touch long-press
    if (Date.now() - lastTouchLongPressAtRef.current < 800) {
      return;
    }
    if (isMultiSelectMode) return;
    onOpenActionMenu?.(conversation, { x: e.clientX, y: e.clientY });
  };

  // Render call log label if last message is a call log
  const renderMessagePreview = () => {
    if (!lastMsg?.content) return 'No messages yet';

    if (lastMsg.content.startsWith('[CALL_LOG:') && lastMsg.content.endsWith(']')) {
      const tokens = lastMsg.content.slice(10, -1).split(':');
      const isVideo = tokens[0] === 'video';
      const rawStatus = tokens[1] || 'ended';
      const rawMissedFlag = tokens[2];
      const details = tokens.slice(3).join(':');

      const hasConnectedDuration = Boolean(
        details &&
          details !== 'No answer' &&
          details !== 'Declined' &&
          details !== 'Cancelled' &&
          details !== 'Missed' &&
          details !== 'Ended' &&
          details !== 'Call ended' &&
          /\d/.test(details)
      );

      const isMissed =
        !hasConnectedDuration ||
        rawMissedFlag === 'missed' ||
        rawStatus === 'missed' ||
        rawStatus === 'rejected' ||
        rawStatus === 'cancelled';

      if (isLastMsgFromMe) {
        return (
          <span
            className={cn(
              'inline-flex items-center gap-1',
              isSelected && !isMultiSelectMode
                ? 'text-blue-100'
                : 'text-neutral-500 dark:text-neutral-400'
            )}
          >
            {isVideo ? (
              <Video className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <PhoneOutgoing className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">
              {isVideo ? 'Video call' : 'Voice call'}
              {isMissed ? ' • No answer' : hasConnectedDuration ? ` • ${details}` : ''}
            </span>
          </span>
        );
      }

      if (isMissed) {
        return (
          <span
            className={cn(
              'inline-flex items-center gap-1 font-medium',
              isSelected && !isMultiSelectMode
                ? 'text-red-200'
                : 'text-[#ea4335] dark:text-[#ef4444]'
            )}
          >
            <PhoneMissed
              className={cn(
                'w-3.5 h-3.5 shrink-0',
                isSelected && !isMultiSelectMode
                  ? 'text-red-200'
                  : 'text-[#ea4335] dark:text-[#ef4444]'
              )}
            />
            <span className="truncate">
              {isVideo ? t('label.missedVideoCall') : t('label.missedAudioCall')}
            </span>
          </span>
        );
      }

      return (
        <span
          className={cn(
            'inline-flex items-center gap-1',
            isSelected && !isMultiSelectMode
              ? 'text-blue-100'
              : 'text-neutral-500 dark:text-neutral-400'
          )}
        >
          {isVideo ? (
            <Video className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <PhoneIncoming className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate">
            {isVideo ? 'Video call' : 'Voice call'}
            {hasConnectedDuration ? ` • ${details}` : ''}
          </span>
        </span>
      );
    }

    if (lastMsg.content.startsWith('[IMAGE:') && lastMsg.content.endsWith(']')) {
      const inside = lastMsg.content.slice(7, -1);
      const colonIdx = inside.lastIndexOf(':');
      let caption = '';
      if (colonIdx !== -1 && !inside.startsWith('data:image')) {
        caption = inside.slice(colonIdx + 1);
      }
      return caption ? `📷 Photo: ${caption}` : '📷 Photo';
    }

    if (lastMsg.content.startsWith('[VIDEO:') && lastMsg.content.endsWith(']')) {
      const inside = lastMsg.content.slice(7, -1);
      const colonIdx = inside.lastIndexOf(':');
      let caption = '';
      if (colonIdx !== -1 && !inside.startsWith('data:video')) {
        caption = inside.slice(colonIdx + 1);
      }
      return caption ? `🎥 Video: ${caption}` : '🎥 Video';
    }

    if (lastMsg.content.startsWith('[VOICE:') && lastMsg.content.endsWith(']')) {
      return '🎙️ Voice note';
    }

    if (lastMsg.content.startsWith('[STICKER:') && lastMsg.content.endsWith(']')) {
      const parts = lastMsg.content.slice(9, -1).split(':');
      const icon = parts[0] || '✨';
      const label = parts[1] || 'Sticker';
      return `${icon} ${label}`;
    }

    return lastMsg.content;
  };

  const activeHighlight = isSelected && !isMultiSelectMode;

  return (
    <div
      onClick={handleClick}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={clearLongPressTimer}
      onTouchCancel={clearLongPressTimer}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={clearLongPressTimer}
      onMouseLeave={clearLongPressTimer}
      onContextMenu={handleContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (isMultiSelectMode) {
            onToggleSelect?.();
          } else {
            onSelect();
          }
        }
      }}
      role="button"
      tabIndex={0}
      className={cn(
        'w-full text-start p-3 rounded-2xl flex items-center gap-3 transition-all relative group cursor-pointer select-none',
        isPressing && 'scale-[0.98] bg-neutral-200/80 dark:bg-neutral-800 transition-transform duration-200',
        isMultiSelectMode && isChecked
          ? 'bg-blue-50 dark:bg-blue-950/40 ring-1 ring-blue-500/40 text-neutral-900 dark:text-neutral-100'
          : activeHighlight
          ? 'bg-blue-600 text-white shadow-md shadow-blue-500/10'
          : 'hover:bg-neutral-100 dark:hover:bg-neutral-800/60 text-neutral-800 dark:text-neutral-200'
      )}
    >
      {/* Multi-Select Checkbox */}
      {isMultiSelectMode && (
        <span
          className={cn(
            'w-5 h-5 rounded-full flex items-center justify-center shrink-0 border transition-colors',
            isChecked
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900'
          )}
        >
          {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
        </span>
      )}

      {/* Avatar with presence dot */}
      <UserAvatar
        src={avatarUrl}
        name={displayName}
        id={otherUser?.id || conversation.id}
        className="w-12 h-12 border border-black/10 dark:border-white/10 shrink-0"
        showStatus={!isMultiSelectMode}
        isOnline={isOnline}
      />

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-1 mb-1">
          <div className="flex items-center gap-1 min-w-0 flex-1">
            <h4
              className={cn(
                'font-semibold text-sm truncate',
                activeHighlight ? 'text-white' : 'text-neutral-900 dark:text-neutral-100'
              )}
            >
              {displayName}
            </h4>
            {otherUser?.is_verified && <VerifiedBadge size="xs" />}
            {otherUser?.username && (
              <span
                className={cn(
                  'text-[11px] font-normal truncate shrink-0 max-w-[110px]',
                  activeHighlight ? 'text-blue-200' : 'text-neutral-400 dark:text-neutral-500'
                )}
                title={`@${otherUser.username}`}
              >
                @{otherUser.username}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isPinned && (
              <Pin
                className={cn(
                  'w-3 h-3 shrink-0',
                  activeHighlight ? 'text-blue-100' : 'text-sky-600 dark:text-sky-400'
                )}
              />
            )}
            {isMuted && (
              <BellOff
                className={cn(
                  'w-3 h-3 shrink-0',
                  activeHighlight ? 'text-blue-200' : 'text-neutral-400 dark:text-neutral-500'
                )}
              />
            )}
            {lastMsg?.created_at && (
              <span
                className={cn(
                  'text-[11px] shrink-0 font-medium tabular-nums',
                  activeHighlight ? 'text-blue-100' : 'text-neutral-400'
                )}
              >
                {formatDate(lastMsg.created_at)}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <p
            className={cn(
              'text-xs truncate flex items-center gap-1 flex-1 min-w-0',
              activeHighlight ? 'text-blue-100' : 'text-neutral-500 dark:text-neutral-400'
            )}
          >
            {isLastMsgFromMe && !lastMsg?.content?.startsWith('[CALL_LOG:') && (
              <span className="shrink-0 inline-flex items-center">
                {lastMsg?.is_read ? (
                  <CheckCheck
                    className={cn(
                      'w-3.5 h-3.5',
                      activeHighlight ? 'text-green-300' : 'text-green-500 dark:text-green-400'
                    )}
                  />
                ) : (
                  <Check className="w-3.5 h-3.5 opacity-70" />
                )}
              </span>
            )}
            <span className="truncate">{renderMessagePreview()}</span>
          </p>

          {/* Desktop subtle hover button (hidden during multi-select) */}
          {!isMultiSelectMode && onDelete && (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(e);
              }}
              title={t('action.delete')}
              className={cn(
                'hidden sm:flex opacity-0 group-hover:opacity-100 p-1.5 rounded-xl transition-all shrink-0 cursor-pointer',
                activeHighlight
                  ? 'hover:bg-blue-700 text-white'
                  : 'hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400 text-neutral-400'
              )}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Unread badge (grey/muted style when conversation is muted) */}
          {!activeHighlight && Boolean(conversation.unread_count && conversation.unread_count > 0) && (
            <span
              className={cn(
                'shrink-0 px-2 py-0.5 text-[11px] font-bold rounded-full min-w-[20px] text-center shadow-sm tabular-nums',
                isMuted
                  ? 'bg-neutral-300 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-200'
                  : 'bg-blue-600 text-white'
              )}
            >
              {conversation.unread_count > 99 ? '99+' : conversation.unread_count}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
