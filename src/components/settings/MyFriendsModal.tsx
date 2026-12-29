import React from 'react';
import { X, Users } from 'lucide-react';
import { Profile } from '@/src/types';
import { SettingsFriendsPanel } from './SettingsFriendsPanel';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';

interface MyFriendsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUserId?: string | null;
  friendIds: string[];
  onStartChat?: (userId: string, profile?: Profile) => void | Promise<void>;
  onSelectUser?: (profile: Profile) => void;
  onRemoveFriend?: (targetUserId: string) => Promise<boolean>;
  onOpenAddFriends?: () => void;
  isUserOnline?: (profile?: Profile | null) => boolean;
}

export const MyFriendsModal: React.FC<MyFriendsModalProps> = ({
  isOpen,
  onClose,
  currentUserId,
  friendIds,
  onStartChat,
  onSelectUser,
  onRemoveFriend,
  onOpenAddFriends,
  isUserOnline,
}) => {
  useBackHandler(isOpen, onClose, BACK_PRIORITY.MODAL);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[45] flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] sm:max-h-[85vh] animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-4 sm:px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between bg-neutral-50/70 dark:bg-neutral-800/40 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100 truncate">
                My Friends
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                A to Z directory · View profile or remove friend
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close My Friends"
            className="min-w-[44px] min-h-[44px] p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable A-Z Friends Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SettingsFriendsPanel
            currentUserId={currentUserId}
            friendIds={friendIds}
            onStartChat={onStartChat}
            onSelectUser={onSelectUser}
            onRemoveFriend={onRemoveFriend}
            onOpenAddFriends={onOpenAddFriends}
            onCloseModal={onClose}
            closeOnSelectUser={false}
            isUserOnline={isUserOnline}
          />
        </div>
      </div>
    </div>
  );
};
