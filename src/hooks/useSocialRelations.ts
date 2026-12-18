import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { FollowRequestItem, Profile, UserRelationStatus } from '@/src/types';
import { FollowStatus } from '@/src/components/profile/FollowButton';
import {
  loadLocalFollows,
  saveLocalFollows,
  saveCachedProfile,
  loadCachedProfiles,
  loadCachedFollowersList,
  saveCachedFollowersList,
  loadCachedFollowingList,
  saveCachedFollowingList,
  saveMultipleCachedProfiles,
} from '@/src/lib/social-cache';
import {
  auth,
  db,
  isFirebaseSessionActive,
} from '@/src/lib/firebase/client';
import {
  fetchRelationStatusFs,
  fetchTargetAccountPrivacyFs,
  followUserFs,
  unfollowUserFs,
  cancelFollowRequestFs,
  respondFollowRequestFs,
  blockUserFs,
  unblockUserFs,
  fetchMultiplePublicProfilesFs,
} from '@/src/lib/firebase/services';
import {
  fetchFollowRequestsApi,
  cancelFollowRequestApi,
  respondFollowRequestApi,
} from '@/src/lib/friendsApi';
import { getAuthHeaders } from '@/src/lib/authHeader';

const COUNTS_CACHE_PREFIX = 'liveconnect_social_counts_';

function loadCachedCountsMap(
  userId?: string
): Record<string, { followers: number; following: number }> {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = localStorage.getItem(`${COUNTS_CACHE_PREFIX}${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveCachedCountsMap(
  userId: string | undefined,
  counts: Record<string, { followers: number; following: number }>
) {
  if (typeof window === 'undefined' || !userId) return;
  try {
    localStorage.setItem(`${COUNTS_CACHE_PREFIX}${userId}`, JSON.stringify(counts));
  } catch {
    // ignore
  }
}

export function useSocialRelations(currentProfile?: Profile | null) {
  const currentUserId = currentProfile?.id;
  const initialLocal = useMemo(() => {
    const loc = loadLocalFollows(currentUserId);
    const cachedFollowers = loadCachedFollowersList(currentUserId);
    const cachedFollowing = loadCachedFollowingList(currentUserId);
    const following = Array.from(new Set([...loc.following, ...cachedFollowing.map((p) => p.id)]));
    const followers = Array.from(new Set([...loc.followers, ...cachedFollowers.map((p) => p.id)]));
    return { following, followers };
  }, [currentUserId]);

  const [followingSet, setFollowingSet] = useState<Set<string>>(() => new Set(initialLocal.following));
  const [followerSet, setFollowerSet] = useState<Set<string>>(() => new Set(initialLocal.followers));
  const [blockedByMeSet, setBlockedByMeSet] = useState<Set<string>>(new Set());
  const [blockedByThemSet, setBlockedByThemSet] = useState<Set<string>>(new Set());
  const [requestedToSet, setRequestedToSet] = useState<Set<string>>(new Set());
  const [followRequests, setFollowRequests] = useState<FollowRequestItem[]>([]);
  const [countsMap, setCountsMap] = useState<Record<string, { followers: number; following: number }>>(
    () => loadCachedCountsMap(currentUserId)
  );
  const [loading, setLoading] = useState<boolean>(
    () => !(initialLocal.following.length > 0 || initialLocal.followers.length > 0)
  );

  const followingSetRef = useRef(followingSet);
  const followerSetRef = useRef(followerSet);
  const blockedByMeSetRef = useRef(blockedByMeSet);
  const blockedByThemSetRef = useRef(blockedByThemSet);
  const requestedToSetRef = useRef(requestedToSet);
  const countsMapRef = useRef(countsMap);
  followingSetRef.current = followingSet;
  followerSetRef.current = followerSet;
  blockedByMeSetRef.current = blockedByMeSet;
  blockedByThemSetRef.current = blockedByThemSet;
  requestedToSetRef.current = requestedToSet;
  countsMapRef.current = countsMap;

  const inFlightRef = useRef<Set<string>>(new Set());
  const verifiedPublicReqCheckRef = useRef<Set<string>>(new Set());
  const socialBusRef = useRef<BroadcastChannel | null>(null);
  const lastSyncSigRef = useRef<{ following?: string; followers?: string }>({});
  const prevHydratedUserRef = useRef<string | undefined>(currentUserId);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(() => auth.currentUser?.uid || null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUid(fbUser?.uid || null);
    });
    return () => unsub();
  }, []);

  // Re-hydrate immediately when currentUserId transitions from undefined -> uid or switches user
  useEffect(() => {
    if (prevHydratedUserRef.current === currentUserId) return;
    prevHydratedUserRef.current = currentUserId;
    lastSyncSigRef.current = {};

    if (!currentUserId) {
      setFollowingSet(new Set());
      setFollowerSet(new Set());
      setBlockedByMeSet(new Set());
      setBlockedByThemSet(new Set());
      setRequestedToSet(new Set());
      setFollowRequests([]);
      setCountsMap({});
      setLoading(false);
      return;
    }

    const loc = loadLocalFollows(currentUserId);
    const cachedFollowers = loadCachedFollowersList(currentUserId);
    const cachedFollowing = loadCachedFollowingList(currentUserId);
    const nextFollowing = new Set([...loc.following, ...cachedFollowing.map((p) => p.id)]);
    const nextFollowers = new Set([...loc.followers, ...cachedFollowers.map((p) => p.id)]);
    const cachedCounts = loadCachedCountsMap(currentUserId);

    if (nextFollowing.size > 0 || nextFollowers.size > 0) {
      cachedCounts[currentUserId] = {
        followers: nextFollowers.size,
        following: nextFollowing.size,
      };
    }

    setFollowingSet(nextFollowing);
    setFollowerSet(nextFollowers);
    setCountsMap(cachedCounts);
    setLoading(!(nextFollowing.size > 0 || nextFollowers.size > 0));
  }, [currentUserId]);

  const fetchPublicCounts = useCallback(async () => {
    if (!currentUserId) return;
    try {
      const res = await fetch('/api/relations/all-counts');
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data?.counts || typeof data.counts !== 'object') return;
      setCountsMap((prev) => {
        const merged: Record<string, { followers: number; following: number }> = { ...prev };
        Object.entries(data.counts).forEach(([uId, c]: [string, any]) => {
          if (uId === currentUserId && isFirebaseSessionActive(currentUserId)) return;
          merged[uId] = {
            followers: Number(c?.followers || 0),
            following: Number(c?.following || 0),
          };
        });
        if (isFirebaseSessionActive(currentUserId)) {
          merged[currentUserId] = {
            followers: Array.from(followerSetRef.current).filter(
              (id) => !blockedByMeSetRef.current.has(id) && !blockedByThemSetRef.current.has(id)
            ).length,
            following: Array.from(followingSetRef.current).filter(
              (id) => !blockedByMeSetRef.current.has(id) && !blockedByThemSetRef.current.has(id)
            ).length,
          };
        }
        countsMapRef.current = merged;
        saveCachedCountsMap(currentUserId, merged);
        return merged;
      });
    } catch {
      // Non-fatal fallback
    }
  }, [currentUserId]);

  const syncDirectionToServer = useCallback(
    async (
      direction: 'following' | 'followers',
      ids: string[],
      removedIds: string[],
      isServerAuthoritative: boolean
    ) => {
      if (!currentUserId) return;
      const sortedIds = [...ids].sort();
      const sortedRemoved = [...removedIds].sort();
      const sig = `${currentUserId}|${isServerAuthoritative ? 'S' : 'C'}|${sortedIds.join(',')}|-${sortedRemoved.join(',')}`;
      if (lastSyncSigRef.current[direction] === sig) return;
      lastSyncSigRef.current[direction] = sig;

      try {
        const authHeaders = await getAuthHeaders();
        await fetch('/api/relations/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUserId,
            ...(direction === 'following'
              ? {
                  following: ids,
                  removedFollowing: removedIds,
                  authoritativeFollowing: isServerAuthoritative,
                }
              : {
                  followers: ids,
                  removedFollowers: removedIds,
                  authoritativeFollowers: isServerAuthoritative,
                }),
          }),
        });
      } catch {
        // Retry allowed on next snapshot
        lastSyncSigRef.current[direction] = undefined;
      }
    },
    [currentUserId]
  );

  // Refresh live relation status & exact follower/following counts for any target user
  const refreshUserRelations = useCallback(
    async (targetUserId: string) => {
      if (!currentUserId || !targetUserId) return;
      try {
        const authHeaders = await getAuthHeaders();
        const isFb = isFirebaseSessionActive(currentUserId);
        const [overviewRes, fsStatusRes, sqlStatusRes] = await Promise.all([
          fetch('/api/relations/user-overview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ userId: targetUserId }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          isFb && targetUserId !== currentUserId
            ? fetchRelationStatusFs(currentUserId, targetUserId).catch(() => null)
            : Promise.resolve(null),
          !isFb && targetUserId !== currentUserId
            ? fetch('/api/relations/status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ userId: currentUserId, targetUserId }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        const liveRel = fsStatusRes || sqlStatusRes;
        if (liveRel && targetUserId !== currentUserId) {
          let followingChanged = false;
          const nextFollowing = new Set<string>(followingSetRef.current);
          if (liveRel.isFollowing && !nextFollowing.has(targetUserId)) {
            nextFollowing.add(targetUserId);
            followingChanged = true;
          } else if (!liveRel.isFollowing && !liveRel.isBlocked && nextFollowing.has(targetUserId)) {
            nextFollowing.delete(targetUserId);
            followingChanged = true;
          }
          if (followingChanged) {
            followingSetRef.current = nextFollowing;
            setFollowingSet(nextFollowing);
          }

          let followersChanged = false;
          const nextFollowers = new Set<string>(followerSetRef.current);
          if (liveRel.isFollowedBy && !nextFollowers.has(targetUserId)) {
            nextFollowers.add(targetUserId);
            followersChanged = true;
          } else if (!liveRel.isFollowedBy && !liveRel.isBlocked && nextFollowers.has(targetUserId)) {
            nextFollowers.delete(targetUserId);
            followersChanged = true;
          }
          if (followersChanged) {
            followerSetRef.current = nextFollowers;
            setFollowerSet(nextFollowers);
          }

          if (followingChanged || followersChanged) {
            saveLocalFollows(currentUserId, {
              following: Array.from(nextFollowing),
              followers: Array.from(nextFollowers),
            });
          }

          setRequestedToSet((prev) => {
            const hasReq = prev.has(targetUserId);
            const shouldReq = Boolean(liveRel.isRequested && !liveRel.isFollowing && !liveRel.isBlocked);
            if (hasReq === shouldReq) return prev;
            const next = new Set(prev);
            if (shouldReq) next.add(targetUserId);
            else next.delete(targetUserId);
            requestedToSetRef.current = next;
            return next;
          });
        }

        if (overviewRes && !overviewRes.isPrivateRestricted) {
          const nextFollowersCount =
            typeof overviewRes.followersCount === 'number'
              ? overviewRes.followersCount
              : Array.isArray(overviewRes.followers)
                ? overviewRes.followers.length
                : undefined;
          const nextFollowingCount =
            typeof overviewRes.followingCount === 'number'
              ? overviewRes.followingCount
              : Array.isArray(overviewRes.following)
                ? overviewRes.following.length
                : undefined;

          if (typeof nextFollowersCount === 'number' && typeof nextFollowingCount === 'number') {
            setCountsMap((prev) => {
              const updated = {
                ...prev,
                [targetUserId]: {
                  followers:
                    targetUserId === currentUserId && isFb
                      ? followerSetRef.current.size
                      : nextFollowersCount,
                  following:
                    targetUserId === currentUserId && isFb
                      ? followingSetRef.current.size
                      : nextFollowingCount,
                },
              };
              countsMapRef.current = updated;
              saveCachedCountsMap(currentUserId, updated);
              return updated;
            });
          }

          if (Array.isArray(overviewRes.followerProfiles)) {
            saveCachedFollowersList(targetUserId, overviewRes.followerProfiles);
            saveMultipleCachedProfiles(overviewRes.followerProfiles);
          }
          if (Array.isArray(overviewRes.followingProfiles)) {
            saveCachedFollowingList(targetUserId, overviewRes.followingProfiles);
            saveMultipleCachedProfiles(overviewRes.followingProfiles);
          }
        } else if (sqlStatusRes && typeof sqlStatusRes.followersCount === 'number') {
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [targetUserId]: {
                followers: Number(sqlStatusRes.followersCount || 0),
                following: Number(sqlStatusRes.followingCount || 0),
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
        }
      } catch {
        // Non-fatal
      }
    },
    [currentUserId]
  );

  // Synchronize relations from SQLite backend when not in a Firebase session
  const fetchRelations = useCallback(async () => {
    if (!currentUserId) {
      setFollowingSet(new Set());
      setFollowerSet(new Set());
      setBlockedByMeSet(new Set());
      setBlockedByThemSet(new Set());
      setLoading(false);
      return;
    }

    if (isFirebaseSessionActive(currentUserId)) {
      await fetchPublicCounts();
      return;
    }

    try {
      const nextFollowing = new Set<string>();
      const nextFollowers = new Set<string>();
      const nextBlockedByMe = new Set<string>();
      const nextBlockedByThem = new Set<string>();
      const cMap: Record<string, { followers: number; following: number }> = {};
      let fetchedFromNetwork = false;

      const authHeaders = await getAuthHeaders();
      const [overviewResult, countsResult, followReqResult] = await Promise.allSettled([
        fetch('/api/relations/user-overview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUserId,
            username: currentProfile?.username,
          }),
        }).then((r) => (r.ok ? r.json() : null)),
        fetch('/api/relations/all-counts').then((r) => (r.ok ? r.json() : null)),
        fetchFollowRequestsApi(),
      ]);

      if (overviewResult.status === 'fulfilled' && overviewResult.value) {
        const sData = overviewResult.value;
        fetchedFromNetwork = true;
        if (Array.isArray(sData.following)) {
          sData.following.forEach((id: string) => nextFollowing.add(id));
        }
        if (Array.isArray(sData.followers)) {
          sData.followers.forEach((id: string) => nextFollowers.add(id));
        }
        if (Array.isArray(sData.blockedByMe)) {
          sData.blockedByMe.forEach((id: string) => nextBlockedByMe.add(id));
        }
        if (Array.isArray(sData.blockedByThem)) {
          sData.blockedByThem.forEach((id: string) => nextBlockedByThem.add(id));
        }
        if (Array.isArray(sData.followerProfiles)) {
          saveCachedFollowersList(currentUserId, sData.followerProfiles);
          saveMultipleCachedProfiles(sData.followerProfiles);
        }
        if (Array.isArray(sData.followingProfiles)) {
          saveCachedFollowingList(currentUserId, sData.followingProfiles);
          saveMultipleCachedProfiles(sData.followingProfiles);
        }
      }

      if (followReqResult.status === 'fulfilled' && followReqResult.value) {
        const reqData = followReqResult.value;
        setFollowRequests(reqData.incoming || []);
        const nextReqSet = new Set<string>(reqData.outgoingIds || []);
        requestedToSetRef.current = nextReqSet;
        setRequestedToSet(nextReqSet);
      }

      let hasAllCountsUpdate = false;
      if (countsResult.status === 'fulfilled' && countsResult.value?.counts) {
        hasAllCountsUpdate = true;
        Object.entries(countsResult.value.counts).forEach(([uId, c]: [string, any]) => {
          cMap[uId] = { followers: c.followers || 0, following: c.following || 0 };
        });
      }

      if (fetchedFromNetwork) {
        saveLocalFollows(currentUserId, {
          following: Array.from(nextFollowing),
          followers: Array.from(nextFollowers),
        });
        cMap[currentUserId] = {
          followers: nextFollowers.size,
          following: nextFollowing.size,
        };
        followingSetRef.current = nextFollowing;
        followerSetRef.current = nextFollowers;
        setFollowingSet(nextFollowing);
        setFollowerSet(nextFollowers);
        setBlockedByMeSet(nextBlockedByMe);
        setBlockedByThemSet(nextBlockedByThem);
      } else {
        // Transient overview failure: keep existing state (or hydrate from localStorage if empty)
        const local = loadLocalFollows(currentUserId);
        if (followingSetRef.current.size === 0 && local.following.length > 0) {
          setFollowingSet(new Set(local.following));
        }
        if (followerSetRef.current.size === 0 && local.followers.length > 0) {
          setFollowerSet(new Set(local.followers));
        }
      }

      if (hasAllCountsUpdate || fetchedFromNetwork) {
        setCountsMap((prev) => {
          const merged = { ...prev, ...cMap };
          countsMapRef.current = merged;
          saveCachedCountsMap(currentUserId, merged);
          return merged;
        });
      }
    } catch (err: any) {
      console.warn('Notice loading social relations:', err.message);
    } finally {
      setLoading(false);
    }
  }, [currentUserId, currentProfile?.username, fetchPublicCounts]);

  useEffect(() => {
    if (!currentUserId) {
      setLoading(false);
      return;
    }

    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel('liveconnect_social_sync');
      socialBusRef.current = bus;
      bus.onmessage = (ev) => {
        if (isFirebaseSessionActive(currentUserId)) {
          void fetchPublicCounts();
          const tid = ev?.data?.targetUserId || ev?.data?.targetId;
          if (tid && tid !== currentUserId) {
            void refreshUserRelations(tid);
          }
        } else {
          void fetchRelations();
        }
      };
    }

    if (isFirebaseSessionActive(currentUserId)) {
      let hasServerFollowing = false;
      let hasServerFollowers = false;
      let hasServerBlockedByMe = false;
      let hasServerBlockedByThem = false;

      void fetchPublicCounts();

      const countsInterval = setInterval(() => {
        void fetchPublicCounts();
      }, 10000);

      const unsubFollowing = onSnapshot(
        query(collection(db, 'follows'), where('followerId', '==', currentUserId)),
        (snap) => {
          if (!snap.metadata.fromCache) {
            hasServerFollowing = true;
          }
          // Ignore ONLY pre-server empty cache emissions so unfollowing the last user updates to 0 properly
          if (
            !hasServerFollowing &&
            snap.metadata.fromCache &&
            snap.empty &&
            !snap.metadata.hasPendingWrites &&
            followingSetRef.current.size > 0
          ) {
            setLoading(false);
            return;
          }
          const prevSet = followingSetRef.current;
          const next = new Set<string>();
          snap.forEach((d) => {
            const fid = d.data()?.followingId;
            if (fid) next.add(fid);
          });
          const removedIds: string[] = [];
          if (hasServerFollowing || !snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
            prevSet.forEach((id) => {
              if (!next.has(id)) removedIds.push(id);
            });
          }

          followingSetRef.current = next;
          setFollowingSet(next);
          if (requestedToSetRef.current.size > 0) {
            setRequestedToSet((prev) => {
              let changed = false;
              const pruned = new Set<string>();
              prev.forEach((tid) => {
                if (next.has(tid)) {
                  changed = true;
                } else {
                  pruned.add(tid);
                }
              });
              if (!changed) return prev;
              requestedToSetRef.current = pruned;
              return pruned;
            });
          }
          saveLocalFollows(currentUserId, {
            following: Array.from(next),
            followers: Array.from(followerSetRef.current),
          });
          if (next.size === 0) {
            saveCachedFollowingList(currentUserId, []);
          }
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [currentUserId]: {
                followers: followerSetRef.current.size,
                following: next.size,
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
          if (!snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
            void syncDirectionToServer(
              'following',
              Array.from(next),
              removedIds,
              !snap.metadata.fromCache
            );
          }
          setLoading(false);
        },
        (err) => {
          console.warn('Transient follows (following) listener error:', err?.message || err);
          setLoading(false);
        }
      );

      const unsubFollowers = onSnapshot(
        query(collection(db, 'follows'), where('followingId', '==', currentUserId)),
        (snap) => {
          if (!snap.metadata.fromCache) {
            hasServerFollowers = true;
          }
          if (
            !hasServerFollowers &&
            snap.metadata.fromCache &&
            snap.empty &&
            !snap.metadata.hasPendingWrites &&
            followerSetRef.current.size > 0
          ) {
            setLoading(false);
            return;
          }
          const prevSet = followerSetRef.current;
          const next = new Set<string>();
          snap.forEach((d) => {
            const fid = d.data()?.followerId;
            if (fid) next.add(fid);
          });
          const removedIds: string[] = [];
          if (hasServerFollowers || !snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
            prevSet.forEach((id) => {
              if (!next.has(id)) removedIds.push(id);
            });
          }

          followerSetRef.current = next;
          setFollowerSet(next);
          saveLocalFollows(currentUserId, {
            following: Array.from(followingSetRef.current),
            followers: Array.from(next),
          });
          if (next.size === 0) {
            saveCachedFollowersList(currentUserId, []);
          }
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [currentUserId]: {
                followers: next.size,
                following: followingSetRef.current.size,
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
          if (!snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
            void syncDirectionToServer(
              'followers',
              Array.from(next),
              removedIds,
              !snap.metadata.fromCache
            );
          }
          setLoading(false);
        },
        (err) => {
          console.warn('Transient follows (followers) listener error:', err?.message || err);
          setLoading(false);
        }
      );

      const unsubBlockedByMe = onSnapshot(
        query(collection(db, 'blocks'), where('blockerId', '==', currentUserId)),
        (snap) => {
          if (!snap.metadata.fromCache) {
            hasServerBlockedByMe = true;
          }
          if (
            !hasServerBlockedByMe &&
            snap.metadata.fromCache &&
            snap.empty &&
            !snap.metadata.hasPendingWrites &&
            blockedByMeSetRef.current.size > 0
          ) {
            return;
          }
          const next = new Set<string>();
          snap.forEach((d) => {
            const bid = d.data()?.blockedId;
            if (bid) next.add(bid);
          });
          blockedByMeSetRef.current = next;
          setBlockedByMeSet(next);
        },
        (err) => {
          console.warn('Transient blocks (byMe) listener error:', err?.message || err);
        }
      );

      const unsubBlockedByThem = onSnapshot(
        query(collection(db, 'blocks'), where('blockedId', '==', currentUserId)),
        (snap) => {
          if (!snap.metadata.fromCache) {
            hasServerBlockedByThem = true;
          }
          if (
            !hasServerBlockedByThem &&
            snap.metadata.fromCache &&
            snap.empty &&
            !snap.metadata.hasPendingWrites &&
            blockedByThemSetRef.current.size > 0
          ) {
            return;
          }
          const next = new Set<string>();
          snap.forEach((d) => {
            const bid = d.data()?.blockerId;
            if (bid) next.add(bid);
          });
          blockedByThemSetRef.current = next;
          setBlockedByThemSet(next);
        },
        (err) => {
          console.warn('Transient blocks (byThem) listener error:', err?.message || err);
        }
      );

      const unsubOutgoingReq = onSnapshot(
        query(collection(db, 'follow_requests'), where('requesterId', '==', currentUserId)),
        (snap) => {
          const next = new Set<string>();
          const strayToDelete: string[] = [];
          const candidatePublicCheck: string[] = [];

          snap.forEach((d) => {
            const data = d.data() || {};
            if ((data.status ?? 'pending') !== 'pending') return;
            const tid = data.targetId;
            if (!tid || tid === currentUserId) return;
            if (followingSetRef.current.has(tid)) {
              strayToDelete.push(tid);
              return;
            }
            next.add(tid);
            if (!verifiedPublicReqCheckRef.current.has(tid)) {
              candidatePublicCheck.push(tid);
            }
          });

          requestedToSetRef.current = next;
          setRequestedToSet(next);

          strayToDelete.forEach((tid) => {
            void cancelFollowRequestFs(currentUserId, tid).catch(() => {});
          });

          candidatePublicCheck.forEach((tid) => {
            verifiedPublicReqCheckRef.current.add(tid);
            void fetchTargetAccountPrivacyFs(tid)
              .then((privacy) => {
                if (privacy.exists && !privacy.isPrivate) {
                  setRequestedToSet((prev) => {
                    if (!prev.has(tid)) return prev;
                    const updated = new Set(prev);
                    updated.delete(tid);
                    requestedToSetRef.current = updated;
                    return updated;
                  });
                  void cancelFollowRequestFs(currentUserId, tid).catch(() => {});
                  void cancelFollowRequestApi(tid).catch(() => {});
                }
              })
              .catch(() => {
                verifiedPublicReqCheckRef.current.delete(tid);
              });
          });
        },
        (err) => {
          console.warn('Transient follow_requests (outgoing) listener error:', err?.message || err);
        }
      );

      const unsubIncomingReq = onSnapshot(
        query(collection(db, 'follow_requests'), where('targetId', '==', currentUserId)),
        async (snap) => {
          const rawItems: Array<{ requesterId: string; createdAt: string; data: Record<string, any> }> = [];
          snap.forEach((d) => {
            const data = d.data() || {};
            if ((data.status ?? 'pending') !== 'pending') return;
            if (!data.requesterId) return;
            const createdIso = data.createdAt?.toDate
              ? data.createdAt.toDate().toISOString()
              : typeof data.createdAt === 'string'
                ? data.createdAt
                : new Date().toISOString();
            rawItems.push({ requesterId: data.requesterId, createdAt: createdIso, data });
          });

          const missingIds = rawItems
            .filter((it) => !it.data.requesterUsername && !it.data.requesterDisplayName)
            .map((it) => it.requesterId);
          const profMap = missingIds.length > 0 ? await fetchMultiplePublicProfilesFs(missingIds).catch(() => ({})) : {};

          const mapped: FollowRequestItem[] = rawItems.map((it) => {
            const p = (profMap as Record<string, Profile>)[it.requesterId];
            return {
              requesterId: it.requesterId,
              createdAt: it.createdAt,
              user: {
                id: it.requesterId,
                username: p?.username || it.data.requesterUsername || `user_${it.requesterId.slice(0, 6)}`,
                display_name: p?.display_name || it.data.requesterDisplayName || it.data.requesterUsername || 'User',
                avatar_url: p?.avatar_url ?? it.data.requesterAvatarUrl ?? null,
                is_verified: Boolean(p?.is_verified),
                is_private: Boolean(p?.is_private),
                is_online: Boolean(p?.is_online),
              },
            };
          });
          setFollowRequests(mapped);
        },
        (err) => {
          console.warn('Transient follow_requests (incoming) listener error:', err?.message || err);
        }
      );

      return () => {
        clearInterval(countsInterval);
        unsubFollowing();
        unsubFollowers();
        unsubBlockedByMe();
        unsubBlockedByThem();
        unsubOutgoingReq();
        unsubIncomingReq();
        if (socialBusRef.current) {
          socialBusRef.current.close();
          socialBusRef.current = null;
        }
      };
    }

    fetchRelations();

    const pollInterval = setInterval(() => {
      fetchRelations();
    }, 1500);

    return () => {
      clearInterval(pollInterval);
      if (socialBusRef.current) {
        socialBusRef.current.close();
        socialBusRef.current = null;
      }
    };
  }, [currentUserId, firebaseUid, fetchRelations, fetchPublicCounts, refreshUserRelations, syncDirectionToServer]);

  // Authorization & status checks
  const isBlocked = useCallback(
    (targetUserId: string) => {
      if (!targetUserId) return false;
      return blockedByMeSet.has(targetUserId) || blockedByThemSet.has(targetUserId);
    },
    [blockedByMeSet, blockedByThemSet]
  );

  const isBlockedByMe = useCallback(
    (targetUserId: string) => {
      if (!targetUserId) return false;
      return blockedByMeSet.has(targetUserId);
    },
    [blockedByMeSet]
  );

  const isFollowing = useCallback(
    (targetUserId: string) => {
      if (!targetUserId) return false;
      if (isBlocked(targetUserId)) return false;
      return followingSet.has(targetUserId);
    },
    [followingSet, isBlocked]
  );

  const isFollowedBy = useCallback(
    (targetUserId: string) => {
      if (!targetUserId) return false;
      if (isBlocked(targetUserId)) return false;
      return followerSet.has(targetUserId);
    },
    [followerSet, isBlocked]
  );

  const isMutualFollow = useCallback(
    (targetUserId: string, userBId?: string): boolean => {
      const uA = userBId ? targetUserId : currentUserId;
      const uB = userBId ? userBId : targetUserId;
      if (!uA || !uB || uA === uB) return false;
      if (isBlocked(uB)) return false;

      if (uA === currentUserId) {
        let followsB = followingSet.has(uB);
        let bFollowsMe = followerSet.has(uB);
        if (!followsB || !bFollowsMe) {
          const cached = loadCachedProfiles();
          const p = cached[uB];
          if (p?.username) {
            if (!followsB && followingSet.has(p.username)) followsB = true;
            if (!bFollowsMe && followerSet.has(p.username)) bFollowsMe = true;
          }
        }
        return followsB && bFollowsMe;
      }
      return false;
    },
    [currentUserId, followingSet, followerSet, isBlocked]
  );

  const getFollowStatus = useCallback(
    (targetUserId: string): FollowStatus => {
      if (!targetUserId || !currentUserId || targetUserId === currentUserId) {
        return 'self';
      }
      if (isBlocked(targetUserId)) {
        return 'not_following';
      }

      let followsTarget = followingSet.has(targetUserId);
      let targetFollowsMe = followerSet.has(targetUserId);

      if (!followsTarget || !targetFollowsMe) {
        const cached = loadCachedProfiles();
        const p = cached[targetUserId];
        if (p?.username) {
          if (!followsTarget && followingSet.has(p.username)) followsTarget = true;
          if (!targetFollowsMe && followerSet.has(p.username)) targetFollowsMe = true;
        }
      }

      if (followsTarget && targetFollowsMe) {
        return 'mutual';
      }
      if (followsTarget) {
        return 'following';
      }
      if (requestedToSet.has(targetUserId)) {
        return 'requested';
      }
      if (targetFollowsMe) {
        return 'followed_by';
      }
      return 'not_following';
    },
    [currentUserId, followingSet, followerSet, requestedToSet, isBlocked]
  );

  // Authoritative follow status
  const fetchRpcFollowStatus = useCallback(
    async (targetUserId: string): Promise<FollowStatus> => {
      if (!currentUserId || !targetUserId || currentUserId === targetUserId) return 'self';

      if (isFirebaseSessionActive(currentUserId)) {
        try {
          const status = await fetchRelationStatusFs(currentUserId, targetUserId);
          if (status.isMutual) return 'mutual';
          if (status.isFollowing) return 'following';
          if (status.isRequested) return 'requested';
          if (status.isFollowedBy) return 'followed_by';
          return 'not_following';
        } catch {
          return getFollowStatus(targetUserId);
        }
      }

      try {
        const res = await fetch('/api/relations/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: currentUserId, targetUserId }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.isMutual) return 'mutual';
          if (data.isFollowing) return 'following';
          if (data.isRequested) return 'requested';
          if (data.isFollowedBy) return 'followed_by';
          return 'not_following';
        }
      } catch {
        // Fallback to local synchronous computation
      }
      return getFollowStatus(targetUserId);
    },
    [currentUserId, getFollowStatus]
  );

  const checkRpcMutualFollow = useCallback(
    async (userA: string, userB: string): Promise<boolean> => {
      if (!userA || !userB || userA === userB) return false;

      if (isFirebaseSessionActive(currentUserId)) {
        try {
          const status = await fetchRelationStatusFs(userA, userB);
          return status.isMutual;
        } catch {
          return isMutualFollow(userA, userB);
        }
      }

      try {
        const res = await fetch('/api/relations/check-mutual', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userA, userB }),
        });
        if (res.ok) {
          const data = await res.json();
          if (typeof data.isMutual === 'boolean') {
            return data.isMutual;
          }
        }
      } catch {
        // Fallback
      }
      return isMutualFollow(userA, userB);
    },
    [currentUserId, isMutualFollow]
  );

  const getRelationStatus = useCallback(
    (targetUserId: string): UserRelationStatus => {
      const isBlockedMe = blockedByMeSet.has(targetUserId);
      const isBlockedThem = blockedByThemSet.has(targetUserId);
      const blocked = isBlockedMe || isBlockedThem;

      const isSelf = targetUserId === currentUserId;
      let following = !blocked && (isSelf ? false : followingSet.has(targetUserId));
      let followed = !blocked && (isSelf ? false : followerSet.has(targetUserId));

      if (!following || !followed) {
        const cached = loadCachedProfiles();
        const p = cached[targetUserId];
        if (p?.username) {
          if (!following && followingSet.has(p.username)) following = true;
          if (!followed && followerSet.has(p.username)) followed = true;
        }
      }

      const mutual = following && followed;

      const baseCounts = countsMap[targetUserId];
      const targetFollowers = blocked
        ? 0
        : isSelf
        ? followerSet.size
        : typeof baseCounts?.followers === 'number'
        ? baseCounts.followers
        : following
        ? 1
        : 0;

      const targetFollowing = blocked
        ? 0
        : isSelf
        ? followingSet.size
        : typeof baseCounts?.following === 'number'
        ? baseCounts.following
        : followed
        ? 1
        : 0;

      return {
        isFollowing: following,
        isFollowedBy: followed,
        isMutual: mutual,
        isRequested: !blocked && !isSelf && !following && requestedToSet.has(targetUserId),
        isBlockedByMe: isBlockedMe,
        isBlockedByThem: isBlockedThem,
        isBlocked: blocked,
        followersCount: targetFollowers,
        followingCount: targetFollowing,
      };
    },
    [blockedByMeSet, blockedByThemSet, currentUserId, followingSet, followerSet, requestedToSet, countsMap]
  );

  // 1. Follow User (or Follow Back) — resolves live target privacy before committing state
  const followUser = useCallback(
    async (targetUser: Profile | string | any): Promise<boolean> => {
      const targetId =
        typeof targetUser === 'string'
          ? targetUser
          : targetUser?.id ||
            targetUser?.user_id ||
            targetUser?.follower_id ||
            targetUser?.following_id ||
            targetUser?.actor_id;

      if (!currentUserId || !targetId || currentUserId === targetId) {
        return false;
      }
      if (isBlocked(targetId)) {
        return false;
      }

      if (inFlightRef.current.has(targetId)) {
        return false;
      }
      inFlightRef.current.add(targetId);

      const previousFollowing = new Set<string>(followingSetRef.current);
      const previousRequested = new Set<string>(requestedToSetRef.current);
      const previousCounts = { ...countsMapRef.current };
      const targetMeta = typeof targetUser === 'object' && targetUser !== null ? targetUser : undefined;

      if (targetMeta) {
        saveCachedProfile(targetMeta);
      }

      const applyFollowingState = (isMutualOrFollowedBy?: boolean) => {
        if (requestedToSetRef.current.has(targetId)) {
          setRequestedToSet((prev) => {
            const next = new Set<string>(prev);
            next.delete(targetId);
            requestedToSetRef.current = next;
            return next;
          });
        }
        if (!followingSetRef.current.has(targetId)) {
          setFollowingSet((prev) => {
            const next = new Set<string>(prev);
            next.add(targetId);
            followingSetRef.current = next;
            saveLocalFollows(currentUserId, {
              following: Array.from(next),
              followers: Array.from(followerSetRef.current),
            });
            return next;
          });
          setCountsMap((prev) => {
            const curTarget = prev[targetId] || { followers: 0, following: 0 };
            const curMe = prev[currentUserId] || {
              followers: followerSetRef.current.size,
              following: followingSetRef.current.size,
            };
            const updated = {
              ...prev,
              [targetId]: { ...curTarget, followers: Math.max(1, curTarget.followers + 1) },
              [currentUserId]: { ...curMe, following: Math.max(curMe.following + 1, followingSetRef.current.size) },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
        }
        if (isMutualOrFollowedBy) {
          setFollowerSet((prev) => {
            if (prev.has(targetId)) return prev;
            const next = new Set<string>(prev);
            next.add(targetId);
            followerSetRef.current = next;
            saveLocalFollows(currentUserId, {
              following: Array.from(followingSetRef.current),
              followers: Array.from(next),
            });
            return next;
          });
        }
      };

      const applyRequestedState = () => {
        if (followingSetRef.current.has(targetId)) {
          const restoredFollowing = new Set<string>(previousFollowing);
          restoredFollowing.delete(targetId);
          followingSetRef.current = restoredFollowing;
          setFollowingSet(restoredFollowing);
          saveLocalFollows(currentUserId, {
            following: Array.from(restoredFollowing),
            followers: Array.from(followerSetRef.current),
          });
        }
        setRequestedToSet((prev) => {
          if (prev.has(targetId)) return prev;
          const next = new Set<string>(prev);
          next.add(targetId);
          requestedToSetRef.current = next;
          return next;
        });
      };

      try {
        let fallbackToApi = false;
        if (isFirebaseSessionActive(currentUserId)) {
          try {
            const data = await followUserFs(currentUserId, targetId, currentProfile, targetMeta);

            if (data?.requested) {
              applyRequestedState();
            } else {
              applyFollowingState(Boolean(data?.isFollowedBy || data?.isMutual));
              if ((data?.isFollowedBy || data?.isMutual) && typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('liveconnect_conversation_created', {
                    detail: {
                      conversationId: data.conversationId,
                      conversation: data.conversation,
                      targetUserId: targetId,
                      targetProfile: targetMeta,
                    },
                  })
                );
              }
            }

            // Mirror authoritative follow/request result into SQLite and apply exact target counts
            try {
              const hdrs = await getAuthHeaders();
              const mirrorRes = await fetch('/api/relations/follow', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...hdrs },
                body: JSON.stringify({
                  userId: currentUserId,
                  targetUserId: targetId,
                  userMeta: currentProfile,
                  targetMeta: targetMeta
                    ? { ...targetMeta, is_private: Boolean(data?.requested) }
                    : { id: targetId, is_private: Boolean(data?.requested) },
                  authoritativeIsPrivate: Boolean(data?.requested),
                }),
              });
              const mirrorData = await mirrorRes.json().catch(() => null);
              if (mirrorRes.ok && mirrorData && !mirrorData.requested && typeof mirrorData.targetFollowersCount === 'number') {
                setCountsMap((prev) => {
                  const updated = {
                    ...prev,
                    [targetId]: {
                      followers: Number(mirrorData.targetFollowersCount),
                      following: Number(mirrorData.targetFollowingCount ?? prev[targetId]?.following ?? 0),
                    },
                    [currentUserId]: {
                      followers: followerSetRef.current.size,
                      following: followingSetRef.current.size,
                    },
                  };
                  countsMapRef.current = updated;
                  saveCachedCountsMap(currentUserId, updated);
                  return updated;
                });
              }
            } catch {
              // SQLite mirror is best-effort
            }

            socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId });
            void refreshUserRelations(targetId);

            return true;
          } catch (fsErr: any) {
            if (fsErr?.code === 'target-profile-missing') {
              fallbackToApi = true;
            } else {
              throw fsErr;
            }
          }
        }

        if (!isFirebaseSessionActive(currentUserId) || fallbackToApi) {
          const authHeaders = await getAuthHeaders();
          const res = await fetch('/api/relations/follow', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              userId: currentUserId,
              targetUserId: targetId,
              userMeta: currentProfile,
              targetMeta,
            }),
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data?.error || 'Failed to follow user');
          }

          if (data?.requested) {
            applyRequestedState();
            socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId });
            fetchRelations();
            return true;
          }

          applyFollowingState(Boolean(data?.isFollowedBy || data?.isMutual));
          if (typeof data?.targetFollowersCount === 'number') {
            setCountsMap((prev) => {
              const updated = {
                ...prev,
                [targetId]: {
                  followers: Number(data.targetFollowersCount),
                  following: Number(data.targetFollowingCount ?? prev[targetId]?.following ?? 0),
                },
                [currentUserId]: {
                  followers: Number(data.userFollowersCount ?? followerSetRef.current.size),
                  following: Number(data.userFollowingCount ?? followingSetRef.current.size),
                },
              };
              countsMapRef.current = updated;
              saveCachedCountsMap(currentUserId, updated);
              return updated;
            });
          }

          if ((data?.isFollowedBy || data?.isMutual) && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('liveconnect_conversation_created', {
                detail: {
                  conversationId: data.conversationId,
                  conversation: data.conversation,
                  targetUserId: targetId,
                  targetProfile: targetMeta,
                },
              })
            );
          }

          socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId });
          fetchRelations();
          return true;
        }
        return false;
      } catch (err) {
        console.warn('Follow action failed:', err);
        followingSetRef.current = previousFollowing;
        setFollowingSet(previousFollowing);
        requestedToSetRef.current = previousRequested;
        setRequestedToSet(previousRequested);
        countsMapRef.current = previousCounts;
        setCountsMap(previousCounts);
        saveLocalFollows(currentUserId, {
          following: Array.from(previousFollowing),
          followers: Array.from(followerSetRef.current),
        });
        saveCachedCountsMap(currentUserId, previousCounts);
        return false;
      } finally {
        inFlightRef.current.delete(targetId);
      }
    },
    [currentUserId, currentProfile, isBlocked, fetchRelations, refreshUserRelations]
  );

  // 1b. Cancel pending outgoing follow request
  const cancelFollowRequest = useCallback(
    async (targetUser: Profile | string | any): Promise<boolean> => {
      const targetId =
        typeof targetUser === 'string'
          ? targetUser
          : targetUser?.id || targetUser?.user_id || targetUser?.following_id;

      if (!currentUserId || !targetId) return false;
      if (inFlightRef.current.has(targetId)) return false;
      inFlightRef.current.add(targetId);

      const prevRequested = new Set<string>(requestedToSetRef.current);
      setRequestedToSet((prev) => {
        const next = new Set<string>(prev);
        next.delete(targetId);
        requestedToSetRef.current = next;
        return next;
      });

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await cancelFollowRequestFs(currentUserId, targetId);
          await cancelFollowRequestApi(targetId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId });
          void refreshUserRelations(targetId);
          return true;
        }
        const ok = await cancelFollowRequestApi(targetId);
        if (!ok) {
          requestedToSetRef.current = prevRequested;
          setRequestedToSet(prevRequested);
          return false;
        }
        socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId });
        fetchRelations();
        return true;
      } catch (err) {
        console.warn('Cancel follow request failed:', err);
        requestedToSetRef.current = prevRequested;
        setRequestedToSet(prevRequested);
        return false;
      } finally {
        inFlightRef.current.delete(targetId);
      }
    },
    [currentUserId, fetchRelations, refreshUserRelations]
  );

  // 1c. Accept or reject an incoming follow request
  const respondFollowRequest = useCallback(
    async (requesterId: string, action: 'accept' | 'reject'): Promise<boolean> => {
      if (!currentUserId || !requesterId) return false;
      const existingReq = followRequests.find((r) => r.requesterId === requesterId);

      setFollowRequests((prev) => prev.filter((r) => r.requesterId !== requesterId));
      if (action === 'accept') {
        setFollowerSet((prev) => {
          const next = new Set<string>(prev);
          next.add(requesterId);
          followerSetRef.current = next;
          saveLocalFollows(currentUserId, {
            following: Array.from(followingSetRef.current),
            followers: Array.from(next),
          });
          return next;
        });
        setCountsMap((prev) => {
          const curTarget = prev[requesterId] || { followers: 0, following: 0 };
          const updated = {
            ...prev,
            [currentUserId]: {
              followers: followerSetRef.current.size,
              following: followingSetRef.current.size,
            },
            [requesterId]: {
              ...curTarget,
              following: curTarget.following + 1,
            },
          };
          countsMapRef.current = updated;
          saveCachedCountsMap(currentUserId, updated);
          return updated;
        });
      }

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          const reqProfile: Profile | null = existingReq
            ? {
                id: existingReq.user.id,
                username: existingReq.user.username,
                display_name: existingReq.user.display_name,
                avatar_url: existingReq.user.avatar_url,
                bio: null,
                is_verified: existingReq.user.is_verified,
                is_private: existingReq.user.is_private,
                is_online: existingReq.user.is_online,
                last_seen: existingReq.createdAt,
                created_at: existingReq.createdAt,
                updated_at: existingReq.createdAt,
              }
            : null;
          const resFs = await respondFollowRequestFs(
            currentUserId,
            requesterId,
            action,
            currentProfile,
            reqProfile
          );
          await respondFollowRequestApi(requesterId, action).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId: requesterId });
          void fetchPublicCounts();
          void refreshUserRelations(requesterId);
          if (action === 'accept' && resFs.isMutual && resFs.conversationId && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('liveconnect_conversation_created', {
                detail: {
                  conversationId: resFs.conversationId,
                  conversation: resFs.conversation,
                  targetUserId: requesterId,
                  targetProfile: reqProfile,
                },
              })
            );
          }
          return true;
        }

        const res = await respondFollowRequestApi(requesterId, action);
        if (!res.success) {
          fetchRelations();
          return false;
        }
        if (action === 'accept' && res.isMutual && res.conversationId && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('liveconnect_conversation_created', {
              detail: {
                conversationId: res.conversationId,
                targetUserId: requesterId,
              },
            })
          );
        }
        socialBusRef.current?.postMessage({ type: 'FOLLOW_UPDATED', userId: currentUserId, targetId: requesterId });
        fetchRelations();
        return true;
      } catch (err) {
        console.warn('Respond follow request failed:', err);
        fetchRelations();
        return false;
      }
    },
    [currentUserId, currentProfile, followRequests, fetchRelations, fetchPublicCounts, refreshUserRelations]
  );

  // 2. Unfollow User
  const unfollowUser = useCallback(
    async (targetUser: Profile | string | any): Promise<boolean> => {
      const targetUserId =
        typeof targetUser === 'string'
          ? targetUser
          : targetUser?.id ||
            targetUser?.user_id ||
            targetUser?.follower_id ||
            targetUser?.following_id ||
            targetUser?.actor_id;

      if (!currentUserId || !targetUserId) return false;

      if (inFlightRef.current.has(targetUserId)) {
        return false;
      }
      inFlightRef.current.add(targetUserId);

      const previousFollowing = new Set<string>(followingSetRef.current);
      const previousRequested = new Set<string>(requestedToSetRef.current);
      const previousCounts = { ...countsMapRef.current };

      const cachedProfiles = loadCachedProfiles();
      const targetUsername =
        (typeof targetUser === 'object' && targetUser?.username) ||
        cachedProfiles[targetUserId]?.username;

      setFollowingSet((prev) => {
        const next = new Set<string>(prev);
        next.delete(targetUserId);
        if (targetUsername) {
          next.delete(targetUsername);
        }
        followingSetRef.current = next;
        saveLocalFollows(currentUserId, {
          following: Array.from(next),
          followers: Array.from(followerSetRef.current),
        });
        if (next.size === 0) {
          saveCachedFollowingList(currentUserId, []);
        }
        return next;
      });
      setRequestedToSet((prev) => {
        if (!prev.has(targetUserId)) return prev;
        const next = new Set<string>(prev);
        next.delete(targetUserId);
        requestedToSetRef.current = next;
        return next;
      });

      setCountsMap((prev) => {
        const curTarget = prev[targetUserId] || { followers: 0, following: 0 };
        const updated = {
          ...prev,
          [targetUserId]: { ...curTarget, followers: Math.max(0, curTarget.followers - 1) },
          [currentUserId]: {
            followers: followerSetRef.current.size,
            following: followingSetRef.current.size,
          },
        };
        countsMapRef.current = updated;
        saveCachedCountsMap(currentUserId, updated);
        return updated;
      });

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await unfollowUserFs(currentUserId, targetUserId);
          try {
            const hdrs = await getAuthHeaders();
            const mirrorRes = await fetch('/api/relations/unfollow', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...hdrs },
              body: JSON.stringify({ userId: currentUserId, targetUserId }),
            });
            const mirrorData = await mirrorRes.json().catch(() => null);
            if (mirrorRes.ok && mirrorData && typeof mirrorData.targetFollowersCount === 'number') {
              setCountsMap((prev) => {
                const updated = {
                  ...prev,
                  [targetUserId]: {
                    followers: Number(mirrorData.targetFollowersCount),
                    following: Number(mirrorData.targetFollowingCount ?? prev[targetUserId]?.following ?? 0),
                  },
                  [currentUserId]: {
                    followers: followerSetRef.current.size,
                    following: followingSetRef.current.size,
                  },
                };
                countsMapRef.current = updated;
                saveCachedCountsMap(currentUserId, updated);
                return updated;
              });
            }
          } catch {
            // SQLite mirror is best-effort
          }
          socialBusRef.current?.postMessage({ type: 'UNFOLLOW_UPDATED', userId: currentUserId, targetUserId });
          void refreshUserRelations(targetUserId);
          return true;
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/relations/unfollow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUserId,
            targetUserId,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error('Failed to unfollow user');
        }
        if (data && typeof data.targetFollowersCount === 'number') {
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [targetUserId]: {
                followers: Number(data.targetFollowersCount),
                following: Number(data.targetFollowingCount ?? prev[targetUserId]?.following ?? 0),
              },
              [currentUserId]: {
                followers: Number(data.userFollowersCount ?? followerSetRef.current.size),
                following: Number(data.userFollowingCount ?? followingSetRef.current.size),
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
        }

        socialBusRef.current?.postMessage({ type: 'UNFOLLOW_UPDATED', userId: currentUserId, targetUserId });
        fetchRelations();
        return true;
      } catch (err) {
        console.warn('Unfollow action failed:', err);
        followingSetRef.current = previousFollowing;
        setFollowingSet(previousFollowing);
        requestedToSetRef.current = previousRequested;
        setRequestedToSet(previousRequested);
        countsMapRef.current = previousCounts;
        setCountsMap(previousCounts);
        saveLocalFollows(currentUserId, {
          following: Array.from(previousFollowing),
          followers: Array.from(followerSetRef.current),
        });
        saveCachedCountsMap(currentUserId, previousCounts);
        return false;
      } finally {
        inFlightRef.current.delete(targetUserId);
      }
    },
    [currentUserId, fetchRelations, refreshUserRelations]
  );

  // 3. Fetch Followers list (excluding blocked users)
  const fetchFollowersList = useCallback(
    async (userId: string): Promise<Profile[]> => {
      if (!userId || (userId !== currentUserId && isBlocked(userId))) return [];

      if (isFirebaseSessionActive(currentUserId) && userId === currentUserId) {
        const visibleIds = Array.from<string>(followerSetRef.current).filter((id) => !isBlocked(id));
        if (visibleIds.length === 0) {
          saveCachedFollowersList(userId, []);
          return [];
        }
        const profilesMap = await fetchMultiplePublicProfilesFs(visibleIds).catch(() => ({} as Record<string, Profile>));
        const cachedProfiles = loadCachedProfiles();
        const prevListMap = new Map(loadCachedFollowersList(userId).map((p) => [p.id, p]));
        const nowIso = new Date().toISOString();
        const list: Profile[] = [];
        for (const id of visibleIds) {
          if (isBlocked(id)) continue;
          const p =
            profilesMap[id] ||
            cachedProfiles[id] ||
            prevListMap.get(id) || {
              id,
              username: `user_${id.slice(0, 6).toLowerCase()}`,
              display_name: 'LiveConnect User',
              avatar_url: null,
              bio: null,
              is_online: false,
              last_seen: nowIso,
              created_at: nowIso,
              updated_at: nowIso,
            };
          list.push(p);
        }
        saveCachedFollowersList(userId, list);
        saveMultipleCachedProfiles(list);
        return list;
      }

      try {
        const authHeaders = await getAuthHeaders();
        const sRes = await fetch('/api/relations/user-overview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId }),
        });
        if (!sRes.ok) {
          if (isFirebaseSessionActive(currentUserId)) {
            return loadCachedFollowersList(userId).filter((u) => !isBlocked(u.id));
          }
          throw new Error(`Failed to fetch followers (${sRes.status})`);
        }
        const sData = await sRes.json();
        if (sData.isPrivateRestricted) {
          return [];
        }
        if (Array.isArray(sData.followerProfiles)) {
          const filtered = (sData.followerProfiles as Profile[]).filter((u) => !isBlocked(u.id));
          saveCachedFollowersList(userId, filtered);
          saveMultipleCachedProfiles(filtered);
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [userId]: {
                followers:
                  typeof sData.followersCount === 'number' ? sData.followersCount : filtered.length,
                following:
                  typeof sData.followingCount === 'number'
                    ? sData.followingCount
                    : prev[userId]?.following ?? 0,
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
          return filtered;
        }
      } catch (err) {
        if (isFirebaseSessionActive(currentUserId)) {
          return loadCachedFollowersList(userId).filter((u) => !isBlocked(u.id));
        }
        throw err;
      }
      return [];
    },
    [currentUserId, isBlocked]
  );

  // 4. Fetch Following list (excluding blocked users)
  const fetchFollowingList = useCallback(
    async (userId: string): Promise<Profile[]> => {
      if (!userId || (userId !== currentUserId && isBlocked(userId))) return [];

      if (isFirebaseSessionActive(currentUserId) && userId === currentUserId) {
        const visibleIds = Array.from<string>(followingSetRef.current).filter((id) => !isBlocked(id));
        if (visibleIds.length === 0) {
          saveCachedFollowingList(userId, []);
          return [];
        }
        const profilesMap = await fetchMultiplePublicProfilesFs(visibleIds).catch(() => ({} as Record<string, Profile>));
        const cachedProfiles = loadCachedProfiles();
        const prevListMap = new Map(loadCachedFollowingList(userId).map((p) => [p.id, p]));
        const nowIso = new Date().toISOString();
        const list: Profile[] = [];
        for (const id of visibleIds) {
          if (isBlocked(id)) continue;
          const p =
            profilesMap[id] ||
            cachedProfiles[id] ||
            prevListMap.get(id) || {
              id,
              username: `user_${id.slice(0, 6).toLowerCase()}`,
              display_name: 'LiveConnect User',
              avatar_url: null,
              bio: null,
              is_online: false,
              last_seen: nowIso,
              created_at: nowIso,
              updated_at: nowIso,
            };
          list.push(p);
        }
        saveCachedFollowingList(userId, list);
        saveMultipleCachedProfiles(list);
        return list;
      }

      try {
        const authHeaders = await getAuthHeaders();
        const sRes = await fetch('/api/relations/user-overview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId }),
        });
        if (!sRes.ok) {
          if (isFirebaseSessionActive(currentUserId)) {
            return loadCachedFollowingList(userId).filter((u) => !isBlocked(u.id));
          }
          throw new Error(`Failed to fetch following (${sRes.status})`);
        }
        const sData = await sRes.json();
        if (sData.isPrivateRestricted) {
          return [];
        }
        if (Array.isArray(sData.followingProfiles)) {
          const filtered = (sData.followingProfiles as Profile[]).filter((u) => !isBlocked(u.id));
          saveCachedFollowingList(userId, filtered);
          saveMultipleCachedProfiles(filtered);
          setCountsMap((prev) => {
            const updated = {
              ...prev,
              [userId]: {
                followers:
                  typeof sData.followersCount === 'number'
                    ? sData.followersCount
                    : prev[userId]?.followers ?? 0,
                following:
                  typeof sData.followingCount === 'number' ? sData.followingCount : filtered.length,
              },
            };
            countsMapRef.current = updated;
            saveCachedCountsMap(currentUserId, updated);
            return updated;
          });
          return filtered;
        }
      } catch (err) {
        if (isFirebaseSessionActive(currentUserId)) {
          return loadCachedFollowingList(userId).filter((u) => !isBlocked(u.id));
        }
        throw err;
      }
      return [];
    },
    [currentUserId, isBlocked]
  );

  // 5. Block User (removes follows in both directions; sends zero notifications to target)
  const blockUser = useCallback(
    async (targetUser: Profile): Promise<boolean> => {
      if (!currentUserId || !targetUser?.id || currentUserId === targetUser.id) {
        return false;
      }

      const targetId = targetUser.id;
      const prevBlockedByMe = new Set(blockedByMeSet);
      const prevFollowing = new Set(followingSet);
      const prevFollowers = new Set(followerSet);

      setBlockedByMeSet((prev) => new Set([...prev, targetId]));
      setFollowingSet((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
      setFollowerSet((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
      setRequestedToSet((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        requestedToSetRef.current = next;
        return next;
      });
      setFollowRequests((prev) => prev.filter((r) => r.requesterId !== targetId));

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await blockUserFs(currentUserId, targetId);
          void getAuthHeaders().then((hdrs) =>
            fetch('/api/blocks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...hdrs },
              body: JSON.stringify({ userId: currentUserId, targetUserId: targetId }),
            }).catch(() => {})
          );
          return true;
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/blocks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUserId,
            targetUserId: targetId,
          }),
        });

        if (!res.ok) {
          setBlockedByMeSet(prevBlockedByMe);
          setFollowingSet(prevFollowing);
          setFollowerSet(prevFollowers);
          return false;
        }

        socialBusRef.current?.postMessage({ type: 'BLOCK_UPDATED', userId: currentUserId, targetId });
        fetchRelations();
        return true;
      } catch {
        setBlockedByMeSet(prevBlockedByMe);
        setFollowingSet(prevFollowing);
        setFollowerSet(prevFollowers);
        return false;
      }
    },
    [currentUserId, blockedByMeSet, followingSet, followerSet, fetchRelations]
  );

  // 6. Unblock User (deletes block entry only; old follow connections are NOT restored)
  const unblockUser = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      if (!currentUserId || !targetUserId) return false;

      const prevBlockedByMe = new Set(blockedByMeSet);
      setBlockedByMeSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await unblockUserFs(currentUserId, targetUserId);
          return true;
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch(`/api/blocks/${encodeURIComponent(targetUserId)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUserId,
            targetUserId,
          }),
        });

        if (!res.ok) {
          setBlockedByMeSet(prevBlockedByMe);
          return false;
        }

        socialBusRef.current?.postMessage({ type: 'UNBLOCK_UPDATED', userId: currentUserId, targetUserId });
        fetchRelations();
        return true;
      } catch {
        setBlockedByMeSet(prevBlockedByMe);
        return false;
      }
    },
    [currentUserId, blockedByMeSet, fetchRelations]
  );

  const getFollowersCount = useCallback(
    (userId: string): number => {
      if (!userId || (userId !== currentUserId && isBlocked(userId))) return 0;
      if (userId === currentUserId) {
        return Array.from(followerSet).filter((id) => !isBlocked(id)).length;
      }
      if (typeof countsMap[userId]?.followers === 'number') {
        return countsMap[userId].followers;
      }
      return isFollowing(userId) ? 1 : 0;
    },
    [currentUserId, followerSet, countsMap, isBlocked, isFollowing]
  );

  const getFollowingCount = useCallback(
    (userId: string): number => {
      if (!userId || (userId !== currentUserId && isBlocked(userId))) return 0;
      if (userId === currentUserId) {
        return Array.from(followingSet).filter((id) => !isBlocked(id)).length;
      }
      if (typeof countsMap[userId]?.following === 'number') {
        return countsMap[userId].following;
      }
      return isFollowedBy(userId) ? 1 : 0;
    },
    [currentUserId, followingSet, countsMap, isBlocked, isFollowedBy]
  );

  return {
    loading,
    followingSet,
    followerSet,
    blockedByMeSet,
    blockedByThemSet,
    requestedToSet,
    followRequests,
    incomingRequestsCount: followRequests.length,
    countsMap,
    followersCount: Array.from(followerSet).filter((id) => !isBlocked(id)).length,
    followingCount: Array.from(followingSet).filter((id) => !isBlocked(id)).length,
    isFollowing,
    isFollowedBy,
    isMutualFollow,
    getFollowStatus,
    fetchRpcFollowStatus,
    checkRpcMutualFollow,
    getFollowersCount,
    getFollowingCount,
    fetchFollowersList,
    fetchFollowingList,
    isBlocked,
    isBlockedByMe,
    getRelationStatus,
    followUser,
    cancelFollowRequest,
    respondFollowRequest,
    unfollowUser,
    blockUser,
    unblockUser,
    refreshRelations: fetchRelations,
    refreshUserRelations,
    fetchPublicCounts,
  };
}
