import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  MessageSquare,
  UserMinus,
  Users,
  UserPlus,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { Profile } from '@/src/types';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { fetchFriendsListApi } from '@/src/lib/friendsApi';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { fetchPublicProfileFs } from '@/src/lib/firebase/services';
import { cn } from '@/src/lib/utils';

interface SettingsFriendsPanelProps {
  currentUserId?: string | null;
  friendIds: string[];
  onStartChat?: (userId: string, profile?: Profile) => void | Promise<void>;
  onSelectUser?: (profile: Profile) => void;
  onRemoveFriend?: (targetUserId: string) => Promise<boolean>;
  onOpenAddFriends?: () => void;
  onCloseModal: () => void;
}

export const SettingsFriendsPanel: React.FC<SettingsFriendsPanelProps> = ({
  currentUserId,
  friendIds,
  onStartChat,
  onSelectUser,
  onRemoveFriend,
  onOpenAddFriends,
  onCloseModal,
}) => {
  const [friends, setFriends] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const friendIdsKey = useMemo(() => {
    const uniq = Array.from(new Set(friendIds.filter(Boolean))).sort();
    return uniq.join(',');
  }, [friendIds]);

  const loadFriends = useCallback(
    async (isManualRefresh = false) => {
      if (!currentUserId) {
        setFriends([]);
        setLoading(false);
        return;
      }

      if (isManualRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const byId = new Map<string, Profile>();

        // 1. Fetch full friend profiles from backend API (fast single request)
        try {
          const apiFriends = await fetchFriendsListApi();
          for (const p of apiFriends) {
            if (p?.id && p.id !== currentUserId) {
              byId.set(p.id, p);
            }
          }
        } catch {
          // Fall through to Firestore profile lookup if backend is waking up
        }

        // 2. For Firebase sessions, fetch any friend IDs present in live listener but missing from API response
        const liveIds = friendIdsKey ? friendIdsKey.split(',').filter(Boolean) : [];
        if (isFirebaseSessionActive(currentUserId) && liveIds.length > 0) {
          const missingIds = liveIds.filter((id) => !byId.has(id));
          const chunkSize = 10;
          for (let i = 0; i < missingIds.length; i += chunkSize) {
            const chunk = missingIds.slice(i, i + chunkSize);
            const results = await Promise.all(
              chunk.map((uid) => fetchPublicProfileFs(uid, currentUserId).catch(() => null))
            );
            for (const prof of results) {
              if (prof?.id) {
                byId.set(prof.id, prof);
              }
            }
          }
        }

        // If live Firestore list exists, filter strictly to current friends (so unfriends disappear instantly)
        let list: Profile[];
        if (isFirebaseSessionActive(currentUserId) && liveIds.length > 0) {
          const liveSet = new Set(liveIds);
          list = Array.from(byId.values()).filter((p) => liveSet.has(p.id));
        } else if (isFirebaseSessionActive(currentUserId) && liveIds.length === 0) {
          list = Array.from(byId.values());
        } else {
          list = Array.from(byId.values());
        }

        list.sort((a, b) => {
          if (Boolean(a.is_online) !== Boolean(b.is_online)) {
            return a.is_online ? -1 : 1;
          }
          return String(a.display_name || a.username || '').localeCompare(
            String(b.display_name || b.username || ''),
            undefined,
            { sensitivity: 'base' }
          );
        });

        setFriends(list);
      } catch (err: any) {
        setError(err?.message || 'Unable to load your friends list right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [currentUserId, friendIdsKey]
  );

  useEffect(() => {
    void loadFriends(false);
  }, [loadFriends]);

  const filteredFriends = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => {
      const name = String(f.display_name || '').toLowerCase();
      const uname = String(f.username || '').toLowerCase();
      return name.includes(q) || uname.includes(q);
    });
  }, [friends, search]);

  const onlineCount = useMemo(
    () => friends.filter((f) => Boolean(f.is_online)).length,
    [friends]
  );

  const handleConfirmRemove = async (targetId: string) => {
    if (!onRemoveFriend || removingId) return;
    setRemovingId(targetId);
    try {
      const ok = await onRemoveFriend(targetId);
      if (ok) {
        setFriends((prev) => prev.filter((f) => f.id !== targetId));
        setConfirmRemoveId(null);
      }
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Summary + Refresh */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
            Your Friends ({friends.length})
          </h4>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {onlineCount > 0 ? `${onlineCount} online now` : 'Only visible to you'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadFriends(true)}
            disabled={loading || refreshing}
            className="p-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 transition-colors cursor-pointer disabled:opacity-50"
            title="Refresh friends list"
          >
            <RefreshCw className={cn('w-4 h-4', (loading || refreshing) && 'animate-spin')} />
          </button>

          {onOpenAddFriends && (
            <button
              type="button"
              onClick={() => {
                onCloseModal();
                onOpenAddFriends();
              }}
              className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Friends</span>
            </button>
          )}
        </div>
      </div>

      {/* Search */}
      {friends.length > 0 && (
        <div className="relative">
          <Search className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search friends by name or @username..."
            className="w-full ps-9 pe-3.5 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700/70 text-xs text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:border-blue-500"
          />
        </div>
      )}

      {error && (
        <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="py-10 flex flex-col items-center justify-center gap-2 text-neutral-500 dark:text-neutral-400">
          <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
          <span className="text-xs font-medium">Loading your friends...</span>
        </div>
      ) : filteredFriends.length === 0 ? (
        <div className="py-10 px-4 rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 text-center space-y-2.5">
          <div className="w-11 h-11 rounded-2xl bg-neutral-100 dark:bg-neutral-800 mx-auto flex items-center justify-center text-neutral-400">
            <Users className="w-5 h-5" />
          </div>
          <p className="text-sm font-bold text-neutral-800 dark:text-neutral-200">
            {search.trim() ? 'No matching friends found' : 'No friends added yet'}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 max-w-xs mx-auto">
            {search.trim()
              ? 'Try searching with a different name or username.'
              : 'When you and someone add each other as friends, they will appear right here.'}
          </p>
          {!search.trim() && onOpenAddFriends && (
            <button
              type="button"
              onClick={() => {
                onCloseModal();
                onOpenAddFriends();
              }}
              className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Find Friends</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredFriends.map((friend) => {
            const isConfirming = confirmRemoveId === friend.id;
            const isRemoving = removingId === friend.id;

            return (
              <div
                key={friend.id}
                className="p-3 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-700/60 flex items-center justify-between gap-2.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (onSelectUser) {
                      onCloseModal();
                      onSelectUser(friend);
                    }
                  }}
                  className={cn(
                    'flex items-center gap-3 min-w-0 flex-1 text-start',
                    onSelectUser && 'cursor-pointer hover:opacity-90'
                  )}
                >
                  <UserAvatar
                    src={friend.avatar_url}
                    name={friend.display_name || friend.username}
                    id={friend.id}
                    size="md"
                    isOnline={Boolean(friend.is_online)}
                    showStatus
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                        {friend.display_name || friend.username || 'User'}
                      </span>
                      {friend.is_verified && <VerifiedBadge size="xs" />}
                    </div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                      @{friend.username || 'user'}
                      {friend.is_online ? ' · Online' : ''}
                    </p>
                  </div>
                </button>

                {isConfirming ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => void handleConfirmRemove(friend.id)}
                      className="px-2.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                    >
                      {isRemoving ? '...' : 'Unfriend'}
                    </button>
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => setConfirmRemoveId(null)}
                      className="px-2.5 py-1.5 rounded-xl bg-neutral-200 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-[11px] font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onStartChat && (
                      <button
                        type="button"
                        onClick={() => {
                          onCloseModal();
                          void onStartChat(friend.id, friend);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-blue-600/10 hover:bg-blue-600/20 border border-blue-600/20 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                        title="Send message"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Message</span>
                      </button>
                    )}

                    {onRemoveFriend && (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(friend.id)}
                        className="p-2 rounded-xl bg-neutral-200/70 dark:bg-neutral-700/60 hover:bg-red-500/15 text-neutral-500 hover:text-red-600 dark:text-neutral-400 dark:hover:text-red-400 transition-colors cursor-pointer"
                        title="Remove friend"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-neutral-400 dark:text-neutral-500 text-center pt-1">
        Your friends list is private and only visible inside your account settings.
      </p>
    </div>
  );
};
