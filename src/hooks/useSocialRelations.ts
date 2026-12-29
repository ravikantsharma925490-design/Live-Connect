import { useState, useEffect, useCallback, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, query, where, onSnapshot, limit } from 'firebase/firestore';
import { FriendRequestItem, Profile, UserRelationStatus } from '@/src/types';
import { auth, db, isFirebaseSessionActive } from '@/src/lib/firebase/client';
import {
  blockUserFs,
  cancelFriendRequestFs,
  confirmOrRepairFriendshipFs,
  fetchPublicProfileFs,
  fetchRelationStatusFs,
  purgeStaleFriendRequestFs,
  removeFriendFs,
  respondFriendRequestFs,
  sendFriendRequestFs,
  unblockUserFs,
} from '@/src/lib/firebase/services';
import {
  cancelFriendRequestApi,
  fetchFriendRequestsApi,
  removeFriendApi,
  respondFriendRequestApi,
  sendFriendRequestApi,
} from '@/src/lib/friendsApi';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { getDeterministicDirectConvId } from '@/src/lib/utils';

export function useSocialRelations(currentProfile?: Profile | null) {
  const currentUserId = currentProfile?.id;
  const [blockedByMeSet, setBlockedByMeSet] = useState<Set<string>>(new Set());
  const [blockedByThemSet, setBlockedByThemSet] = useState<Set<string>>(new Set());
  const [friendsSet, setFriendsSet] = useState<Set<string>>(new Set());
  const [sentRequestsSet, setSentRequestsSet] = useState<Set<string>>(new Set());
  const [receivedRequestsSet, setReceivedRequestsSet] = useState<Set<string>>(new Set());
  const [incomingRequests, setIncomingRequests] = useState<FriendRequestItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const blockedByMeSetRef = useRef(blockedByMeSet);
  const blockedByThemSetRef = useRef(blockedByThemSet);
  const friendsSetRef = useRef(friendsSet);
  const sentRequestsSetRef = useRef(sentRequestsSet);
  const receivedRequestsSetRef = useRef(receivedRequestsSet);
  const currentProfileRef = useRef(currentProfile);
  blockedByMeSetRef.current = blockedByMeSet;
  blockedByThemSetRef.current = blockedByThemSet;
  friendsSetRef.current = friendsSet;
  sentRequestsSetRef.current = sentRequestsSet;
  receivedRequestsSetRef.current = receivedRequestsSet;
  currentProfileRef.current = currentProfile;

  const socialBusRef = useRef<BroadcastChannel | null>(null);
  const sqliteFriendsRef = useRef<Set<string>>(new Set());
  const sqliteOutgoingRef = useRef<Set<string>>(new Set());
  const sqliteIncomingRef = useRef<FriendRequestItem[]>([]);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(() => auth.currentUser?.uid || null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUid(fbUser?.uid || null);
    });
    return () => unsub();
  }, []);

  const fetchRelations = useCallback(async () => {
    if (!currentUserId) {
      setBlockedByMeSet(new Set());
      setBlockedByThemSet(new Set());
      setFriendsSet(new Set());
      setSentRequestsSet(new Set());
      setReceivedRequestsSet(new Set());
      setIncomingRequests([]);
      setLoading(false);
      return;
    }

    if (isFirebaseSessionActive(currentUserId)) {
      return;
    }

    try {
      setLoading(true);
      const authHeaders = await getAuthHeaders();
      const [overviewRes, reqData] = await Promise.all([
        fetch('/api/relations/user-overview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId: currentUserId }),
        }),
        fetchFriendRequestsApi(currentUserId).catch(() => null),
      ]);
      if (overviewRes.ok) {
        const data = await overviewRes.json().catch(() => null);
        if (data) {
          setBlockedByMeSet(new Set(Array.isArray(data.blockedByMe) ? data.blockedByMe : []));
          setBlockedByThemSet(new Set(Array.isArray(data.blockedByThem) ? data.blockedByThem : []));
        }
      }
      if (reqData) {
        sqliteFriendsRef.current = new Set(reqData.friendIds);
        sqliteOutgoingRef.current = new Set(reqData.outgoingIds);
        sqliteIncomingRef.current = reqData.incoming;
        setFriendsSet(new Set(reqData.friendIds));
        setSentRequestsSet(new Set(reqData.outgoingIds));
        setIncomingRequests(reqData.incoming);
        setReceivedRequestsSet(new Set(reqData.incoming.map((r) => r.requesterId)));
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [currentUserId]);

  useEffect(() => {
    if (!currentUserId) {
      sqliteFriendsRef.current = new Set();
      sqliteOutgoingRef.current = new Set();
      sqliteIncomingRef.current = [];
      setBlockedByMeSet(new Set());
      setBlockedByThemSet(new Set());
      setFriendsSet(new Set());
      setSentRequestsSet(new Set());
      setReceivedRequestsSet(new Set());
      setIncomingRequests([]);
      setLoading(false);
      return;
    }
    sqliteFriendsRef.current = new Set();
    sqliteOutgoingRef.current = new Set();
    sqliteIncomingRef.current = [];

    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel('liveconnect_social_bus');
      socialBusRef.current = bus;
      bus.onmessage = (event) => {
        const payload = event.data;
        if (!payload || payload.userId !== currentUserId) return;
        if (payload.type === 'BLOCK_UPDATED' && payload.targetUserId) {
          setBlockedByMeSet((prev) => new Set([...prev, payload.targetUserId]));
          setFriendsSet((prev) => {
            const next = new Set(prev);
            next.delete(payload.targetUserId);
            return next;
          });
          setSentRequestsSet((prev) => {
            const next = new Set(prev);
            next.delete(payload.targetUserId);
            return next;
          });
          setReceivedRequestsSet((prev) => {
            const next = new Set(prev);
            next.delete(payload.targetUserId);
            return next;
          });
          setIncomingRequests((prev) => prev.filter((r) => r.requesterId !== payload.targetUserId));
        } else if (payload.type === 'UNBLOCK_UPDATED' && payload.targetUserId) {
          setBlockedByMeSet((prev) => {
            const next = new Set(prev);
            next.delete(payload.targetUserId);
            return next;
          });
        } else if (payload.type === 'FRIENDS_CHANGED') {
          void fetchRelations();
        }
      };
      return () => {
        bus.close();
        socialBusRef.current = null;
      };
    }
  }, [currentUserId, fetchRelations]);

  useEffect(() => {
    if (!currentUserId) return;

    if (firebaseUid && firebaseUid === currentUserId) {
      const qByMe = query(collection(db, 'blocks'), where('blockerId', '==', currentUserId), limit(200));
      const qByThem = query(collection(db, 'blocks'), where('blockedId', '==', currentUserId), limit(200));
      const qFriends = query(collection(db, 'friends'), where('userIds', 'array-contains', currentUserId), limit(500));
      const qReqOut = query(collection(db, 'friend_requests'), where('requesterId', '==', currentUserId), limit(200));
      const qReqIn = query(collection(db, 'friend_requests'), where('targetId', '==', currentUserId), limit(200));

      const unsubByMe = onSnapshot(
        qByMe,
        (snap) => {
          const ids = new Set<string>();
          snap.forEach((d) => {
            const bId = d.data()?.blockedId;
            if (typeof bId === 'string' && bId) ids.add(bId);
          });
          setBlockedByMeSet(ids);
        },
        () => {}
      );

      const unsubByThem = onSnapshot(
        qByThem,
        (snap) => {
          const ids = new Set<string>();
          snap.forEach((d) => {
            const bId = d.data()?.blockerId;
            if (typeof bId === 'string' && bId) ids.add(bId);
          });
          setBlockedByThemSet(ids);
        },
        () => {}
      );

      let fsFriendsServerSynced = false;
      let fsFriendsErrored = false;
      let didInitialHealCheck = false;
      const fsFriendsIdsRef = new Set<string>();
      const fsOutgoingIdsRef = new Set<string>();
      const seenFsOutgoingRef = new Set<string>();
      const purgedStaleReqRef = new Set<string>();
      const attemptedHealRef = new Set<string>();

      const fallbackSyncRequests = (replaceRequests = false) => {
        void fetchFriendRequestsApi(currentUserId)
          .then((reqData) => {
            if (!reqData) return;
            const confirmedFriends = new Set(reqData.friendIds);
            sqliteFriendsRef.current = confirmedFriends;
            sqliteIncomingRef.current = reqData.incoming;

            // Auto-heal any SQLite friend that isn't in Firestore yet (e.g. if an incoming request is pending in Firestore)
            if (confirmedFriends.size > 0 && fsFriendsServerSynced) {
              confirmedFriends.forEach((fid) => {
                if (!fsFriendsIdsRef.has(fid) && !attemptedHealRef.has(fid)) {
                  attemptedHealRef.add(fid);
                  void confirmOrRepairFriendshipFs(currentUserId, fid, currentProfileRef.current, null)
                    .then((healed) => {
                      if (healed.isFriend) {
                        fsFriendsIdsRef.add(fid);
                        setFriendsSet((prev) => new Set([...prev, fid]));
                      }
                    })
                    .catch(() => {});
                }
              });
            }

            // Always merge SQLite-confirmed friends (e.g. accepted by peer in Passkey/2-Step SQLite mode)
            if (confirmedFriends.size > 0) {
              setFriendsSet((prev) => {
                let changed = false;
                const next = new Set(prev);
                confirmedFriends.forEach((fid) => {
                  if (!next.has(fid)) {
                    next.add(fid);
                    changed = true;
                  }
                });
                return changed ? next : prev;
              });
            }

            const combinedConfirmed = new Set<string>([...fsFriendsIdsRef, ...confirmedFriends]);
            const sqlOutgoing = new Set(
              reqData.outgoingIds.filter(
                (tid) =>
                  tid &&
                  tid !== currentUserId &&
                  !combinedConfirmed.has(tid) &&
                  !blockedByMeSetRef.current.has(tid) &&
                  !blockedByThemSetRef.current.has(tid)
              )
            );
            sqliteOutgoingRef.current = sqlOutgoing;

            if (replaceRequests) {
              setSentRequestsSet(new Set([...fsOutgoingIdsRef, ...sqlOutgoing]));
              const filteredIn = reqData.incoming.filter((r) => !combinedConfirmed.has(r.requesterId));
              setIncomingRequests(filteredIn);
              setReceivedRequestsSet(new Set(filteredIn.map((r) => r.requesterId)));
            } else {
              setSentRequestsSet((prev) => {
                let changed = false;
                const next = new Set(prev);
                combinedConfirmed.forEach((fid) => {
                  if (next.delete(fid)) changed = true;
                });
                sqlOutgoing.forEach((tid) => {
                  if (!next.has(tid)) {
                    next.add(tid);
                    changed = true;
                  }
                });
                return changed ? next : prev;
              });
              if (combinedConfirmed.size > 0) {
                setReceivedRequestsSet((prev) => {
                  let changed = false;
                  const next = new Set(prev);
                  combinedConfirmed.forEach((fid) => {
                    if (next.delete(fid)) changed = true;
                  });
                  return changed ? next : prev;
                });
                setIncomingRequests((prev) => {
                  const filtered = prev.filter((item) => !combinedConfirmed.has(item.requesterId));
                  return filtered.length === prev.length ? prev : filtered;
                });
              }

              // Merge SQLite-only incoming requests (e.g. sent by peer using Passkey / 2-Step login)
              if (reqData.incoming.length > 0) {
                const extraIncoming = reqData.incoming.filter(
                  (r) => !combinedConfirmed.has(r.requesterId)
                );
                if (extraIncoming.length > 0) {
                  setReceivedRequestsSet((prev) => {
                    let changed = false;
                    const next = new Set(prev);
                    extraIncoming.forEach((r) => {
                      if (!next.has(r.requesterId)) {
                        next.add(r.requesterId);
                        changed = true;
                      }
                    });
                    return changed ? next : prev;
                  });
                  setIncomingRequests((prev) => {
                    const existingIds = new Set(prev.map((item) => item.requesterId));
                    const additions = extraIncoming.filter((r) => !existingIds.has(r.requesterId));
                    if (additions.length === 0) return prev;
                    return [...prev, ...additions].sort(
                      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
                    );
                  });
                }
              }
            }
          })
          .catch(() => {});
      };

      // Immediately reconcile SQLite + signed snapshot on session start so "Requested" & friends never flicker
      fallbackSyncRequests(false);

      const unsubFriends = onSnapshot(
        qFriends,
        (snap) => {
          fsFriendsErrored = false;
          const ids = new Set<string>();
          fsFriendsIdsRef.clear();
          snap.forEach((d) => {
            const data = d.data();
            const other = data?.userA === currentUserId ? data?.userB : data?.userA;
            if (typeof other === 'string' && other && other !== currentUserId) {
              ids.add(other);
              fsFriendsIdsRef.add(other);
            }
          });
          if (!snap.metadata.fromCache) {
            fsFriendsServerSynced = true;
            if (!didInitialHealCheck) {
              didInitialHealCheck = true;
              fallbackSyncRequests(false);
            }
          }
          const mergedIds = new Set<string>(ids);
          sqliteFriendsRef.current.forEach((fid) => {
            if (fid && fid !== currentUserId) mergedIds.add(fid);
          });
          setFriendsSet(mergedIds);
          if (mergedIds.size > 0) {
            mergedIds.forEach((fid) => {
              sqliteOutgoingRef.current.delete(fid);
              if ((fsOutgoingIdsRef.has(fid) || receivedRequestsSetRef.current.has(fid)) && !purgedStaleReqRef.has(fid)) {
                purgedStaleReqRef.add(fid);
                void purgeStaleFriendRequestFs(currentUserId, fid);
              }
            });
            sqliteIncomingRef.current = sqliteIncomingRef.current.filter((item) => !mergedIds.has(item.requesterId));
            setSentRequestsSet((prev) => {
              let changed = false;
              const next = new Set(prev);
              mergedIds.forEach((fid) => {
                if (next.delete(fid)) changed = true;
              });
              return changed ? next : prev;
            });
            setReceivedRequestsSet((prev) => {
              let changed = false;
              const next = new Set(prev);
              mergedIds.forEach((fid) => {
                if (next.delete(fid)) changed = true;
              });
              return changed ? next : prev;
            });
            setIncomingRequests((prev) => {
              const filtered = prev.filter((item) => !mergedIds.has(item.requesterId));
              return filtered.length === prev.length ? prev : filtered;
            });
          }
        },
        (err) => {
          console.warn('[SocialRelations] friends listener failed, syncing fallback:', err?.message || err);
          fsFriendsServerSynced = false;
          fsFriendsErrored = true;
          fallbackSyncRequests(true);
        }
      );

      const unsubReqOut = onSnapshot(
        qReqOut,
        (snap) => {
          const nextFsOut = new Set<string>();
          snap.forEach((d) => {
            const tid = d.data()?.targetId;
            if (typeof tid !== 'string' || !tid || tid === currentUserId) return;
            if (fsFriendsIdsRef.has(tid) || sqliteFriendsRef.current.has(tid) || friendsSetRef.current.has(tid)) {
              if (!purgedStaleReqRef.has(tid)) {
                purgedStaleReqRef.add(tid);
                void purgeStaleFriendRequestFs(currentUserId, tid);
              }
              return;
            }
            nextFsOut.add(tid);
            if (!snap.metadata.fromCache) {
              seenFsOutgoingRef.add(tid);
            }
          });

          if (!snap.metadata.fromCache) {
            let removedFromServer = false;
            seenFsOutgoingRef.forEach((tid) => {
              if (!nextFsOut.has(tid)) {
                seenFsOutgoingRef.delete(tid);
                sqliteOutgoingRef.current.delete(tid);
                removedFromServer = true;
              }
            });
            if (removedFromServer) {
              fallbackSyncRequests(false);
            }
          }

          fsOutgoingIdsRef.clear();
          nextFsOut.forEach((tid) => fsOutgoingIdsRef.add(tid));

          const mergedOut = new Set<string>(fsOutgoingIdsRef);
          sqliteOutgoingRef.current.forEach((tid) => {
            if (
              tid &&
              tid !== currentUserId &&
              !fsFriendsIdsRef.has(tid) &&
              !sqliteFriendsRef.current.has(tid) &&
              !friendsSetRef.current.has(tid) &&
              !blockedByMeSetRef.current.has(tid) &&
              !blockedByThemSetRef.current.has(tid)
            ) {
              mergedOut.add(tid);
            }
          });
          setSentRequestsSet(mergedOut);
        },
        (err) => {
          console.warn('[SocialRelations] outgoing requests listener failed, syncing fallback:', err?.message || err);
          fallbackSyncRequests(true);
        }
      );

      const unsubReqIn = onSnapshot(
        qReqIn,
        (snap) => {
          const ids = new Set<string>();
          const rawItems: Array<{
            id: string;
            requesterId: string;
            targetId: string;
            createdAt: string;
            data: Record<string, any>;
          }> = [];
          snap.forEach((d) => {
            const data = d.data() || {};
            const rid = String(data.requesterId || '');
            if (!rid || rid === currentUserId) return;
            if (fsFriendsIdsRef.has(rid) || sqliteFriendsRef.current.has(rid) || friendsSetRef.current.has(rid)) {
              if (!purgedStaleReqRef.has(rid)) {
                purgedStaleReqRef.add(rid);
                void purgeStaleFriendRequestFs(currentUserId, rid);
              }
              return;
            }
            ids.add(rid);
            const rawTs = data.createdAt;
            const iso =
              typeof rawTs?.toDate === 'function'
                ? rawTs.toDate().toISOString()
                : typeof rawTs === 'string'
                ? rawTs
                : new Date().toISOString();
            rawItems.push({ id: d.id, requesterId: rid, targetId: currentUserId, createdAt: iso, data });
          });

          rawItems.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

          const initialItems: FriendRequestItem[] = rawItems.map((item) => ({
            id: item.id,
            requesterId: item.requesterId,
            targetId: item.targetId,
            status: 'pending',
            createdAt: item.createdAt,
            profile: {
              id: item.requesterId,
              username: String(item.data.requesterUsername || 'user'),
              display_name: String(item.data.requesterDisplayName || item.data.requesterUsername || 'User'),
              avatar_url: item.data.requesterAvatarUrl || null,
              bio: null,
              is_private: true,
              is_online: false,
              last_seen: item.createdAt,
              created_at: item.createdAt,
              updated_at: item.createdAt,
            },
          }));

          // Preserve SQLite-only incoming requests (e.g. from Passkey / 2-Step peers)
          sqliteIncomingRef.current.forEach((sqItem) => {
            if (
              sqItem.requesterId !== currentUserId &&
              !ids.has(sqItem.requesterId) &&
              !fsFriendsIdsRef.has(sqItem.requesterId) &&
              !sqliteFriendsRef.current.has(sqItem.requesterId) &&
              !friendsSetRef.current.has(sqItem.requesterId)
            ) {
              ids.add(sqItem.requesterId);
              initialItems.push(sqItem);
            }
          });
          initialItems.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

          setReceivedRequestsSet(ids);
          setIncomingRequests(initialItems);

          // Hydrate fresh profile info in background for incoming requesters
          void Promise.all(
            rawItems.slice(0, 25).map(async (item) => {
              const prof = await fetchPublicProfileFs(item.requesterId).catch(() => null);
              if (!prof) return null;
              return { rid: item.requesterId, prof };
            })
          ).then((results) => {
            const map = new Map<string, Profile>();
            results.forEach((r) => {
              if (r) map.set(r.rid, r.prof);
            });
            if (map.size > 0) {
              setIncomingRequests((prev) =>
                prev.map((item) => (map.has(item.requesterId) ? { ...item, profile: map.get(item.requesterId)! } : item))
              );
            }
          });
        },
        () => {}
      );

      const handleFriendAccepted = (ev: Event) => {
        const detail = (ev as CustomEvent<{ userId?: string; targetUserId?: string }>)?.detail;
        const peerId = detail?.userId || detail?.targetUserId;
        if (!peerId || peerId === currentUserId) {
          fallbackSyncRequests();
          return;
        }
        void fetchRelationStatusFs(currentUserId, peerId)
          .then((status) => {
            if (status.isFriend) {
              fsFriendsIdsRef.add(peerId);
              sqliteFriendsRef.current.add(peerId);
              sqliteOutgoingRef.current.delete(peerId);
              sqliteIncomingRef.current = sqliteIncomingRef.current.filter((item) => item.requesterId !== peerId);
              setFriendsSet((prev) => new Set([...prev, peerId]));
              setSentRequestsSet((prev) => {
                const next = new Set(prev);
                next.delete(peerId);
                return next;
              });
              setReceivedRequestsSet((prev) => {
                const next = new Set(prev);
                next.delete(peerId);
                return next;
              });
              setIncomingRequests((prev) => prev.filter((item) => item.requesterId !== peerId));
              window.dispatchEvent(
                new CustomEvent('liveconnect:conversation-unlocked', {
                  detail: {
                    targetUserId: peerId,
                    conversationId: getDeterministicDirectConvId(currentUserId, peerId),
                  },
                })
              );
            } else {
              fallbackSyncRequests();
            }
          })
          .catch(() => fallbackSyncRequests());
      };

      const handleResumeSync = () => {
        if (typeof document === 'undefined' || !document.hidden) {
          fallbackSyncRequests();
        }
      };

      // Reconcile quickly while waiting on pending outgoing requests (covers Passkey / 2-Step peers)
      const pendingPollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (sentRequestsSetRef.current.size > 0 || fsFriendsErrored) {
          fallbackSyncRequests(fsFriendsErrored);
        }
      }, 5000);

      window.addEventListener('liveconnect:friend-accepted', handleFriendAccepted);
      window.addEventListener('liveconnect:relation-desync', handleFriendAccepted);
      window.addEventListener('online', handleResumeSync);
      document.addEventListener('visibilitychange', handleResumeSync);

      setLoading(false);
      return () => {
        clearInterval(pendingPollTimer);
        window.removeEventListener('liveconnect:friend-accepted', handleFriendAccepted);
        window.removeEventListener('liveconnect:relation-desync', handleFriendAccepted);
        window.removeEventListener('online', handleResumeSync);
        document.removeEventListener('visibilitychange', handleResumeSync);
        unsubByMe();
        unsubByThem();
        unsubFriends();
        unsubReqOut();
        unsubReqIn();
      };
    }

    void fetchRelations();

    const handleApiFriendAccepted = () => {
      void fetchRelations();
    };
    const handleApiResumeSync = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchRelations();
      }
    };
    let lastApiPollMs = Date.now();
    const apiPollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      const pollCadenceMs = sentRequestsSetRef.current.size > 0 ? 5000 : 15000;
      if (now - lastApiPollMs >= pollCadenceMs) {
        lastApiPollMs = now;
        void fetchRelations();
      }
    }, 5000);
    window.addEventListener('liveconnect:friend-accepted', handleApiFriendAccepted);
    window.addEventListener('liveconnect:relation-desync', handleApiFriendAccepted);
    window.addEventListener('online', handleApiResumeSync);
    document.addEventListener('visibilitychange', handleApiResumeSync);
    return () => {
      clearInterval(apiPollTimer);
      window.removeEventListener('liveconnect:friend-accepted', handleApiFriendAccepted);
      window.removeEventListener('liveconnect:relation-desync', handleApiFriendAccepted);
      window.removeEventListener('online', handleApiResumeSync);
      document.removeEventListener('visibilitychange', handleApiResumeSync);
    };
  }, [currentUserId, firebaseUid, fetchRelations]);

  const isBlockedByMe = useCallback(
    (targetUserId: string) => Boolean(targetUserId && blockedByMeSet.has(targetUserId)),
    [blockedByMeSet]
  );

  const isBlocked = useCallback(
    (targetUserId: string) =>
      Boolean(targetUserId && (blockedByMeSet.has(targetUserId) || blockedByThemSet.has(targetUserId))),
    [blockedByMeSet, blockedByThemSet]
  );

  const isFriend = useCallback(
    (targetUserId: string) => {
      if (!targetUserId) return false;
      if (blockedByMeSet.has(targetUserId) || blockedByThemSet.has(targetUserId)) return false;
      return friendsSet.has(targetUserId);
    },
    [friendsSet, blockedByMeSet, blockedByThemSet]
  );

  const getRelationStatus = useCallback(
    (targetUserId: string): UserRelationStatus => {
      const byMe = blockedByMeSet.has(targetUserId);
      const byThem = blockedByThemSet.has(targetUserId);
      const blocked = byMe || byThem;
      const friended = !blocked && friendsSet.has(targetUserId);
      return {
        isBlockedByMe: byMe,
        isBlockedByThem: byThem,
        isBlocked: blocked,
        isFriend: friended,
        hasSentFriendRequest: !blocked && !friended && sentRequestsSet.has(targetUserId),
        hasReceivedFriendRequest: !blocked && !friended && receivedRequestsSet.has(targetUserId),
      };
    },
    [blockedByMeSet, blockedByThemSet, friendsSet, sentRequestsSet, receivedRequestsSet]
  );

  const dispatchConversationCreated = useCallback((targetUserId: string, convId?: string | null) => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('liveconnect:conversation-unlocked', {
        detail: {
          targetUserId,
          conversationId: convId || (currentUserId ? getDeterministicDirectConvId(currentUserId, targetUserId) : null),
        },
      })
    );
  }, [currentUserId]);

  const sendFriendRequest = useCallback(
    async (
      targetUserId: string,
      targetMeta?: Profile | null
    ): Promise<{ success: boolean; isFriend?: boolean; requested?: boolean; conversationId?: string | null; error?: string }> => {
      if (!currentUserId || !targetUserId || targetUserId === currentUserId) {
        return { success: false, error: 'Invalid user.' };
      }
      if (isBlocked(targetUserId)) {
        return { success: false, error: 'Cannot send request to this user.' };
      }

      const prevSent = new Set(sentRequestsSetRef.current);
      const prevFriends = new Set(friendsSetRef.current);
      const wasIncoming = receivedRequestsSetRef.current.has(targetUserId);

      if (wasIncoming) {
        setFriendsSet((prev) => new Set([...prev, targetUserId]));
        setReceivedRequestsSet((prev) => {
          const next = new Set(prev);
          next.delete(targetUserId);
          return next;
        });
        setIncomingRequests((prev) => prev.filter((r) => r.requesterId !== targetUserId));
      } else {
        setSentRequestsSet((prev) => new Set([...prev, targetUserId]));
      }

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          try {
            const res = await sendFriendRequestFs(currentUserId, targetUserId, currentProfileRef.current, targetMeta);
            if (res.isFriend) {
              sqliteFriendsRef.current.add(targetUserId);
              sqliteOutgoingRef.current.delete(targetUserId);
              setFriendsSet((prev) => new Set([...prev, targetUserId]));
              setSentRequestsSet((prev) => {
                const next = new Set(prev);
                next.delete(targetUserId);
                return next;
              });
              dispatchConversationCreated(targetUserId, res.conversationId);
            } else {
              sqliteOutgoingRef.current.add(targetUserId);
            }
            // Best-effort sync to SQLite (if SQLite already had an incoming request from peer, honor instant accept)
            void sendFriendRequestApi(targetUserId, { firestoreSynced: !res.isFriend, userId: currentUserId })
              .then((apiRes) => {
                if (apiRes?.isFriend) {
                  sqliteFriendsRef.current.add(targetUserId);
                  sqliteOutgoingRef.current.delete(targetUserId);
                  setFriendsSet((prev) => new Set([...prev, targetUserId]));
                  setSentRequestsSet((prev) => {
                    const next = new Set(prev);
                    next.delete(targetUserId);
                    return next;
                  });
                  dispatchConversationCreated(targetUserId, apiRes.conversationId || res.conversationId);
                }
              })
              .catch(() => {});
            socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
            return {
              success: true,
              isFriend: res.isFriend,
              requested: res.requested,
              conversationId: res.conversationId,
            };
          } catch (fsErr: any) {
            const msg = String(fsErr?.message || '');
            if (
              msg.includes('cannot add yourself') ||
              msg.includes('Cannot send friend request to this user') ||
              msg.includes('Invalid user identifier')
            ) {
              throw fsErr;
            }
            // Fall back to SQLite API if target lacks public_profiles in Firestore or Firestore rules block direct write
            const apiRes = await sendFriendRequestApi(targetUserId, { firestoreSynced: false, userId: currentUserId });
            if (!apiRes.success) {
              throw new Error(apiRes.error || msg || 'Failed to send friend request.');
            }
            if (apiRes.isFriend) {
              sqliteFriendsRef.current.add(targetUserId);
              sqliteOutgoingRef.current.delete(targetUserId);
              setFriendsSet((prev) => new Set([...prev, targetUserId]));
              setSentRequestsSet((prev) => {
                const next = new Set(prev);
                next.delete(targetUserId);
                return next;
              });
              dispatchConversationCreated(targetUserId, apiRes.conversationId);
            } else {
              sqliteOutgoingRef.current.add(targetUserId);
            }
            socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
            return {
              success: true,
              isFriend: apiRes.isFriend,
              requested: apiRes.requested ?? !apiRes.isFriend,
              conversationId: apiRes.conversationId,
            };
          }
        }

        const res = await sendFriendRequestApi(targetUserId, { firestoreSynced: false, userId: currentUserId });
        if (!res.success) {
          setSentRequestsSet(prevSent);
          setFriendsSet(prevFriends);
          return res;
        }
        if (res.isFriend) {
          sqliteFriendsRef.current.add(targetUserId);
          sqliteOutgoingRef.current.delete(targetUserId);
          setFriendsSet((prev) => new Set([...prev, targetUserId]));
          setSentRequestsSet((prev) => {
            const next = new Set(prev);
            next.delete(targetUserId);
            return next;
          });
          dispatchConversationCreated(targetUserId, res.conversationId);
        } else {
          sqliteOutgoingRef.current.add(targetUserId);
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        void fetchRelations();
        return res;
      } catch (err: any) {
        setSentRequestsSet(prevSent);
        setFriendsSet(prevFriends);
        return { success: false, error: err?.message || 'Failed to send friend request.' };
      }
    },
    [currentUserId, isBlocked, dispatchConversationCreated, fetchRelations]
  );

  const cancelFriendRequest = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      if (!currentUserId || !targetUserId) return false;
      const prevSent = new Set(sentRequestsSetRef.current);
      const hadSqlOut = sqliteOutgoingRef.current.has(targetUserId);
      sqliteOutgoingRef.current.delete(targetUserId);
      setSentRequestsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await cancelFriendRequestFs(currentUserId, targetUserId);
          void cancelFriendRequestApi(targetUserId, currentUserId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return true;
        }
        const ok = await cancelFriendRequestApi(targetUserId, currentUserId);
        if (!ok) {
          if (hadSqlOut) sqliteOutgoingRef.current.add(targetUserId);
          setSentRequestsSet(prevSent);
          return false;
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        return true;
      } catch {
        if (hadSqlOut) sqliteOutgoingRef.current.add(targetUserId);
        setSentRequestsSet(prevSent);
        return false;
      }
    },
    [currentUserId]
  );

  const respondFriendRequest = useCallback(
    async (
      requesterId: string,
      action: 'accept' | 'reject',
      requesterProfile?: Profile | null
    ): Promise<{ success: boolean; isFriend?: boolean; conversationId?: string | null; error?: string }> => {
      if (!currentUserId || !requesterId) return { success: false, error: 'Invalid request.' };
      const prevIncoming = incomingRequests;
      const prevRecv = new Set(receivedRequestsSetRef.current);
      const prevFriends = new Set(friendsSetRef.current);

      setIncomingRequests((prev) => prev.filter((r) => r.requesterId !== requesterId));
      setReceivedRequestsSet((prev) => {
        const next = new Set(prev);
        next.delete(requesterId);
        return next;
      });
      if (action === 'accept') {
        setFriendsSet((prev) => new Set([...prev, requesterId]));
      }

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          let fsRes: { isFriend: boolean; conversationId: string | null } | null = null;
          let fallbackToSqliteOnly = false;
          try {
            fsRes = await respondFriendRequestFs(
              currentUserId,
              requesterId,
              action,
              currentProfileRef.current,
              requesterProfile
            );
          } catch (fsErr: any) {
            if (fsErr?.code === 'friend-request-missing-firestore') {
              fallbackToSqliteOnly = true;
            } else {
              throw fsErr;
            }
          }

          const apiRes = await respondFriendRequestApi(requesterId, action, currentUserId).catch(() => null);
          if (fallbackToSqliteOnly && (!apiRes || !apiRes.success)) {
            throw new Error(apiRes?.error || 'Could not accept friend request right now.');
          }

          const acceptedNow = action === 'accept' && Boolean(fsRes?.isFriend || apiRes?.isFriend);
          const resolvedConvId = fsRes?.conversationId || apiRes?.conversationId || null;

          if (acceptedNow) {
            sqliteFriendsRef.current.add(requesterId);
            sqliteOutgoingRef.current.delete(requesterId);
            sqliteIncomingRef.current = sqliteIncomingRef.current.filter((r) => r.requesterId !== requesterId);
            dispatchConversationCreated(requesterId, resolvedConvId);
          } else if (action === 'reject') {
            sqliteOutgoingRef.current.delete(requesterId);
            sqliteIncomingRef.current = sqliteIncomingRef.current.filter((r) => r.requesterId !== requesterId);
          }
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return {
            success: true,
            isFriend: acceptedNow,
            conversationId: resolvedConvId,
          };
        }

        const res = await respondFriendRequestApi(requesterId, action, currentUserId);
        if (!res.success) {
          setIncomingRequests(prevIncoming);
          setReceivedRequestsSet(prevRecv);
          setFriendsSet(prevFriends);
          return res;
        }
        if (action === 'accept' && res.isFriend) {
          sqliteFriendsRef.current.add(requesterId);
          sqliteOutgoingRef.current.delete(requesterId);
          sqliteIncomingRef.current = sqliteIncomingRef.current.filter((r) => r.requesterId !== requesterId);
          dispatchConversationCreated(requesterId, res.conversationId);
        } else if (action === 'reject') {
          sqliteOutgoingRef.current.delete(requesterId);
          sqliteIncomingRef.current = sqliteIncomingRef.current.filter((r) => r.requesterId !== requesterId);
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        void fetchRelations();
        return res;
      } catch (err: any) {
        setIncomingRequests(prevIncoming);
        setReceivedRequestsSet(prevRecv);
        setFriendsSet(prevFriends);
        return { success: false, error: err?.message || 'Failed to respond to friend request.' };
      }
    },
    [currentUserId, incomingRequests, dispatchConversationCreated, fetchRelations]
  );

  const removeFriend = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      if (!currentUserId || !targetUserId) return false;
      const prevFriends = new Set(friendsSetRef.current);
      const hadSqliteFriend = sqliteFriendsRef.current.has(targetUserId);
      sqliteFriendsRef.current.delete(targetUserId);
      sqliteOutgoingRef.current.delete(targetUserId);
      setFriendsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await removeFriendFs(currentUserId, targetUserId);
          void removeFriendApi(targetUserId, currentUserId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return true;
        }
        const ok = await removeFriendApi(targetUserId, currentUserId);
        if (!ok) {
          if (hadSqliteFriend) sqliteFriendsRef.current.add(targetUserId);
          setFriendsSet(prevFriends);
          return false;
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        return true;
      } catch {
        if (hadSqliteFriend) sqliteFriendsRef.current.add(targetUserId);
        setFriendsSet(prevFriends);
        return false;
      }
    },
    [currentUserId]
  );

  const blockUser = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      if (!currentUserId || !targetUserId || targetUserId === currentUserId) return false;
      const prevBlockedByMe = new Set(blockedByMeSetRef.current);
      const prevFriends = new Set(friendsSetRef.current);
      sqliteFriendsRef.current.delete(targetUserId);
      sqliteOutgoingRef.current.delete(targetUserId);
      sqliteIncomingRef.current = sqliteIncomingRef.current.filter((r) => r.requesterId !== targetUserId);
      setBlockedByMeSet((prev) => new Set([...prev, targetUserId]));
      setFriendsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      setSentRequestsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      setReceivedRequestsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      setIncomingRequests((prev) => prev.filter((r) => r.requesterId !== targetUserId));

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await blockUserFs(currentUserId, targetUserId);
          void getAuthHeaders()
            .then((authHeaders) =>
              fetch('/api/blocks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ userId: currentUserId, targetUserId }),
              })
            )
            .catch(() => {});
          socialBusRef.current?.postMessage({ type: 'BLOCK_UPDATED', userId: currentUserId, targetUserId });
          return true;
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/blocks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId: currentUserId, targetUserId }),
        });

        if (!res.ok) {
          setBlockedByMeSet(prevBlockedByMe);
          setFriendsSet(prevFriends);
          return false;
        }

        socialBusRef.current?.postMessage({ type: 'BLOCK_UPDATED', userId: currentUserId, targetUserId });
        void fetchRelations();
        return true;
      } catch {
        setBlockedByMeSet(prevBlockedByMe);
        setFriendsSet(prevFriends);
        return false;
      }
    },
    [currentUserId, fetchRelations]
  );

  const unblockUser = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      if (!currentUserId || !targetUserId || targetUserId === currentUserId) return false;
      const prevBlockedByMe = new Set(blockedByMeSetRef.current);
      setBlockedByMeSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await unblockUserFs(currentUserId, targetUserId);
          socialBusRef.current?.postMessage({ type: 'UNBLOCK_UPDATED', userId: currentUserId, targetUserId });
          return true;
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch(`/api/blocks/${encodeURIComponent(targetUserId)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId: currentUserId, targetUserId }),
        });

        if (!res.ok) {
          setBlockedByMeSet(prevBlockedByMe);
          return false;
        }

        socialBusRef.current?.postMessage({ type: 'UNBLOCK_UPDATED', userId: currentUserId, targetUserId });
        void fetchRelations();
        return true;
      } catch {
        setBlockedByMeSet(prevBlockedByMe);
        return false;
      }
    },
    [currentUserId, fetchRelations]
  );

  return {
    loading,
    blockedByMeSet,
    blockedByThemSet,
    friendsSet,
    sentRequestsSet,
    receivedRequestsSet,
    incomingRequests,
    incomingRequestsCount: incomingRequests.filter(
      (r) => !blockedByMeSet.has(r.requesterId) && !blockedByThemSet.has(r.requesterId)
    ).length,
    isBlocked,
    isBlockedByMe,
    isFriend,
    getRelationStatus,
    sendFriendRequest,
    cancelFriendRequest,
    respondFriendRequest,
    removeFriend,
    blockUser,
    unblockUser,
    refreshRelations: fetchRelations,
  };
}
