import React, { useState } from 'react';
import {
  UserPlus,
  UserCheck,
  UserMinus,
  Clock,
  Check,
  X,
  Loader2,
  MessageSquare,
} from 'lucide-react';
import { Profile, UserRelationStatus } from '@/src/types';
import { cn } from '@/src/lib/utils';

export type FriendActionResult = {
  success: boolean;
  isFriend?: boolean;
  requested?: boolean;
  conversationId?: string | null;
  error?: string;
};

export interface FriendActionHandlers {
  onSendFriendRequest?: (
    targetUserId: string,
    targetProfile?: Profile | null
  ) => Promise<FriendActionResult>;
  onCancelFriendRequest?: (targetUserId: string) => Promise<boolean>;
  onRespondFriendRequest?: (
    requesterId: string,
    action: 'accept' | 'reject',
    requesterProfile?: Profile | null
  ) => Promise<FriendActionResult>;
  onRemoveFriend?: (targetUserId: string) => Promise<boolean>;
}

interface AddFriendButtonProps extends FriendActionHandlers {
  targetUserId: string;
  targetProfile?: Profile | null;
  relationStatus?: UserRelationStatus;
  onOpenChat?: (userId: string, profile?: Profile) => void;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  showChatWhenFriend?: boolean;
  hideRemoveButton?: boolean;
  className?: string;
  onError?: (message: string) => void;
  onAccepted?: (conversationId?: string | null) => void;
}

export const AddFriendButton: React.FC<AddFriendButtonProps> = ({
  targetUserId,
  targetProfile,
  relationStatus,
  onSendFriendRequest,
  onCancelFriendRequest,
  onRespondFriendRequest,
  onRemoveFriend,
  onOpenChat,
  size = 'sm',
  fullWidth = false,
  showChatWhenFriend = false,
  hideRemoveButton = false,
  className,
  onError,
  onAccepted,
}) => {
  const [busy, setBusy] = useState<'send' | 'cancel' | 'accept' | 'reject' | 'remove' | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (!targetUserId || relationStatus?.isBlocked) {
    return null;
  }

  const isFriend = Boolean(relationStatus?.isFriend);
  const hasSent = Boolean(relationStatus?.hasSentFriendRequest);
  const hasReceived = Boolean(relationStatus?.hasReceivedFriendRequest);

  const btnPadding = size === 'md' ? 'px-4 py-2.5 text-xs rounded-2xl' : 'px-3 py-1.5 text-xs rounded-xl';
  const iconCls = size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5';

  const handleSend = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onSendFriendRequest || busy) return;
    setBusy('send');
    try {
      const res = await onSendFriendRequest(targetUserId, targetProfile);
      if (!res.success && res.error) {
        onError?.(res.error);
      } else if (res.isFriend) {
        onAccepted?.(res.conversationId);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onCancelFriendRequest || busy) return;
    setBusy('cancel');
    try {
      const ok = await onCancelFriendRequest(targetUserId);
      if (!ok) onError?.('Could not cancel request.');
    } finally {
      setBusy(null);
    }
  };

  const handleRespond = async (e: React.MouseEvent, action: 'accept' | 'reject') => {
    e.stopPropagation();
    if (!onRespondFriendRequest || busy) return;
    setBusy(action);
    try {
      const res = await onRespondFriendRequest(targetUserId, action, targetProfile);
      if (!res.success && res.error) {
        onError?.(res.error);
      } else if (action === 'accept' && res.isFriend) {
        onAccepted?.(res.conversationId);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onRemoveFriend || busy) return;
    setBusy('remove');
    try {
      const ok = await onRemoveFriend(targetUserId);
      if (!ok) onError?.('Could not remove friend.');
      setConfirmRemove(false);
    } finally {
      setBusy(null);
    }
  };

  if (isFriend) {
    if (confirmRemove && !hideRemoveButton) {
      return (
        <div
          className={cn('inline-flex items-center gap-1.5', fullWidth && 'w-full', className)}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={busy === 'remove'}
            onClick={handleRemove}
            className={cn(
              btnPadding,
              'bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-60',
              fullWidth && 'flex-1'
            )}
          >
            {busy === 'remove' ? (
              <Loader2 className={cn(iconCls, 'animate-spin')} />
            ) : (
              <UserMinus className={iconCls} />
            )}
            <span>Remove</span>
          </button>
          <button
            type="button"
            disabled={busy === 'remove'}
            onClick={(e) => {
              e.stopPropagation();
              setConfirmRemove(false);
            }}
            className={cn(
              btnPadding,
              'bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 font-semibold transition-colors cursor-pointer'
            )}
          >
            Cancel
          </button>
        </div>
      );
    }

    return (
      <div className={cn('inline-flex items-center gap-1.5', fullWidth && 'w-full', className)}>
        {showChatWhenFriend && onOpenChat && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenChat(targetUserId, targetProfile || undefined);
            }}
            className={cn(
              btnPadding,
              'bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
              fullWidth && 'flex-1'
            )}
          >
            <MessageSquare className={iconCls} />
            <span>Chat</span>
          </button>
        )}
        <button
          type="button"
          disabled={hideRemoveButton || !onRemoveFriend}
          onClick={(e) => {
            e.stopPropagation();
            if (!hideRemoveButton && onRemoveFriend) {
              setConfirmRemove(true);
            }
          }}
          title={!hideRemoveButton && onRemoveFriend ? 'Click to remove friend' : 'Friends'}
          className={cn(
            btnPadding,
            'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-bold flex items-center justify-center gap-1.5 transition-colors',
            !hideRemoveButton && onRemoveFriend
              ? 'hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/30 cursor-pointer'
              : 'cursor-default',
            fullWidth && !showChatWhenFriend && 'flex-1'
          )}
        >
          <UserCheck className={iconCls} />
          <span>Friends</span>
        </button>
      </div>
    );
  }

  if (hasReceived) {
    return (
      <div className={cn('inline-flex items-center gap-1.5', fullWidth && 'w-full', className)}>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={(e) => handleRespond(e, 'accept')}
          className={cn(
            btnPadding,
            'bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1 shadow-xs transition-colors cursor-pointer disabled:opacity-60',
            fullWidth && 'flex-1'
          )}
        >
          {busy === 'accept' ? (
            <Loader2 className={cn(iconCls, 'animate-spin')} />
          ) : (
            <Check className={iconCls} />
          )}
          <span>Accept</span>
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={(e) => handleRespond(e, 'reject')}
          className={cn(
            btnPadding,
            'bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-60',
            fullWidth && 'flex-1'
          )}
        >
          {busy === 'reject' ? (
            <Loader2 className={cn(iconCls, 'animate-spin')} />
          ) : (
            <X className={iconCls} />
          )}
          <span>Reject</span>
        </button>
      </div>
    );
  }

  if (hasSent) {
    return (
      <button
        type="button"
        disabled={Boolean(busy) || !onCancelFriendRequest}
        onClick={handleCancel}
        title="Tap to cancel friend request"
        className={cn(
          btnPadding,
          'bg-neutral-100 hover:bg-rose-50 dark:bg-neutral-800 dark:hover:bg-rose-950/40 text-neutral-700 hover:text-rose-600 dark:text-neutral-200 dark:hover:text-rose-400 border border-neutral-200 dark:border-neutral-700 hover:border-rose-200 dark:hover:border-rose-800/60 font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60',
          fullWidth && 'w-full',
          className
        )}
      >
        {busy === 'cancel' ? (
          <Loader2 className={cn(iconCls, 'animate-spin')} />
        ) : (
          <Clock className={iconCls} />
        )}
        <span>Requested</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={Boolean(busy) || !onSendFriendRequest}
      onClick={handleSend}
      className={cn(
        btnPadding,
        'bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1.5 shadow-xs shadow-blue-500/20 transition-all active:scale-95 cursor-pointer disabled:opacity-60',
        fullWidth && 'w-full',
        className
      )}
    >
      {busy === 'send' ? (
        <Loader2 className={cn(iconCls, 'animate-spin')} />
      ) : (
        <UserPlus className={iconCls} />
      )}
      <span>Add Friend</span>
    </button>
  );
};
