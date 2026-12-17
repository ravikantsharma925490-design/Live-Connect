import React, { useState } from 'react';
import { UserPlus, UserCheck, Users, Loader2, Clock } from 'lucide-react';
import { Profile } from '@/src/types';
import { cn } from '@/src/lib/utils';
import { useLanguage } from '@/src/lib/LanguageContext';

export type FollowStatus = 'not_following' | 'requested' | 'following' | 'followed_by' | 'mutual' | 'self';

interface FollowButtonProps {
  currentUserId?: string;
  targetUser: Profile | string;
  followStatus?: FollowStatus;
  onFollow: (target: Profile | string) => Promise<boolean | void>;
  onUnfollow: (target: Profile | string) => Promise<boolean | void>;
  onCancelRequest?: (target: Profile | string) => Promise<boolean | void>;
  idleLabel?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const FollowButton: React.FC<FollowButtonProps> = ({
  currentUserId,
  targetUser,
  followStatus = 'not_following',
  onFollow,
  onUnfollow,
  onCancelRequest,
  idleLabel,
  size = 'md',
  className,
}) => {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  const targetId = typeof targetUser === 'string' ? targetUser : targetUser?.id;

  // Don't show button for self
  if (!targetId || (currentUserId && targetId === currentUserId) || followStatus === 'self') {
    return null;
  }

  const isFollowing = followStatus === 'following' || followStatus === 'mutual';
  const isRequested = followStatus === 'requested';
  const isFollowBack = followStatus === 'followed_by';

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (loading) return;

    setLoading(true);
    try {
      if (isRequested) {
        if (onCancelRequest) {
          await onCancelRequest(targetUser);
        } else {
          await onUnfollow(targetUser);
        }
      } else if (isFollowing) {
        await onUnfollow(targetUser);
      } else {
        await onFollow(targetUser);
      }
    } catch (err) {
      console.error('Follow action failed:', err);
    } finally {
      setLoading(false);
      setIsHovered(false);
    }
  };

  // Size styling
  const sizeClasses = {
    sm: 'px-3 py-1.5 text-xs rounded-xl font-semibold gap-1.5',
    md: 'px-4 py-2 text-xs md:text-sm rounded-2xl font-bold gap-2',
    lg: 'px-5 py-2.5 text-sm md:text-base rounded-2xl font-bold gap-2.5',
  }[size];

  let buttonLabel = idleLabel || t('action.follow', 'Follow');
  let buttonIcon = <UserPlus className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />;

  if (isRequested) {
    buttonLabel = isHovered ? t('action.cancel', 'Cancel') : 'Requested';
    buttonIcon = <Clock className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />;
  } else if (isFollowing) {
    if (isHovered) {
      buttonLabel = t('action.unfollow', 'Unfollow');
    } else {
      buttonLabel = t('action.following', 'Following');
    }
    buttonIcon = followStatus === 'mutual' && !isHovered ? (
      <Users className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
    ) : (
      <UserCheck className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
    );
  } else if (isFollowBack) {
    buttonLabel = t('action.followBack', 'Follow Back');
    buttonIcon = <UserPlus className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />;
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      disabled={loading}
      className={cn(
        'inline-flex items-center justify-center transition-all shadow-xs select-none cursor-pointer',
        sizeClasses,
        loading && 'opacity-70 cursor-not-allowed',
        isRequested
          ? isHovered
            ? 'bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60'
            : 'bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 border border-neutral-300 dark:border-neutral-700'
          : isFollowing
          ? isHovered
            ? 'bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60'
            : 'bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-200 border border-neutral-300 dark:border-neutral-700'
          : isFollowBack
          ? 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-md shadow-blue-500/25 active:scale-95'
          : 'bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-500/20 active:scale-95',
        className
      )}
    >
      {loading ? (
        <>
          <Loader2 className={cn('animate-spin', size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4')} />
          <span>{isFollowing || isRequested ? 'Updating...' : 'Following...'}</span>
        </>
      ) : (
        <>
          {buttonIcon}
          <span>{buttonLabel}</span>
        </>
      )}
    </button>
  );
};
