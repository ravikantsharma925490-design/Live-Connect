import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  MoreVertical,
  UserPlus,
  Users,
  Contact,
  ChevronRight,
  X,
  Search,
  Share2,
  Check,
  Loader2,
  UserCheck,
  Lock,
  Sparkles,
  QrCode,
  MessageSquare,
} from 'lucide-react';
import {
  ContactMatchUser,
  FriendRequestItem,
  FriendSuggestion,
  Profile,
  UserRelationStatus,
} from '@/src/types';
import { AddFriendButton, FriendActionHandlers } from '@/src/components/profile/AddFriendButton';
import {
  dismissFriendSuggestionApi,
  fetchFriendSuggestionsApi,
  matchContactsApi,
} from '@/src/lib/friendsApi';
import {
  DeviceContactEntry,
  readDeviceContactsSafe,
  shareInviteLinkSafe,
} from '@/src/lib/capacitorPlugins';
import { getDialCodeForCountryName } from '@/src/lib/phoneCountries';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';
import { cn } from '@/src/lib/utils';

type FriendsTab = 'find' | 'contacts';

interface AddFriendsScreenProps extends FriendActionHandlers {
  isOpen: boolean;
  onClose: () => void;
  currentUser: Profile | null;
  findFriendsEnabled: boolean;
  onToggleFindFriends: (enabled: boolean) => Promise<any>;
  onSelectUser: (profile: Profile) => void;
  onStartChat?: (userId: string, profile?: Profile) => void;
  onOpenQrScanner?: () => void;
  incomingRequests?: FriendRequestItem[];
  incomingRequestsCount?: number;
  initialShowRequests?: boolean;
  getRelationStatus?: (userId: string) => UserRelationStatus;
}

function toProfileStub(u: {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  is_verified: boolean;
  is_private: boolean;
  is_online: boolean;
}): Profile {
  const now = new Date().toISOString();
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    avatar_url: u.avatar_url,
    bio: null,
    is_verified: u.is_verified,
    is_private: u.is_private,
    is_online: u.is_online,
    last_seen: now,
    created_at: now,
    updated_at: now,
  };
}

export const AddFriendsScreen: React.FC<AddFriendsScreenProps> = ({
  isOpen,
  onClose,
  currentUser,
  findFriendsEnabled,
  onToggleFindFriends,
  onSelectUser,
  onStartChat,
  onOpenQrScanner,
  incomingRequests = [],
  incomingRequestsCount = 0,
  initialShowRequests = false,
  getRelationStatus,
  onSendFriendRequest,
  onCancelFriendRequest,
  onRespondFriendRequest,
  onRemoveFriend,
}) => {
  const [activeTab, setActiveTab] = useState<FriendsTab>('find');
  const [showRequestsView, setShowRequestsView] = useState<boolean>(initialShowRequests);
  const [menuOpen, setMenuOpen] = useState(false);
  const [togglingFindFriends, setTogglingFindFriends] = useState(false);
  const [requestBusyId, setRequestBusyId] = useState<string | null>(null);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);

  // Suggestions pagination
  const [suggestions, setSuggestions] = useState<FriendSuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Contacts state
  const [contactsStep, setContactsStep] = useState<'prompt' | 'loading' | 'loaded' | 'error'>('prompt');
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [matchedUsers, setMatchedUsers] = useState<ContactMatchUser[]>([]);
  const [unmatchedContacts, setUnmatchedContacts] = useState<DeviceContactEntry[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [inviteToastMap, setInviteToastMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (isOpen) {
      setMenuOpen(false);
      setShowRequestsView(Boolean(initialShowRequests));
      setRequestNotice(null);
    }
  }, [isOpen, initialShowRequests]);

  useEffect(() => {
    if (!requestNotice) return;
    const t = setTimeout(() => setRequestNotice(null), 2800);
    return () => clearTimeout(t);
  }, [requestNotice]);

  useBackHandler(
    isOpen && menuOpen,
    () => setMenuOpen(false),
    BACK_PRIORITY.TOP_OVERLAY
  );

  useBackHandler(
    isOpen && !menuOpen && showRequestsView,
    () => setShowRequestsView(false),
    BACK_PRIORITY.NESTED_MODAL
  );

  useBackHandler(
    isOpen && !menuOpen && !showRequestsView,
    onClose,
    BACK_PRIORITY.MODAL
  );

  const loadSuggestionsPage = useCallback(
    async (offsetToLoad: number, replace: boolean) => {
      if (!findFriendsEnabled) {
        setSuggestions([]);
        setHasMore(false);
        setNextOffset(0);
        return;
      }

      if (replace) {
        setSuggestionsLoading(true);
      } else {
        setLoadingMore(true);
      }
      setSuggestionsError(null);

      try {
        const res = await fetchFriendSuggestionsApi(offsetToLoad, 25);
        if (!res.enabled) {
          setSuggestions([]);
          setHasMore(false);
          setNextOffset(0);
          return;
        }
        setSuggestions((prev) => {
          if (replace) return res.suggestions;
          const seen = new Set(prev.map((p) => p.id));
          const merged = [...prev];
          for (const item of res.suggestions) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        setHasMore(Boolean(res.hasMore));
        setNextOffset(res.nextOffset);
      } catch (err: any) {
        setSuggestionsError(err?.message || 'Unable to load suggestions.');
      } finally {
        setSuggestionsLoading(false);
        setLoadingMore(false);
      }
    },
    [findFriendsEnabled]
  );

  useEffect(() => {
    if (!isOpen || activeTab !== 'find') return;
    void loadSuggestionsPage(0, true);
  }, [isOpen, activeTab, findFriendsEnabled, loadSuggestionsPage]);

  // Infinite scroll observer
  useEffect(() => {
    if (!isOpen || activeTab !== 'find' || !hasMore || loadingMore || suggestionsLoading) {
      return;
    }
    const target = sentinelRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && hasMore && !loadingMore) {
          void loadSuggestionsPage(nextOffset, false);
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [isOpen, activeTab, hasMore, loadingMore, suggestionsLoading, nextOffset, loadSuggestionsPage]);

  if (!isOpen) return null;

  const handleToggleFindFriendsSwitch = async () => {
    if (togglingFindFriends) return;
    setTogglingFindFriends(true);
    try {
      await onToggleFindFriends(!findFriendsEnabled);
    } finally {
      setTogglingFindFriends(false);
    }
  };

  const handleDismissSuggestion = async (targetId: string) => {
    setSuggestions((prev) => prev.filter((s) => s.id !== targetId));
    await dismissFriendSuggestionApi(targetId);
  };

  const handleAllowContacts = async () => {
    setContactsStep('loading');
    setContactsError(null);
    try {
      const readRes = await readDeviceContactsSafe();
      if (readRes.status !== 'granted') {
        setContactsError(
          readRes.error || 'Contacts access is required to find people you know on LiveConnect.'
        );
        setContactsStep('error');
        return;
      }

      const defaultDial = getDialCodeForCountryName(currentUser?.country);
      const flatPhones: Array<{ rawPhone: string }> = [];
      const phoneToContactIdx: number[] = [];

      readRes.contacts.forEach((contact, contactIdx) => {
        for (const p of contact.phones) {
          flatPhones.push({ rawPhone: p });
          phoneToContactIdx.push(contactIdx);
        }
      });

      if (flatPhones.length === 0) {
        setMatchedUsers([]);
        setUnmatchedContacts(readRes.contacts);
        setContactsStep('loaded');
        return;
      }

      const matchRes = await matchContactsApi(flatPhones, defaultDial);
      const matchedContactIndices = new Set<number>();
      for (const flatIdx of matchRes.matchedInputIndices || []) {
        const contactIdx = phoneToContactIdx[flatIdx];
        if (typeof contactIdx === 'number') {
          matchedContactIndices.add(contactIdx);
        }
      }

      const unmatched: DeviceContactEntry[] = [];
      readRes.contacts.forEach((contact, idx) => {
        if (!matchedContactIndices.has(idx)) {
          unmatched.push(contact);
        }
      });

      setMatchedUsers(matchRes.matches || []);
      setUnmatchedContacts(unmatched);
      setContactsStep('loaded');
    } catch (err: any) {
      setContactsError(err?.message || 'Could not match contacts right now.');
      setContactsStep('error');
    }
  };

  const handleInviteContact = async (contact: DeviceContactEntry) => {
    const res = await shareInviteLinkSafe(contact.name);
    if (res === 'shared' || res === 'copied') {
      setInviteToastMap((prev) => ({
        ...prev,
        [contact.id]: res === 'copied' ? 'Link copied' : 'Shared',
      }));
      setTimeout(() => {
        setInviteToastMap((prev) => {
          const next = { ...prev };
          delete next[contact.id];
          return next;
        });
      }, 2200);
    }
  };

  const cQuery = contactSearch.trim().toLowerCase();
  const filteredMatches = cQuery
    ? matchedUsers.filter(
        (u) =>
          u.display_name.toLowerCase().includes(cQuery) ||
          u.username.toLowerCase().includes(cQuery)
      )
    : matchedUsers;

  const filteredUnmatched = cQuery
    ? unmatchedContacts.filter((c) => c.name.toLowerCase().includes(cQuery))
    : unmatchedContacts;

  return (
    <div className="fixed inset-0 z-40 bg-neutral-100 dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 flex flex-col animate-in fade-in duration-150">
      {/* Top Header */}
      <header className="shrink-0 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-800 px-3 sm:px-5 h-14 flex items-center justify-between gap-3 relative z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (showRequestsView) {
                setShowRequestsView(false);
              } else {
                onClose();
              }
            }}
            className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-200 transition-colors cursor-pointer"
            aria-label="Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-base sm:text-lg font-extrabold tracking-tight truncate">
            {showRequestsView ? 'Friend Requests' : 'Add Friends'}
          </h1>
        </div>

        {/* Top-Right Scan QR + 3-dot Menu */}
        <div className="flex items-center gap-1.5 relative">
          {onOpenQrScanner && (
            <button
              type="button"
              onClick={onOpenQrScanner}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Scan QR</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-600 dark:text-neutral-300 transition-colors cursor-pointer"
            aria-label="Add Friends options"
          >
            <MoreVertical className="w-5 h-5" />
          </button>

          {menuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setMenuOpen(false)}
              />
              <div className="absolute end-0 mt-1.5 w-64 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl p-3.5 z-20 space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-neutral-900 dark:text-neutral-100">
                      Find Friends
                    </p>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {findFriendsEnabled ? 'Suggestions visible' : 'Suggestions turned off'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={findFriendsEnabled}
                    disabled={togglingFindFriends}
                    onClick={handleToggleFindFriendsSwitch}
                    className={cn(
                      'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200',
                      findFriendsEnabled ? 'bg-blue-600' : 'bg-neutral-300 dark:bg-neutral-700',
                      togglingFindFriends && 'opacity-60'
                    )}
                  >
                    <span
                      className={cn(
                        'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200',
                        findFriendsEnabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                      )}
                    />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Two Tabs (hidden while viewing incoming Friend Requests sub-screen) */}
      {!showRequestsView && (
        <div className="shrink-0 bg-white dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-800 px-4">
          <div className="max-w-2xl mx-auto grid grid-cols-2">
            <button
              type="button"
              onClick={() => setActiveTab('find')}
              className={cn(
                'py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors flex items-center justify-center gap-1.5 cursor-pointer',
                activeTab === 'find'
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
              )}
            >
              <Sparkles className="w-4 h-4" />
              <span>Find Friends</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('contacts')}
              className={cn(
                'py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors flex items-center justify-center gap-1.5 cursor-pointer',
                activeTab === 'contacts'
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
              )}
            >
              <Contact className="w-4 h-4" />
              <span>All Contacts</span>
            </button>
          </div>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 pb-20">
        <div className="max-w-2xl mx-auto space-y-4">
          {requestNotice && (
            <div className="px-4 py-2.5 rounded-2xl bg-emerald-500/12 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
              <UserCheck className="w-4 h-4 shrink-0" />
              <span>{requestNotice}</span>
            </div>
          )}

          {showRequestsView ? (
            <div className="space-y-3">
              {incomingRequests.length === 0 ? (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-10 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-400 flex items-center justify-center mx-auto">
                    <UserPlus className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    No pending friend requests
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    When someone sends you a friend request, it will appear here.
                  </p>
                </div>
              ) : (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
                  {incomingRequests.map((req) => {
                    const busyThis = requestBusyId === req.requesterId;
                    return (
                      <div
                        key={req.id}
                        className="p-3.5 sm:p-4 flex items-center justify-between gap-3"
                      >
                        <div
                          onClick={() => onSelectUser(req.profile)}
                          className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer"
                        >
                          <UserAvatar
                            src={req.profile.avatar_url}
                            name={req.profile.display_name}
                            id={req.profile.id}
                            size="lg"
                            showStatus
                            isOnline={req.profile.is_online}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                                {req.profile.display_name}
                              </span>
                              {req.profile.is_verified && <VerifiedBadge size="xs" />}
                            </div>
                            <p className="text-xs text-neutral-500 truncate">
                              @{req.profile.username}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyThis || !onRespondFriendRequest}
                            onClick={async () => {
                              if (!onRespondFriendRequest) return;
                              setRequestBusyId(req.requesterId);
                              try {
                                const res = await onRespondFriendRequest(
                                  req.requesterId,
                                  'accept',
                                  req.profile
                                );
                                if (res.success) {
                                  setRequestNotice('You are now friends! Chat and calling unlocked.');
                                } else if (res.error) {
                                  setRequestNotice(res.error);
                                }
                              } finally {
                                setRequestBusyId(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-60"
                          >
                            {busyThis ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>Accept</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyThis || !onRespondFriendRequest}
                            onClick={async () => {
                              if (!onRespondFriendRequest) return;
                              setRequestBusyId(req.requesterId);
                              try {
                                await onRespondFriendRequest(req.requesterId, 'reject', req.profile);
                              } finally {
                                setRequestBusyId(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-60"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : activeTab === 'find' ? (
            <>
              {/* Friend Requests entry row (pending count badge only for signed-in user) */}
              <button
                type="button"
                onClick={() => setShowRequestsView(true)}
                className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 hover:border-blue-400 dark:hover:border-blue-700 rounded-2xl px-4 py-3.5 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-blue-600/12 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                    <UserPlus className="w-5 h-5" />
                  </div>
                  <div className="text-start min-w-0">
                    <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                      Friend Requests
                    </p>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                      {incomingRequestsCount > 0
                        ? 'Accept requests to start chatting and calling'
                        : 'No pending requests'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {incomingRequestsCount > 0 && (
                    <span className="min-w-5 h-5 px-1.5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center tabular-nums">
                      {incomingRequestsCount > 99 ? '99+' : incomingRequestsCount}
                    </span>
                  )}
                  <ChevronRight className="w-4 h-4 text-neutral-400 rtl:rotate-180" />
                </div>
              </button>

              {/* Find Friends Suggestions or Turned-Off State */}
              {!findFriendsEnabled ? (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-10 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-500 flex items-center justify-center mx-auto">
                    <Lock className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    Find Friends is off
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 max-w-xs mx-auto">
                    Turn Find Friends back on anytime to discover people on LiveConnect.
                  </p>
                  <button
                    type="button"
                    disabled={togglingFindFriends}
                    onClick={handleToggleFindFriendsSwitch}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-600/20 cursor-pointer disabled:opacity-50"
                  >
                    Turn On
                  </button>
                </div>
              ) : suggestionsLoading ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-neutral-400">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                  <span className="text-xs font-medium">Finding suggestions...</span>
                </div>
              ) : suggestionsError ? (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-8 text-center space-y-3">
                  <p className="text-xs text-rose-500 font-medium">{suggestionsError}</p>
                  <button
                    type="button"
                    onClick={() => void loadSuggestionsPage(0, true)}
                    className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : suggestions.length === 0 ? (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-10 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-neutral-400 flex items-center justify-center mx-auto">
                    <Users className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                    No suggestions right now
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Check back later or try matching friends from All Contacts.
                  </p>
                </div>
              ) : (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
                  {suggestions.map((item) => {
                    const profStub = toProfileStub(item);
                    return (
                      <div
                        key={item.id}
                        className="p-3.5 sm:p-4 flex items-center justify-between gap-3 hover:bg-neutral-50/70 dark:hover:bg-neutral-800/40 transition-colors"
                      >
                        <div
                          onClick={() => onSelectUser(profStub)}
                          className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer"
                        >
                          <UserAvatar
                            src={item.avatar_url}
                            name={item.display_name}
                            id={item.id}
                            size="lg"
                            showStatus
                            isOnline={item.is_online}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                                {item.display_name}
                              </span>
                              {item.is_verified && <VerifiedBadge size="xs" />}
                            </div>
                            <p className="text-xs text-neutral-500 truncate">@{item.username}</p>
                            {item.subtitle && (
                              <p className="text-[11px] font-medium text-blue-600 dark:text-blue-400 mt-0.5 truncate">
                                {item.subtitle}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <AddFriendButton
                            targetUserId={item.id}
                            targetProfile={profStub}
                            relationStatus={getRelationStatus ? getRelationStatus(item.id) : undefined}
                            onSendFriendRequest={onSendFriendRequest}
                            onCancelFriendRequest={onCancelFriendRequest}
                            onRespondFriendRequest={onRespondFriendRequest}
                            onRemoveFriend={onRemoveFriend}
                            showChatWhenFriend={Boolean(onStartChat)}
                            onOpenChat={
                              onStartChat
                                ? (uid, prof) => {
                                    onStartChat(uid, prof);
                                    onClose();
                                  }
                                : undefined
                            }
                            onAccepted={() =>
                              setRequestNotice('You are now friends! Chat and calling unlocked.')
                            }
                            onError={(msg) => setRequestNotice(msg)}
                          />
                          <button
                            type="button"
                            onClick={() => void handleDismissSuggestion(item.id)}
                            title="Dismiss"
                            aria-label={`Dismiss ${item.display_name}`}
                            className="p-1.5 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {/* Infinite scroll sentinel */}
                  {hasMore && (
                    <div ref={sentinelRef} className="py-4 flex justify-center">
                      {loadingMore ? (
                        <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                      ) : (
                        <button
                          type="button"
                          onClick={() => void loadSuggestionsPage(nextOffset, false)}
                          className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Load more suggestions
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* ALL CONTACTS TAB */
            <>
              {contactsStep === 'prompt' && (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-8 sm:p-10 text-center space-y-4">
                  <div className="w-14 h-14 rounded-2xl bg-blue-600/15 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
                    <Contact className="w-7 h-7" />
                  </div>
                  <div className="space-y-1.5 max-w-sm mx-auto">
                    <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                      Find people you know on LiveConnect
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                      Match contacts who already use LiveConnect and invite friends who have not joined yet. Numbers are matched privately and never saved on our servers.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAllowContacts()}
                    className="px-6 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold shadow-lg shadow-blue-600/20 transition-all active:scale-95 cursor-pointer"
                  >
                    Allow contacts
                  </button>
                </div>
              )}

              {contactsStep === 'loading' && (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-neutral-400">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                  <span className="text-xs font-medium">Checking contacts...</span>
                </div>
              )}

              {contactsStep === 'error' && (
                <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-8 text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
                    <Contact className="w-6 h-6" />
                  </div>
                  <div className="space-y-1 max-w-sm mx-auto">
                    <h3 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      Contacts unavailable
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {contactsError}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAllowContacts()}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                  >
                    Try Again
                  </button>
                </div>
              )}

              {contactsStep === 'loaded' && (
                <div className="space-y-4">
                  {/* Search Filter */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      placeholder="Search contacts..."
                      className="w-full ps-9 pe-3.5 py-2.5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </div>

                  {/* Matched LiveConnect Users */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500 px-1">
                      On LiveConnect ({filteredMatches.length})
                    </h3>
                    {filteredMatches.length === 0 ? (
                      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5 text-center text-xs text-neutral-500">
                        No matching contacts found on LiveConnect yet.
                      </div>
                    ) : (
                      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
                        {filteredMatches.map((m) => {
                          const profStub = toProfileStub(m);
                          return (
                            <div
                              key={m.id}
                              className="p-3.5 sm:p-4 flex items-center justify-between gap-3"
                            >
                              <div
                                onClick={() => onSelectUser(profStub)}
                                className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer"
                              >
                                <UserAvatar
                                  src={m.avatar_url}
                                  name={m.display_name}
                                  id={m.id}
                                  size="lg"
                                  showStatus
                                  isOnline={m.is_online}
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1 min-w-0">
                                    <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                                      {m.display_name}
                                    </span>
                                    {m.is_verified && <VerifiedBadge size="xs" />}
                                  </div>
                                  <p className="text-xs text-neutral-500 truncate">@{m.username}</p>
                                </div>
                              </div>

                              <div className="shrink-0">
                                <AddFriendButton
                                  targetUserId={m.id}
                                  targetProfile={profStub}
                                  relationStatus={getRelationStatus ? getRelationStatus(m.id) : undefined}
                                  onSendFriendRequest={onSendFriendRequest}
                                  onCancelFriendRequest={onCancelFriendRequest}
                                  onRespondFriendRequest={onRespondFriendRequest}
                                  onRemoveFriend={onRemoveFriend}
                                  showChatWhenFriend={Boolean(onStartChat)}
                                  onOpenChat={
                                    onStartChat
                                      ? (uid, prof) => {
                                          onStartChat(uid, prof);
                                          onClose();
                                        }
                                      : undefined
                                  }
                                  onAccepted={() =>
                                    setRequestNotice('You are now friends! Chat and calling unlocked.')
                                  }
                                  onError={(msg) => setRequestNotice(msg)}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Unmatched Contacts to Invite */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500 px-1">
                      Invite to LiveConnect ({filteredUnmatched.length})
                    </h3>
                    {filteredUnmatched.length === 0 ? (
                      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5 text-center text-xs text-neutral-500">
                        No contacts to invite.
                      </div>
                    ) : (
                      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
                        {filteredUnmatched.map((contact) => {
                          const feedback = inviteToastMap[contact.id];
                          return (
                            <div
                              key={contact.id}
                              className="p-3.5 sm:p-4 flex items-center justify-between gap-3"
                            >
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                <UserAvatar
                                  src={null}
                                  name={contact.name}
                                  id={contact.id}
                                  size="md"
                                />
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                                    {contact.name}
                                  </p>
                                  <p className="text-xs text-neutral-500 truncate">
                                    {contact.phones[0] || ''}
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() => void handleInviteContact(contact)}
                                className="px-3.5 py-1.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-blue-600 hover:text-white text-neutral-800 dark:text-neutral-200 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                              >
                                {feedback ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                    <span>{feedback}</span>
                                  </>
                                ) : (
                                  <>
                                    <Share2 className="w-3.5 h-3.5" />
                                    <span>Invite</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
