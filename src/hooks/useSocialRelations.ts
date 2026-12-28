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
        fetchFriendRequestsApi().catch(() => null),
      ]);
      if (overviewRes.ok) {
        const data = await overviewRes.json().catch(() => null);
        if (data) {
          setBlockedByMeSet(new Set(Array.isArray(data.blockedByMe) ? data.blockedByMe : []));
          setBlockedByThemSet(new Set(Array.isArray(data.blockedByThem) ? data.blockedByThem : []));
        }
      }
      if (reqData) {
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
      setBlockedByMeSet(new Set());
      setBlockedByThemSet(new Set());
      setFriendsSet(new Set());
      setSentRequestsSet(new Set());
      setReceivedRequestsSet(new Set());
      setIncomingRequests([]);
      setLoading(false);
      return;
    }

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
      const attemptedHealRef = new Set<string>();

      const fallbackSyncRequests = (replaceRequests = false) => {
        void fetchFriendRequestsApi()
          .then((reqData) => {
            if (!reqData) return;
            const confirmedFriends = new Set(reqData.friendIds);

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

            // Only merge SQLite friendIds into friendsSet when the Firestore friends listener itself errored
            if (confirmedFriends.size > 0 && fsFriendsErrored) {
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
            if (replaceRequests) {
              setSentRequestsSet(new Set(reqData.outgoingIds));
              setIncomingRequests(reqData.incoming);
              setReceivedRequestsSet(new Set(reqData.incoming.map((r) => r.requesterId)));
            } else if (fsFriendsIdsRef.size > 0 || (fsFriendsErrored && confirmedFriends.size > 0)) {
              const verifiedSet = fsFriendsErrored ? confirmedFriends : fsFriendsIdsRef;
              setSentRequestsSet((prev) => {
                let changed = false;
                const next = new Set(prev);
                verifiedSet.forEach((fid) => {
                  if (next.delete(fid)) changed = true;
                });
                return changed ? next : prev;
              });
              setReceivedRequestsSet((prev) => {
                let changed = false;
                const next = new Set(prev);
                verifiedSet.forEach((fid) => {
                  if (next.delete(fid)) changed = true;
                });
                return changed ? next : prev;
              });
              setIncomingRequests((prev) => {
                const filtered = prev.filter((item) => !verifiedSet.has(item.requesterId));
                return filtered.length === prev.length ? prev : filtered;
              });
            }
          })
          .catch(() => {});
      };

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
          setFriendsSet(ids);
          if (ids.size > 0) {
            setSentRequestsSet((prev) => {
              let changed = false;
              const next = new Set(prev);
              ids.forEach((fid) => {
                if (next.delete(fid)) changed = true;
              });
              return changed ? next : prev;
            });
            setReceivedRequestsSet((prev) => {
              let changed = false;
              const next = new Set(prev);
              ids.forEach((fid) => {
                if (next.delete(fid)) changed = true;
              });
              return changed ? next : prev;
            });
            setIncomingRequests((prev) => {
              const filtered = prev.filter((item) => !ids.has(item.requesterId));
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
          const ids = new Set<string>();
          snap.forEach((d) => {
            const tid = d.data()?.targetId;
            if (typeof tid === 'string' && tid && tid !== currentUserId) ids.add(tid);
          });
          setSentRequestsSet(ids);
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
          setReceivedRequestsSet(ids);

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
        const peerId = (ev as CustomEvent<{ userId?: string }>)?.detail?.userId;
        if (!peerId || peerId === currentUserId) {
          fallbackSyncRequests();
          return;
        }
        void fetchRelationStatusFs(currentUserId, peerId)
          .then((status) => {
            if (status.isFriend) {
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

      window.addEventListener('liveconnect:friend-accepted', handleFriendAccepted);
      window.addEventListener('online', handleResumeSync);
      document.addEventListener('visibilitychange', handleResumeSync);

      setLoading(false);
      return () => {
        window.removeEventListener('liveconnect:friend-accepted', handleFriendAccepted);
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
    window.addEventListener('liveconnect:friend-accepted', handleApiFriendAccepted);
    window.addEventListener('online', handleApiResumeSync);
    document.addEventListener('visibilitychange', handleApiResumeSync);
    return () => {
      window.removeEventListener('liveconnect:friend-accepted', handleApiFriendAccepted);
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
          const res = await sendFriendRequestFs(currentUserId, targetUserId, currentProfileRef.current, targetMeta);
          if (res.isFriend) {
            setFriendsSet((prev) => new Set([...prev, targetUserId]));
            setSentRequestsSet((prev) => {
              const next = new Set(prev);
              next.delete(targetUserId);
              return next;
            });
            dispatchConversationCreated(targetUserId, res.conversationId);
          }
          // Best-effort sync to SQLite
          void sendFriendRequestApi(targetUserId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return {
            success: true,
            isFriend: res.isFriend,
            requested: res.requested,
            conversationId: res.conversationId,
          };
        }

        const res = await sendFriendRequestApi(targetUserId);
        if (!res.success) {
          setSentRequestsSet(prevSent);
          setFriendsSet(prevFriends);
          return res;
        }
        if (res.isFriend) {
          setFriendsSet((prev) => new Set([...prev, targetUserId]));
          setSentRequestsSet((prev) => {
            const next = new Set(prev);
            next.delete(targetUserId);
            return next;
          });
          dispatchConversationCreated(targetUserId, res.conversationId);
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
      setSentRequestsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await cancelFriendRequestFs(currentUserId, targetUserId);
          void cancelFriendRequestApi(targetUserId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return true;
        }
        const ok = await cancelFriendRequestApi(targetUserId);
        if (!ok) {
          setSentRequestsSet(prevSent);
          return false;
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        return true;
      } catch {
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
          const res = await respondFriendRequestFs(
            currentUserId,
            requesterId,
            action,
            currentProfileRef.current,
            requesterProfile
          );
          void respondFriendRequestApi(requesterId, action).catch(() => {});
          if (action === 'accept' && res.isFriend) {
            dispatchConversationCreated(requesterId, res.conversationId);
          }
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return {
            success: true,
            isFriend: res.isFriend,
            conversationId: res.conversationId,
          };
        }

        const res = await respondFriendRequestApi(requesterId, action);
        if (!res.success) {
          setIncomingRequests(prevIncoming);
          setReceivedRequestsSet(prevRecv);
          setFriendsSet(prevFriends);
          return res;
        }
        if (action === 'accept' && res.isFriend) {
          dispatchConversationCreated(requesterId, res.conversationId);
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
      setFriendsSet((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
      try {
        if (isFirebaseSessionActive(currentUserId)) {
          await removeFriendFs(currentUserId, targetUserId);
          void removeFriendApi(targetUserId).catch(() => {});
          socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
          return true;
        }
        const ok = await removeFriendApi(targetUserId);
        if (!ok) {
          setFriendsSet(prevFriends);
          return false;
        }
        socialBusRef.current?.postMessage({ type: 'FRIENDS_CHANGED', userId: currentUserId });
        return true;
      } catch {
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
