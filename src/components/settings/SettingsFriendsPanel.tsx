import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  MessageSquare,
  UserMinus,
  Users,
  UserPlus,
  Loader2,
  RefreshCw,
  AlertTriangle,
  ChevronRight,
  X,
} from 'lucide-react';
import { Profile } from '@/src/types';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { fetchFriendsListApi } from '@/src/lib/friendsApi';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { fetchPublicProfileFs } from '@/src/lib/firebase/services';
import { cn } from '@/src/lib/utils';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';

const ALPHABET_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');

function getFriendSortName(profile: Profile): string {
  return String(profile.display_name || profile.username || '').trim();
}

function getAlphabetBucket(profile: Profile): string {
  const name = getFriendSortName(profile);
  const first = name.charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : '#';
}

interface SettingsFriendsPanelProps {
  currentUserId?: string | null;
  friendIds: string[];
  onStartChat?: (userId: string, profile?: Profile) => void | Promise<void>;
  onSelectUser?: (profile: Profile) => void;
  onRemoveFriend?: (targetUserId: string) => Promise<boolean>;
  onOpenAddFriends?: () => void;
  onCloseModal: () => void;
  closeOnSelectUser?: boolean;
  isUserOnline?: (profile?: Profile | null) => boolean;
}

export const SettingsFriendsPanel: React.FC<SettingsFriendsPanelProps> = ({
  currentUserId,
  friendIds,
  onStartChat,
  onSelectUser,
  onRemoveFriend,
  onOpenAddFriends,
  onCloseModal,
  closeOnSelectUser = true,
  isUserOnline,
}) => {
  const [friends, setFriends] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [friendToRemove, setFriendToRemove] = useState<Profile | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [activeJumpLetter, setActiveJumpLetter] = useState<string | null>(null);
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);

  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useBackHandler(
    Boolean(friendToRemove),
    () => setFriendToRemove(null),
    BACK_PRIORITY.TOP_OVERLAY
  );

  useEffect(() => {
    return () => {
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showFeedback = (msg: string) => {
    setFeedbackToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setFeedbackToast(null), 2800);
  };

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

        try {
          const apiFriends = await fetchFriendsListApi();
          for (const p of apiFriends) {
            if (p?.id && p.id !== currentUserId) {
              byId.set(p.id, p);
            }
          }
        } catch {
          // Fall through to Firestore profile lookup if backend is unavailable
        }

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
          for (const fid of liveIds) {
            if (!byId.has(fid)) {
              const nowIso = new Date().toISOString();
              byId.set(fid, {
                id: fid,
                username: 'user',
                display_name: 'LiveConnect User',
                avatar_url: null,
                bio: null,
                is_online: false,
                last_seen: nowIso,
                created_at: nowIso,
                updated_at: nowIso,
              });
            }
          }
        }

        let list: Profile[];
        if (isFirebaseSessionActive(currentUserId) && liveIds.length > 0) {
          const liveSet = new Set(liveIds);
          list = Array.from(byId.values()).filter((p) => liveSet.has(p.id));
        } else {
          list = Array.from(byId.values());
        }

        // Strict A to Z alphabetical sort (non-letters grouped under # at end)
        list.sort((a, b) => {
          const bucketA = getAlphabetBucket(a);
          const bucketB = getAlphabetBucket(b);
          if (bucketA === '#' && bucketB !== '#') return 1;
          if (bucketB === '#' && bucketA !== '#') return -1;
          const cmp = getFriendSortName(a).localeCompare(getFriendSortName(b), undefined, {
            sensitivity: 'base',
          });
          if (cmp !== 0) return cmp;
          return String(a.username || '').localeCompare(String(b.username || ''), undefined, {
            sensitivity: 'base',
          });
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

  const groupedSections = useMemo(() => {
    const map = new Map<string, Profile[]>();
    for (const friend of filteredFriends) {
      const letter = getAlphabetBucket(friend);
      const bucket = map.get(letter);
      if (bucket) bucket.push(friend);
      else map.set(letter, [friend]);
    }
    return ALPHABET_LETTERS.filter((letter) => map.has(letter)).map((letter) => ({
      letter,
      items: map.get(letter)!,
    }));
  }, [filteredFriends]);

  const availableLetters = useMemo(
    () => new Set(groupedSections.map((s) => s.letter)),
    [groupedSections]
  );

  const onlineCount = useMemo(
    () =>
      friends.filter((f) => (isUserOnline ? isUserOnline(f) : Boolean(f.is_online))).length,
    [friends, isUserOnline]
  );

  const handleJumpToLetter = (letter: string) => {
    const targetEl = sectionRefs.current[letter];
    if (!targetEl) return;
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveJumpLetter(letter);
    if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = setTimeout(() => setActiveJumpLetter(null), 900);
  };

  const handleConfirmRemove = async () => {
    if (!friendToRemove || !onRemoveFriend || removingId) return;
    const target = friendToRemove;
    setRemovingId(target.id);
    try {
      const ok = await onRemoveFriend(target.id);
      if (ok) {
        setFriends((prev) => prev.filter((f) => f.id !== target.id));
        setFriendToRemove(null);
        showFeedback(`Removed ${target.display_name || `@${target.username}`} from friends`);
      } else {
        setError('Could not remove friend right now. Please try again.');
        setFriendToRemove(null);
      }
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-4 relative">
      {/* Subtle feedback toast */}
      {feedbackToast && (
        <div className="sticky top-1 z-20 mx-auto w-fit px-3.5 py-2 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-semibold shadow-lg">
          {feedbackToast}
        </div>
      )}

      {/* Header Summary + Refresh + Add */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
            My Friends ({friends.length})
          </h4>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            {onlineCount > 0 ? `${onlineCount} online now · Sorted A to Z` : 'Sorted A to Z · Only visible to you'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadFriends(true)}
            disabled={loading || refreshing}
            className="min-h-[40px] min-w-[40px] p-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center"
            title="Refresh friends list"
            aria-label="Refresh friends list"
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
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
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
            className="w-full ps-9 pe-9 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700/70 text-sm text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:border-blue-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* A-Z Quick Jump Strip when multiple letters exist */}
      {!loading && groupedSections.length > 1 && (
        <div
          aria-label="Alphabetical quick jump"
          className="flex items-center gap-0.5 overflow-x-auto pb-1 no-scrollbar"
        >
          {ALPHABET_LETTERS.map((letter) => {
            const hasItems = availableLetters.has(letter);
            const isActive = activeJumpLetter === letter;
            return (
              <button
                key={letter}
                type="button"
                disabled={!hasItems}
                onClick={() => handleJumpToLetter(letter)}
                className={cn(
                  'min-w-[26px] h-7 px-1 rounded-lg text-[11px] font-bold transition-colors shrink-0 flex items-center justify-center',
                  isActive
                    ? 'bg-blue-600 text-white'
                    : hasItems
                      ? 'text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer'
                      : 'text-neutral-300 dark:text-neutral-700 cursor-default'
                )}
              >
                {letter}
              </button>
            );
          })}
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="py-10 flex flex-col items-center justify-center gap-2 text-neutral-500 dark:text-neutral-400">
          <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
          <span className="text-xs font-medium">Loading your friends...</span>
        </div>
      ) : groupedSections.length === 0 ? (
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
              : 'When you and someone add each other as friends, they will appear here sorted A to Z.'}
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
        <div className="space-y-4">
          {groupedSections.map(({ letter, items }) => (
            <div
              key={letter}
              ref={(el) => {
                sectionRefs.current[letter] = el;
              }}
              className="scroll-mt-2 space-y-1.5"
            >
              {/* Clean editorial A-Z Letter Divider */}
              <div className="flex items-center justify-between px-1 pb-1 border-b border-neutral-200/80 dark:border-neutral-800">
                <span className="text-xs font-extrabold text-blue-600 dark:text-blue-400">
                  {letter}
                </span>
                <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500 tabular-nums">
                  {items.length}
                </span>
              </div>

              <div className="divide-y divide-neutral-100 dark:divide-neutral-800/70 rounded-2xl bg-neutral-50/70 dark:bg-neutral-800/35 border border-neutral-200/80 dark:border-neutral-800 overflow-hidden">
                {items.map((friend) => {
                  const friendOnline = isUserOnline
                    ? isUserOnline(friend)
                    : Boolean(friend.is_online);

                  return (
                    <div
                      key={friend.id}
                      className="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-neutral-100/70 dark:hover:bg-neutral-800/70 transition-colors"
                    >
                      {/* Tap Friend Row to Open ID / Profile */}
                      <button
                        type="button"
                        onClick={() => {
                          if (onSelectUser) {
                            if (closeOnSelectUser) {
                              onCloseModal();
                            }
                            onSelectUser(friend);
                          }
                        }}
                        className={cn(
                          'flex items-center gap-3 min-w-0 flex-1 min-h-[44px] text-start',
                          onSelectUser && 'cursor-pointer group'
                        )}
                      >
                        <UserAvatar
                          src={friend.avatar_url}
                          name={friend.display_name || friend.username}
                          id={friend.id}
                          size="md"
                          isOnline={friendOnline}
                          showStatus
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                              {friend.display_name || friend.username || 'User'}
                            </span>
                            {friend.is_verified && <VerifiedBadge size="xs" />}
                          </div>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                            @{friend.username || 'user'}
                            {friendOnline ? ' · Online' : ''}
                          </p>
                        </div>
                        {onSelectUser && (
                          <ChevronRight className="w-4 h-4 text-neutral-300 dark:text-neutral-600 group-hover:text-blue-500 shrink-0 hidden sm:block rtl:rotate-180" />
                        )}
                      </button>

                      {/* Message & Remove Actions */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onStartChat && (
                          <button
                            type="button"
                            onClick={() => {
                              onCloseModal();
                              void onStartChat(friend.id, friend);
                            }}
                            className="min-h-[40px] min-w-[40px] px-2.5 py-2 rounded-xl bg-blue-600/10 hover:bg-blue-600/20 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                            title="Open chat"
                            aria-label={`Message ${friend.display_name || friend.username}`}
                          >
                            <MessageSquare className="w-4 h-4" />
                            <span className="hidden sm:inline">Chat</span>
                          </button>
                        )}

                        {onRemoveFriend && (
                          <button
                            type="button"
                            onClick={() => setFriendToRemove(friend)}
                            className="min-h-[40px] min-w-[40px] px-2.5 py-2 rounded-xl bg-neutral-200/70 dark:bg-neutral-700/60 hover:bg-rose-500/15 text-neutral-600 hover:text-rose-600 dark:text-neutral-300 dark:hover:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="Remove friend"
                            aria-label={`Remove ${friend.display_name || friend.username}`}
                          >
                            <UserMinus className="w-4 h-4" />
                            <span className="hidden sm:inline">Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-neutral-400 dark:text-neutral-500 text-center pt-1">
        Tap any friend to open their profile ID, send a message, or remove them.
      </p>

      {/* Remove Friend Confirmation Dialog */}
      {friendToRemove && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-6 max-w-sm w-full space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>

            <div className="space-y-1.5">
              <h4 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                Remove {friendToRemove.display_name || `@${friendToRemove.username}`}?
              </h4>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                They will be removed from your friends list. You can send a friend request again anytime from their profile.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={Boolean(removingId)}
                onClick={() => setFriendToRemove(null)}
                className="min-h-[44px] py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 font-semibold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(removingId)}
                onClick={() => void handleConfirmRemove()}
                className="min-h-[44px] py-2.5 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-md shadow-rose-600/20 transition-all active:scale-95 cursor-pointer disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
              >
                {removingId === friendToRemove.id ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Removing...</span>
                  </>
                ) : (
                  <span>Remove Friend</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
