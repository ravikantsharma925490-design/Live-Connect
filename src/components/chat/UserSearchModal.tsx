import React, { useState, useEffect } from 'react';
import { Search, X, MessageSquare, AtSign, Phone, Video } from 'lucide-react';
import { Profile, UserRelationStatus } from '@/src/types';
import { AddFriendButton, FriendActionHandlers } from '@/src/components/profile/AddFriendButton';
import { cn, getAvatarColor, getInitials } from '@/src/lib/utils';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { useLanguage } from '@/src/lib/LanguageContext';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';

interface UserSearchModalProps extends FriendActionHandlers {
  isOpen: boolean;
  onClose: () => void;
  onSearch: (query: string) => Promise<Profile[]>;
  onSelectUser: (userId: string, profile?: Profile) => void;
  onStartCall?: (peer: Profile, callType: 'audio' | 'video') => void;
  isUserOnline: (profile?: Profile | null) => boolean;
  currentUserId?: string;
  getRelationStatus?: (userId: string) => UserRelationStatus;
}

export const UserSearchModal: React.FC<UserSearchModalProps> = ({
  isOpen,
  onClose,
  onSearch,
  onSelectUser,
  onStartCall,
  isUserOnline,
  currentUserId,
  getRelationStatus,
  onSendFriendRequest,
  onCancelFriendRequest,
  onRespondFriendRequest,
  onRemoveFriend,
}) => {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectingUserId, setSelectingUserId] = useState<string | null>(null);

  const onSearchRef = React.useRef(onSearch);
  useEffect(() => {
    onSearchRef.current = onSearch;
  }, [onSearch]);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setResults([]);
      setHasSearched(false);
      setSelectingUserId(null);
      return;
    }
  }, [isOpen]);

  const executeSearch = async (searchQuery: string) => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setResults([]);
      setHasSearched(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const users = await onSearchRef.current(trimmed);
      setResults(users || []);
      setHasSearched(true);
    } catch (err) {
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setHasSearched(false);
      setLoading(false);
      return;
    }

    const timer = setTimeout(() => {
      executeSearch(trimmed);
    }, 250);

    return () => clearTimeout(timer);
  }, [query]);

  const handleSelect = async (user: Profile) => {
    setSelectingUserId(user.id);
    try {
      await onSelectUser(user.id, user);
    } finally {
      setSelectingUserId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Search header */}
        <div className="p-4 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-800/40 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              autoFocus
              placeholder={t('desc.searchPlaceholder', 'Type User ID or @username...')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  executeSearch(query);
                }
              }}
              className="w-full ps-10 pe-10 py-2.5 rounded-2xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white placeholder-neutral-400 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-inner"
            />
            {loading && (
              <div className="absolute end-3.5 top-1/2 -translate-y-1/2">
                <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label={t('action.close', 'Close')}
            className="p-2 rounded-2xl text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Results List */}
        <div className="p-3 overflow-y-auto flex-1 min-h-[260px] space-y-1.5">
          {loading && results.length === 0 && (
            <div className="flex items-center justify-center py-12 text-sm text-neutral-400 gap-2">
              <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
              {t('action.search', 'Search')}...
            </div>
          )}

          {results.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-3 py-1 text-[11px] font-semibold text-neutral-400 uppercase tracking-wider">
                {t('title.searchUser', 'Search Users')} ({results.length})
              </p>
              {results.map((u) => {
                const online = isUserOnline(u);
                const isSelected = selectingUserId === u.id;
                const isSelf = Boolean(currentUserId && u.id === currentUserId);
                const rel = getRelationStatus ? getRelationStatus(u.id) : undefined;
                const canCommunicate = isSelf || (Boolean(rel?.isFriend) && !rel?.isBlocked);

                return (
                  <div
                    key={u.id}
                    onClick={() => {
                      if (canCommunicate) void handleSelect(u);
                    }}
                    className={cn(
                      'p-3 rounded-2xl flex items-center justify-between gap-2 bg-neutral-50/50 dark:bg-neutral-800/30 border border-neutral-200/60 dark:border-neutral-800 transition-all group',
                      canCommunicate && 'hover:bg-blue-50/80 dark:hover:bg-blue-950/40 cursor-pointer active:scale-[0.99]'
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative shrink-0">
                        {u.avatar_url ? (
                          <img
                            src={resolveServerUrl(u.avatar_url)}
                            alt={u.display_name}
                            className="w-11 h-11 rounded-2xl object-cover border border-neutral-200 dark:border-neutral-700"
                          />
                        ) : (
                          <div
                            className={cn(
                              'w-11 h-11 rounded-2xl flex items-center justify-center font-bold text-sm shadow-xs',
                              getAvatarColor(u.id)
                            )}
                          >
                            {getInitials(u.display_name)}
                          </div>
                        )}
                        <span
                          className={cn(
                            'absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-neutral-900',
                            online ? 'bg-emerald-500' : 'bg-neutral-400'
                          )}
                        />
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1 min-w-0">
                          <h4 className="font-bold text-sm text-neutral-900 dark:text-neutral-100 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                            {u.display_name}
                          </h4>
                          {u.is_verified && <VerifiedBadge size="xs" />}
                        </div>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono truncate">
                          @{u.username}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {canCommunicate ? (
                        <>
                          {onStartCall && !isSelf && (
                            <>
                              <button
                                type="button"
                                title={t('action.audioCall', 'Audio Call')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onStartCall(u, 'audio');
                                }}
                                className="p-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/60 text-emerald-600 dark:text-emerald-400 transition-colors cursor-pointer"
                              >
                                <Phone className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title={t('action.videoCall', 'Video Call')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onStartCall(u, 'video');
                                }}
                                className="p-2 rounded-xl bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/50 dark:hover:bg-purple-900/60 text-purple-600 dark:text-purple-400 transition-colors cursor-pointer"
                              >
                                <Video className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            disabled={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleSelect(u);
                            }}
                            className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all hover:scale-105 active:scale-95 cursor-pointer"
                          >
                            {isSelected ? (
                              <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                            ) : (
                              <MessageSquare className="w-3.5 h-3.5" />
                            )}
                            <span>{isSelected ? '...' : t('label.chat', 'Chat')}</span>
                          </button>
                        </>
                      ) : (
                        <AddFriendButton
                          targetUserId={u.id}
                          targetProfile={u}
                          relationStatus={rel}
                          onSendFriendRequest={onSendFriendRequest}
                          onCancelFriendRequest={onCancelFriendRequest}
                          onRespondFriendRequest={onRespondFriendRequest}
                          onRemoveFriend={onRemoveFriend}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!loading && hasSearched && results.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-center text-neutral-400">
              <AtSign className="w-8 h-8 opacity-40 mb-2" />
              <p className="text-sm font-medium">{t('desc.noUsersFound', 'No user found')}</p>
            </div>
          )}

          {!loading && !hasSearched && (
            <div className="flex flex-col items-center justify-center py-12 text-center text-neutral-400">
              <Search className="w-8 h-8 opacity-40 mb-2" />
              <p className="text-sm font-medium">{t('title.searchUser', 'Search Users')}</p>
              <p className="text-xs text-neutral-500 mt-0.5">{t('desc.searchPlaceholder', 'Type User ID or @username...')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
