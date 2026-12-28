import { useState, useEffect, useCallback, useRef } from 'react';
import {
  collection,
  doc,
  getDoc,
  deleteDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
} from 'firebase/firestore';
import { Conversation, ConversationMuteDuration, Profile, Message } from '@/src/types';
import { notificationService } from '@/src/lib/notification-service';
import {
  db,
  auth,
  isFirebaseSessionActive,
  OperationType,
  handleFirestoreError,
} from '@/src/lib/firebase/client';
import {
  buildConversationFromDocs,
  fetchPublicProfileFs,
  fetchMultiplePublicProfilesFs,
  searchPublicProfilesFs,
  createOrGetDirectConversationFs,
  markMessagesAsReadFs,
  updateInboxPinBatchFs,
  updateInboxMuteBatchFs,
  clearUserInboxBatchFs,
  deleteUserInboxBatchFs,
  setDisappearingMessagesFs,
  setChatThemeFs,
} from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { getDeterministicDirectConvId } from '@/src/lib/utils';
import { isMessageExpired } from '@/src/lib/messageContentUtils';
import {
  MAX_PINNED_CHATS,
  computeConvMuteValuesClient,
  isConversationMuted,
  sortConversations,
} from '@/src/lib/conversationState';

export { getDeterministicDirectConvId };

function getLocalConvCacheKey(userId?: string) {
  return `liveconnect_convs_${userId || 'anon'}`;
}

function getDeletedConvsKey(userId?: string) {
  return `liveconnect_deleted_convs_${userId || 'anon'}`;
}

function loadDeletedConvMap(userId?: string): Record<string, number> {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = localStorage.getItem(getDeletedConvsKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const map: Record<string, number> = {};
        parsed.forEach((id) => {
          if (typeof id === 'string') map[id] = 0;
        });
        return map;
      }
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, number>;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

function isConvDeletedForUser(conv: Conversation, deletedMap: Record<string, number>): boolean {
  if (!conv?.id || !(conv.id in deletedMap)) return false;
  const deletedAt = deletedMap[conv.id] || 0;
  if (!deletedAt) return true;
  const lastMsgAt = conv.last_message?.created_at ? new Date(conv.last_message.created_at).getTime() : 0;
  const convUpdatedAt = conv.updated_at ? new Date(conv.updated_at).getTime() : 0;
  if (lastMsgAt > deletedAt || convUpdatedAt > deletedAt + 500) {
    return false;
  }
  return true;
}

export function recordDeletedConvId(userId: string | undefined, convId: string) {
  if (typeof window === 'undefined' || !userId || !convId) return;
  try {
    const existing = loadDeletedConvMap(userId);
    existing[convId] = Date.now();
    localStorage.setItem(getDeletedConvsKey(userId), JSON.stringify(existing));
  } catch {
    // ignore
  }
}

function unrecordDeletedConvId(userId: string | undefined, convId: string) {
  if (typeof window === 'undefined' || !userId || !convId) return;
  try {
    const existing = loadDeletedConvMap(userId);
    if (convId in existing) {
      delete existing[convId];
      localStorage.setItem(getDeletedConvsKey(userId), JSON.stringify(existing));
    }
  } catch {
    // ignore
  }
}

function loadLocalConversations(userId?: string): Conversation[] {
  if (typeof window === 'undefined' || !userId) return [];
  try {
    const raw = localStorage.getItem(getLocalConvCacheKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as Conversation[];
      if (Array.isArray(parsed)) {
        return cleanAndDeduplicateConversations(parsed, userId);
      }
    }
  } catch {
    // ignore
  }
  return [];
}

export function isLegacyGroupConversation(c: any): boolean {
  if (!c) return false;
  return (
    c.type === 'group' ||
    Boolean(c.name) ||
    Boolean(c.owner_id) ||
    Boolean(c.member_roles) ||
    (Array.isArray(c.member_ids) && c.member_ids.length > 2) ||
    (Array.isArray((c as any).members) && (c as any).members.length > 2)
  );
}

export function cleanAndDeduplicateConversations(convs: Conversation[], userId?: string): Conversation[] {
  if (!Array.isArray(convs) || convs.length === 0) return [];
  const deletedMap = loadDeletedConvMap(userId);

  const isDbUuid = (id: string | undefined): boolean => {
    return Boolean(
      id &&
        !id.startsWith('dm_') &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    );
  };

  const directByOtherId = new Map<string, Conversation>();

  for (const c of convs) {
    if (!c || !c.id || isLegacyGroupConversation(c)) continue;
    if (c.id in deletedMap) {
      if (isConvDeletedForUser(c, deletedMap)) continue;
      unrecordDeletedConvId(userId, c.id);
    }

    let otherMemberId = c.other_member?.id;
    const rawMembers = (c as any).members;
    if (!otherMemberId && Array.isArray(rawMembers) && rawMembers.length > 0) {
      const other = rawMembers.find((m: any) => (m.user_id || m.id) !== userId);
      otherMemberId = other ? other.user_id || other.id : undefined;
    }
    if (!otherMemberId && Array.isArray((c as any).member_ids)) {
      const other = (c as any).member_ids.find((id: string) => id !== userId);
      if (other) otherMemberId = other;
    }
    if (!otherMemberId && (c as any).members_meta) {
      const other = Object.keys((c as any).members_meta).find((id: string) => id !== userId);
      if (other) otherMemberId = other;
    }
    if (!otherMemberId && typeof c.id === 'string' && c.id.startsWith('dm_')) {
      const parts = c.id.replace('dm_', '').split('_');
      const other = parts.find((p) => p !== userId);
      if (other) otherMemberId = other;
    }

    const isDirect = Boolean(otherMemberId);

    if (isDirect && otherMemberId) {
      const canonicalId = userId ? getDeterministicDirectConvId(userId, otherMemberId) : c.id;
      const existing = directByOtherId.get(otherMemberId);

      let chosenId = c.id;
      if (existing) {
        if (isDbUuid(existing.id)) {
          chosenId = existing.id;
        } else if (isDbUuid(c.id)) {
          chosenId = c.id;
        } else {
          chosenId = existing.id || canonicalId;
        }
      } else {
        chosenId = isDbUuid(c.id) ? c.id : canonicalId;
      }

      const existingAliasIds: string[] = (existing as any)?.alias_ids || [];
      const currentAliasIds: string[] = (c as any)?.alias_ids || [];
      const combinedAliases = Array.from(
        new Set([c.id, canonicalId, chosenId, ...existingAliasIds, ...currentAliasIds].filter(Boolean))
      );

      const dbOrigId = isDbUuid(chosenId)
        ? chosenId
        : isDbUuid(c.id)
        ? c.id
        : isDbUuid(existing?.id)
        ? existing?.id
        : undefined;

      if (!existing) {
        directByOtherId.set(otherMemberId, {
          ...c,
          id: chosenId,
          original_id: dbOrigId,
          canonical_id: canonicalId,
          alias_ids: combinedAliases,
        } as any);
      } else {
        const existingTime = Math.max(
          new Date(existing.updated_at || 0).getTime(),
          new Date(existing.last_message?.created_at || 0).getTime()
        );
        const cTime = Math.max(
          new Date(c.updated_at || 0).getTime(),
          new Date(c.last_message?.created_at || 0).getTime()
        );

        const newestLastMsg =
          cTime >= existingTime ? c.last_message || existing.last_message : existing.last_message || c.last_message;
        const newestUpdatedAt =
          cTime >= existingTime ? c.updated_at || existing.updated_at : existing.updated_at || c.updated_at;

        const mergedPinned = c.is_pinned !== undefined ? c.is_pinned : existing.is_pinned;
        const mergedPinnedAt = mergedPinned ? c.pinned_at || existing.pinned_at || null : null;
        const mergedMutedAlways = c.is_muted_always !== undefined ? c.is_muted_always : existing.is_muted_always;
        const mergedMutedUntil = c.muted_until !== undefined ? c.muted_until : existing.muted_until;
        const mergedClearedAt = c.cleared_at || existing.cleared_at || null;
        const mergedClearedMs = mergedClearedAt ? new Date(mergedClearedAt).getTime() : 0;
        const filteredLastMsg =
          newestLastMsg && (!mergedClearedMs || new Date(newestLastMsg.created_at || 0).getTime() > mergedClearedMs)
            ? newestLastMsg
            : undefined;

        directByOtherId.set(otherMemberId, {
          ...existing,
          ...c,
          id: chosenId,
          original_id: dbOrigId,
          canonical_id: canonicalId,
          alias_ids: combinedAliases,
          other_member: c.other_member || existing.other_member,
          last_message: filteredLastMsg,
          updated_at: newestUpdatedAt,
          unread_count: filteredLastMsg ? Math.max(existing.unread_count || 0, c.unread_count || 0) : 0,
          is_pinned: mergedPinned,
          pinned_at: mergedPinnedAt,
          is_muted_always: mergedMutedAlways,
          muted_until: mergedMutedUntil,
          is_muted: isConversationMuted({ is_muted_always: mergedMutedAlways, muted_until: mergedMutedUntil }),
          cleared_at: mergedClearedAt,
        } as any);
      }
    }
  }

  return sortConversations(Array.from(directByOtherId.values()));
}

function saveLocalConversations(userId: string | undefined, convs: Conversation[]) {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const clean = cleanAndDeduplicateConversations(convs, userId);
    localStorage.setItem(getLocalConvCacheKey(userId), JSON.stringify(clean));
  } catch {
    // ignore
  }
}

export function useConversations(
  currentUserId?: string,
  activeTab: string = 'messages',
  currentUserProfile?: Profile | null
) {
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    loadLocalConversations(currentUserId)
  );
  const [loading, setLoading] = useState<boolean>(() => loadLocalConversations(currentUserId).length === 0);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(() => {
    if (typeof window !== 'undefined' && currentUserId) {
      if (window.innerWidth >= 768) {
        return localStorage.getItem(`liveconnect_active_conv_${currentUserId}`) || null;
      }
    }
    return null;
  });

  const activeTabRef = useRef<string>(activeTab);
  activeTabRef.current = activeTab;

  const convRef = useRef<Conversation[]>(conversations);
  convRef.current = conversations;

  const activeConvIdRef = useRef<string | null>(activeConversationId);
  activeConvIdRef.current = activeConversationId;

  const knownLastMsgIdsRef = useRef<Record<string, string>>({});
  const initialSyncDoneRef = useRef<boolean>(false);
  const msgBusRef = useRef<BroadcastChannel | null>(null);
  const profileCacheRef = useRef<Record<string, Profile>>({});

  useEffect(() => {
    if (typeof window !== 'undefined' && currentUserId) {
      if (activeConversationId) {
        localStorage.setItem(`liveconnect_active_conv_${currentUserId}`, activeConversationId);
      }
    }
  }, [activeConversationId, currentUserId]);

  const updateConversationsState = useCallback(
    (updater: Conversation[] | ((prev: Conversation[]) => Conversation[])) => {
      setConversations((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        const clean = cleanAndDeduplicateConversations(next, currentUserId);

        if (prev.length === clean.length) {
          const isIdentical = clean.every(
            (c, i) =>
              prev[i].id === c.id &&
              prev[i].unread_count === c.unread_count &&
              prev[i].last_message?.id === c.last_message?.id &&
              Boolean(prev[i].last_message?.is_read) === Boolean(c.last_message?.is_read) &&
              prev[i].pinned_message_id === c.pinned_message_id &&
              prev[i].pinned_message?.id === c.pinned_message?.id &&
              prev[i].updated_at === c.updated_at &&
              Boolean(prev[i].is_pinned) === Boolean(c.is_pinned) &&
              (prev[i].pinned_at || null) === (c.pinned_at || null) &&
              Boolean(prev[i].is_muted_always) === Boolean(c.is_muted_always) &&
              (prev[i].muted_until || null) === (c.muted_until || null) &&
              Boolean(prev[i].is_muted) === Boolean(c.is_muted) &&
              (prev[i].cleared_at || null) === (c.cleared_at || null) &&
              Boolean(prev[i].other_member?.is_verified) === Boolean(c.other_member?.is_verified) &&
              (prev[i].member_ids?.length || 0) === (c.member_ids?.length || 0) &&
              (prev[i].theme_id || 'default') === (c.theme_id || 'default') &&
              Number(prev[i].disappearing_seconds || 0) === Number(c.disappearing_seconds || 0)
          );
          if (isIdentical) {
            saveLocalConversations(currentUserId, prev);
            return prev;
          }
        }

        saveLocalConversations(currentUserId, clean);
        return clean;
      });
    },
    [currentUserId]
  );

  const fsConvsCacheRef = useRef<Conversation[]>([]);
  const apiConvsCacheRef = useRef<Conversation[]>([]);

  const mergeFsAndApiConversations = useCallback(
    (fsList: Conversation[], apiList: Conversation[]): Conversation[] => {
      if (apiList.length === 0) return fsList;
      const mergedMap = new Map<string, Conversation>();
      const resolveKey = (c: Conversation) =>
        c.other_member?.id && currentUserId && c.other_member.id !== currentUserId
          ? getDeterministicDirectConvId(currentUserId, c.other_member.id)
          : c.id;

      fsList.forEach((c) => {
        mergedMap.set(resolveKey(c), c);
      });

      apiList.forEach((apiConv) => {
        const key = resolveKey(apiConv);
        const existing = mergedMap.get(key);
        if (!existing) {
          mergedMap.set(key, apiConv);
          return;
        }
        const fsLastMs = new Date(existing.last_message?.created_at || existing.updated_at || 0).getTime();
        const apiLastMs = new Date(apiConv.last_message?.created_at || apiConv.updated_at || 0).getTime();
        const apiIsNewer = Number.isFinite(apiLastMs) && (!Number.isFinite(fsLastMs) || apiLastMs > fsLastMs);
        mergedMap.set(key, {
          ...apiConv,
          ...existing,
          last_message: apiIsNewer && apiConv.last_message ? apiConv.last_message : existing.last_message || apiConv.last_message,
          updated_at: apiIsNewer ? apiConv.updated_at : existing.updated_at || apiConv.updated_at,
          unread_count: Math.max(existing.unread_count || 0, apiConv.unread_count || 0),
          alias_ids: Array.from(
            new Set([
              ...(Array.isArray(existing.alias_ids) ? existing.alias_ids : []),
              ...(Array.isArray(apiConv.alias_ids) ? apiConv.alias_ids : []),
              existing.id,
              apiConv.id,
            ].filter(Boolean))
          ),
        });
      });

      return Array.from(mergedMap.values());
    },
    [currentUserId]
  );

  // Mark all unread messages in a conversation as read and zero out unread_count
  const markConversationAsRead = useCallback(
    async (conversationId: string) => {
      if (!conversationId || !currentUserId) return;

      updateConversationsState((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, unread_count: 0 } : c))
      );

      if (isFirebaseSessionActive(currentUserId)) {
        await markMessagesAsReadFs(conversationId, currentUserId).catch(() => {});
        const hasInApi = apiConvsCacheRef.current.some(
          (c) => c.id === conversationId || (Array.isArray(c.alias_ids) && c.alias_ids.includes(conversationId))
        );
        if (!hasInApi) return;
      }

      try {
        const authHeaders = await getAuthHeaders();
        await fetch('/api/messages/mark-read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ conversationId, userId: currentUserId }),
        });

        msgBusRef.current?.postMessage({
          type: 'messages_read',
          conversationId,
          readerId: currentUserId,
        });
      } catch (err: any) {
        console.warn('Notice marking conversation as read:', err.message);
      }
    },
    [currentUserId, updateConversationsState]
  );

  const hydrateAndApplyConversations = useCallback(
    (rawConvs: Conversation[]) => {
      const deletedMap = loadDeletedConvMap(currentUserId);
      const isActivelyViewing = (convId: string) => {
        return (
          typeof document !== 'undefined' &&
          !document.hidden &&
          activeTabRef.current === 'messages' &&
          activeConvIdRef.current === convId
        );
      };

      const combinedMap = new Map<string, Conversation>();
      rawConvs
        .filter((c) => {
          if (isLegacyGroupConversation(c)) return false;
          if (isConvDeletedForUser(c, deletedMap)) return false;
          if (c.id in deletedMap) unrecordDeletedConvId(currentUserId, c.id);
          return true;
        })
        .forEach((c) => {
          const isViewing = isActivelyViewing(c.id);
          const uCount = isViewing ? 0 : c.unread_count || 0;
          combinedMap.set(c.id, { ...c, unread_count: uCount });

          if (c.last_message?.id) {
            const prevKnownId = knownLastMsgIdsRef.current[c.id];
            if (
              initialSyncDoneRef.current &&
              prevKnownId !== c.last_message.id &&
              c.last_message.sender_id !== currentUserId &&
              c.last_message.media_type !== 'system' &&
              !isMessageExpired(c.last_message)
            ) {
              if (isViewing) {
                markConversationAsRead(c.id);
              } else if (!isConversationMuted(c)) {
                notificationService.sendNotification({
                  title: c.other_member?.display_name || 'New LiveConnect Message',
                  body: c.last_message.content || 'You have received a new message.',
                  tag: `msg-${c.id}`,
                  category: 'message',
                  onClick: () => {
                    setActiveConversationId(c.id);
                  },
                });
              }
            }
            knownLastMsgIdsRef.current[c.id] = c.last_message.id;
          }
        });

      initialSyncDoneRef.current = true;

      updateConversationsState((prev) => {
        prev.forEach((localConv) => {
          if (!isConvDeletedForUser(localConv, deletedMap) && !combinedMap.has(localConv.id)) {
            const ageMs = Date.now() - new Date(localConv.updated_at || localConv.created_at || 0).getTime();
            const isCurrentlyActive = localConv.id === activeConvIdRef.current;
            if (isCurrentlyActive || (ageMs < 300000 && !localConv.last_message)) {
              const uCount = isActivelyViewing(localConv.id) ? 0 : localConv.unread_count || 0;
              combinedMap.set(localConv.id, { ...localConv, unread_count: uCount });
            }
          }
        });

        return sortConversations(
          Array.from(combinedMap.values()).map((c) =>
            isActivelyViewing(c.id) ? { ...c, unread_count: 0 } : c
          )
        );
      });
    },
    [currentUserId, markConversationAsRead, updateConversationsState]
  );

  const fetchConversations = useCallback(async () => {
    if (!currentUserId) {
      setLoading(false);
      return;
    }

    const isFsSession = isFirebaseSessionActive(currentUserId);
    const deletedMap = loadDeletedConvMap(currentUserId);

    try {
      let serverConvs: Conversation[] = [];
      try {
        const authHeaders = await getAuthHeaders();
        if (isFsSession && !authHeaders.Authorization) {
          return;
        }
        const srvRes = await fetch('/api/conversations/list', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ userId: currentUserId }),
        });
        if (srvRes.ok) {
          const srvData = await srvRes.json();
          if (Array.isArray(srvData.conversations)) {
            serverConvs = srvData.conversations.filter((c: Conversation) => {
              if (isConvDeletedForUser(c, deletedMap)) return false;
              if (c.id in deletedMap) unrecordDeletedConvId(currentUserId, c.id);
              return true;
            });
          }
        }
      } catch {
        // server fetch fallback
      }

      // Check local message caches for any even newer message
      serverConvs.forEach((conv) => {
        if (conv.last_message && isMessageExpired(conv.last_message)) {
          conv.last_message = undefined;
        }
        try {
          const raw = localStorage.getItem(`liveconnect_msgs_${conv.id}`);
          if (raw) {
            const localMsgs = JSON.parse(raw);
            if (Array.isArray(localMsgs) && localMsgs.length > 0) {
              const activeLocalMsgs = localMsgs.filter((m: any) => m && !isMessageExpired(m));
              const sorted = [...activeLocalMsgs].sort(
                (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
              );
              const newestLocal = sorted[0];
              if (newestLocal) {
                const currentLastTime = new Date(conv.last_message?.created_at || 0).getTime();
                const localLastTime = new Date(newestLocal.created_at || 0).getTime();
                if (localLastTime > currentLastTime) {
                  conv.last_message = newestLocal;
                  if (localLastTime > new Date(conv.updated_at || 0).getTime()) {
                    conv.updated_at = newestLocal.created_at;
                  }
                }
              }
            }
          }
        } catch {
          // ignore
        }
      });

      if (isFsSession) {
        apiConvsCacheRef.current = serverConvs;
        hydrateAndApplyConversations(
          mergeFsAndApiConversations(fsConvsCacheRef.current, apiConvsCacheRef.current)
        );
        return;
      }

      hydrateAndApplyConversations(serverConvs);
    } catch (err: any) {
      console.warn('Error fetching conversations:', err.message);
    } finally {
      if (!isFsSession) {
        setLoading(false);
      }
    }
  }, [currentUserId, hydrateAndApplyConversations, mergeFsAndApiConversations]);

  useEffect(() => {
    if (!currentUserId) return;

    knownLastMsgIdsRef.current = {};
    initialSyncDoneRef.current = false;

    if (isFirebaseSessionActive(currentUserId)) {
      const inboxQuery = query(
        collection(db, 'users', currentUserId, 'inbox'),
        orderBy('updatedAt', 'desc'),
        limit(60)
      );

      const unsub = onSnapshot(
        inboxQuery,
        async (snap) => {
          try {
            const inboxEntries: { id: string; data: Record<string, any> }[] = [];
            snap.forEach((docSnap) => {
              const d = docSnap.data();
              if (d?.type !== 'group' && !docSnap.id.startsWith('grp_')) {
                inboxEntries.push({ id: docSnap.id, data: d });
              }
            });

            const convDocs: Record<string, Record<string, any> | null> = {};
            const lastMessageMetaMap: Record<
              string,
              { isRead?: boolean; expiresAt?: string | null; mediaType?: string | null }
            > = {};
            const neededProfileIds = new Set<string>();

            await Promise.all(
              inboxEntries.map(async ({ id, data }) => {
                if (data.otherMemberId) neededProfileIds.add(data.otherMemberId);
                try {
                  const [cSnap, lmSnap] = await Promise.all([
                    getDoc(doc(db, 'conversations', id)),
                    data.lastMessageId
                      ? getDoc(doc(db, 'users', currentUserId, 'inbox', id, 'messages', data.lastMessageId)).catch(() => null)
                      : Promise.resolve(null),
                  ]);
                  if (cSnap.exists()) {
                    const cData = cSnap.data();
                    convDocs[id] = cData;
                    Object.keys(cData.memberRoles || {}).forEach((uid) => neededProfileIds.add(uid));
                  } else {
                    convDocs[id] = null;
                  }
                  if (lmSnap && lmSnap.exists()) {
                    const lmData = lmSnap.data();
                    lastMessageMetaMap[id] = {
                      isRead: Boolean(lmData?.isRead),
                      expiresAt: lmData?.expiresAt || null,
                      mediaType: lmData?.mediaType || null,
                    };
                  }
                } catch {
                  convDocs[id] = null;
                }
              })
            );

            // Hydrate any uncached participant profiles
            const missingIds = Array.from(neededProfileIds).filter((uid) => !profileCacheRef.current[uid]);
            if (missingIds.length > 0) {
              const fetched = await fetchMultiplePublicProfilesFs(missingIds);
              Object.assign(profileCacheRef.current, fetched);
            }

            const builtConvs: Conversation[] = inboxEntries
              .filter(({ id }) => convDocs[id]?.type !== 'group')
              .map(({ id, data }) =>
                buildConversationFromDocs(
                  id,
                  data,
                  convDocs[id],
                  profileCacheRef.current,
                  lastMessageMetaMap[id]
                )
              );

            fsConvsCacheRef.current = builtConvs;
            hydrateAndApplyConversations(
              mergeFsAndApiConversations(builtConvs, apiConvsCacheRef.current)
            );
          } finally {
            setLoading(false);
          }
        },
        (err) => {
          if (!auth.currentUser) return;
          handleFirestoreError(err, OperationType.LIST, `users/${currentUserId}/inbox`);
        }
      );

      // Listen for local optimistic events (like sent messages or call logs inserted while chat open)
      const handleLocalConvMessage = (e: any) => {
        const detail = e.detail;
        if (!detail?.conversationId || !detail?.message) return;
        const newMsg = detail.message as Message;
        const convId = detail.conversationId || newMsg.conversation_id;
        unrecordDeletedConvId(currentUserId, convId);
        updateConversationsState((prev) => {
          const exists = prev.some((c) => c.id === convId);
          if (exists) {
            return prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    updated_at: newMsg.created_at,
                    last_message: newMsg,
                  }
                : c
            );
          }
          if (detail.conversation) {
            return cleanAndDeduplicateConversations(
              [{ ...detail.conversation, last_message: newMsg, updated_at: newMsg.created_at }, ...prev],
              currentUserId
            );
          }
          if (detail.receiverProfile || detail.receiverId) {
            const synthesized: Conversation = {
              id: convId,
              type: 'direct',
              created_at: newMsg.created_at,
              updated_at: newMsg.created_at,
              other_member: detail.receiverProfile || {
                id: detail.receiverId,
                username: 'user',
                display_name: 'User',
                avatar_url: null,
                bio: null,
                is_online: false,
                last_seen: newMsg.created_at,
                created_at: newMsg.created_at,
                updated_at: newMsg.created_at,
              },
              last_message: newMsg,
              unread_count: 0,
            };
            return cleanAndDeduplicateConversations([synthesized, ...prev], currentUserId);
          }
          return prev;
        });
      };
      window.addEventListener('liveconnect_conversation_message', handleLocalConvMessage);

      const handleLocalConvCreated = (e: any) => {
        const detail = e.detail;
        const conv = detail?.conversation as Conversation | undefined;
        const convId = detail?.conversationId || conv?.id;
        if (!convId && !detail?.targetUserId) return;
        const resolvedId = convId || getDeterministicDirectConvId(currentUserId, detail.targetUserId);
        unrecordDeletedConvId(currentUserId, resolvedId);
        const nowIso = new Date().toISOString();
        const convToAdd: Conversation = conv || {
          id: resolvedId,
          type: 'direct',
          created_at: nowIso,
          updated_at: nowIso,
          other_member: detail.targetProfile || {
            id: detail.targetUserId,
            username: 'user',
            display_name: 'User',
            avatar_url: null,
            bio: null,
            is_online: false,
            last_seen: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
          },
          unread_count: 0,
          member_ids: [currentUserId, detail.targetUserId].filter(Boolean),
        };
        updateConversationsState((prev) =>
          cleanAndDeduplicateConversations([convToAdd, ...prev], currentUserId)
        );
      };
      window.addEventListener('liveconnect_conversation_created', handleLocalConvCreated);

      const handleLocalReadSync = (e: any) => {
        const detail = e.detail;
        if (!detail?.conversationId || !Array.isArray(detail?.messageIds)) return;
        const readSet = new Set<string>(detail.messageIds);
        updateConversationsState((prev) =>
          prev.map((c) =>
            c.id === detail.conversationId && c.last_message && readSet.has(c.last_message.id) && !c.last_message.is_read
              ? { ...c, last_message: { ...c.last_message, is_read: true } }
              : c
          )
        );
      };
      window.addEventListener('liveconnect_messages_read_sync', handleLocalReadSync);

      const handleLocalConvPinned = (e: any) => {
        const detail = e.detail;
        if (!detail?.conversationId) return;
        const nextPinnedId: string | null = detail.pinnedMessageId || null;
        const nextPinnedMsg: Message | null = detail.pinnedMessage || null;
        updateConversationsState((prev) =>
          prev.map((c) =>
            c.id === detail.conversationId
              ? {
                  ...c,
                  pinned_message_id: nextPinnedId,
                  pinned_message: nextPinnedMsg,
                }
              : c
          )
        );
      };
      window.addEventListener('liveconnect_conversation_pinned', handleLocalConvPinned);

      const handleLocalConvCleared = (e: any) => {
        const ids: string[] = Array.isArray(e?.detail?.conversationIds)
          ? e.detail.conversationIds
          : e?.detail?.conversationId
          ? [e.detail.conversationId]
          : [];
        const clearedAtIso: string = e?.detail?.clearedAt || new Date().toISOString();
        if (!ids.length) return;
        const idSet = new Set(ids);
        updateConversationsState((prev) =>
          prev.map((c) =>
            idSet.has(c.id)
              ? { ...c, last_message: undefined, unread_count: 0, cleared_at: clearedAtIso }
              : c
          )
        );
      };
      window.addEventListener('liveconnect_conversation_cleared', handleLocalConvCleared);

      const handleLocalConvTheme = (e: any) => {
        const detail = e?.detail;
        if (!detail?.conversationId || typeof detail?.themeId !== 'string') return;
        updateConversationsState((prev) =>
          prev.map((c) =>
            c.id === detail.conversationId ? { ...c, theme_id: detail.themeId } : c
          )
        );
      };
      window.addEventListener('liveconnect_conversation_theme', handleLocalConvTheme);

      const handleConvUnlocked = (e: any) => {
        const detail = e?.detail;
        if (detail?.conversationId) {
          unrecordDeletedConvId(currentUserId, detail.conversationId);
        }
      };
      window.addEventListener('liveconnect:conversation-unlocked', handleConvUnlocked);

      const handleFriendAcceptedSync = () => {
        void fetchConversations();
      };
      window.addEventListener('liveconnect:friend-accepted', handleFriendAcceptedSync);

      void fetchConversations();
      const hybridConvPoll = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void fetchConversations();
      }, 12000);

      return () => {
        unsub();
        clearInterval(hybridConvPoll);
        window.removeEventListener('liveconnect_conversation_message', handleLocalConvMessage);
        window.removeEventListener('liveconnect_conversation_created', handleLocalConvCreated);
        window.removeEventListener('liveconnect_messages_read_sync', handleLocalReadSync);
        window.removeEventListener('liveconnect_conversation_pinned', handleLocalConvPinned);
        window.removeEventListener('liveconnect_conversation_cleared', handleLocalConvCleared);
        window.removeEventListener('liveconnect_conversation_theme', handleLocalConvTheme);
        window.removeEventListener('liveconnect:conversation-unlocked', handleConvUnlocked);
        window.removeEventListener('liveconnect:friend-accepted', handleFriendAcceptedSync);
      };
    }

    fetchConversations();

    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel('liveconnect_messages_sync');
      msgBusRef.current = bus;
      bus.onmessage = (event) => {
        const data = event.data;
        if (!data) return;
        if (data.type === 'new_message' && data.message) {
          const newMsg = data.message as Message;
          const isFromOther = newMsg.sender_id !== currentUserId;
          const isViewing =
            typeof document !== 'undefined' &&
            !document.hidden &&
            activeTabRef.current === 'messages' &&
            activeConvIdRef.current === newMsg.conversation_id;

          if (isViewing) {
            markConversationAsRead(newMsg.conversation_id);
          }

          updateConversationsState((prev) => {
            const exists = prev.some((c) => c.id === newMsg.conversation_id);
            if (!exists) {
              fetchConversations();
              if (data.conversation) {
                return cleanAndDeduplicateConversations(
                  [{ ...data.conversation, last_message: newMsg, updated_at: newMsg.created_at }, ...prev],
                  currentUserId
                );
              }
              return prev;
            }
            return sortConversations(
              prev.map((c) =>
                c.id === newMsg.conversation_id
                  ? {
                      ...c,
                      updated_at: newMsg.created_at,
                      last_message: newMsg,
                      unread_count:
                        isViewing || newMsg.media_type === 'system'
                          ? isViewing
                            ? 0
                            : c.unread_count || 0
                          : isFromOther
                          ? (c.unread_count || 0) + 1
                          : c.unread_count || 0,
                    }
                  : c
              )
            );
          });
        } else if (data.type === 'message_pinned' && data.conversationId) {
          updateConversationsState((prev) =>
            prev.map((c) =>
              c.id === data.conversationId
                ? {
                    ...c,
                    pinned_message_id: data.pinnedMessageId || null,
                    pinned_message: data.pinnedMessage || null,
                  }
                : c
            )
          );
        } else if (
          data.type === 'theme_updated' &&
          data.conversationId &&
          typeof data.themeId === 'string'
        ) {
          updateConversationsState((prev) =>
            prev.map((c) =>
              c.id === data.conversationId ? { ...c, theme_id: data.themeId } : c
            )
          );
        } else {
          fetchConversations();
        }
      };
    }

    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchConversations();
    }, 3500);

    const handleLocalConvMessage = (e: any) => {
      const detail = e.detail;
      if (!detail?.conversationId || !detail?.message) return;
      const newMsg = detail.message as Message;
      const convId = detail.conversationId || newMsg.conversation_id;
      unrecordDeletedConvId(currentUserId, convId);
      const isFromOther = newMsg.sender_id !== currentUserId;
      const isViewing =
        typeof document !== 'undefined' &&
        !document.hidden &&
        activeTabRef.current === 'messages' &&
        activeConvIdRef.current === convId;

      updateConversationsState((prev) => {
        const exists = prev.some((c) => c.id === convId);
        if (!exists) {
          fetchConversations();
          if (detail.conversation) {
            return cleanAndDeduplicateConversations(
              [{ ...detail.conversation, last_message: newMsg, updated_at: newMsg.created_at }, ...prev],
              currentUserId
            );
          }
          if (detail.receiverProfile || detail.receiverId) {
            const synthesized: Conversation = {
              id: convId,
              type: 'direct',
              created_at: newMsg.created_at,
              updated_at: newMsg.created_at,
              other_member: detail.receiverProfile || {
                id: detail.receiverId,
                username: 'user',
                display_name: 'User',
                avatar_url: null,
                bio: null,
                is_online: false,
                last_seen: newMsg.created_at,
                created_at: newMsg.created_at,
                updated_at: newMsg.created_at,
              },
              last_message: newMsg,
              unread_count: isViewing ? 0 : isFromOther ? 1 : 0,
            };
            return cleanAndDeduplicateConversations([synthesized, ...prev], currentUserId);
          }
          return prev;
        }
        return sortConversations(
          prev.map((c) => {
            if (c.id === convId) {
              return {
                ...c,
                updated_at: newMsg.created_at,
                last_message: newMsg,
                unread_count:
                  isViewing || newMsg.media_type === 'system'
                    ? isViewing
                      ? 0
                      : c.unread_count || 0
                    : isFromOther
                    ? (c.unread_count || 0) + 1
                    : c.unread_count || 0,
              };
            }
            return c;
          })
        );
      });
    };

    const handleLocalConvCreated = (e: any) => {
      const detail = e.detail;
      const conv = detail?.conversation as Conversation | undefined;
      const convId = detail?.conversationId || conv?.id;
      if (!convId && !detail?.targetUserId) return;
      const resolvedId = convId || getDeterministicDirectConvId(currentUserId, detail.targetUserId);
      unrecordDeletedConvId(currentUserId, resolvedId);
      const nowIso = new Date().toISOString();
      const convToAdd: Conversation = conv || {
        id: resolvedId,
        type: 'direct',
        created_at: nowIso,
        updated_at: nowIso,
        other_member: detail.targetProfile || {
          id: detail.targetUserId,
          username: 'user',
          display_name: 'User',
          avatar_url: null,
          bio: null,
          is_online: false,
          last_seen: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
        },
        unread_count: 0,
        member_ids: [currentUserId, detail.targetUserId].filter(Boolean),
      };
      updateConversationsState((prev) =>
        cleanAndDeduplicateConversations([convToAdd, ...prev], currentUserId)
      );
      fetchConversations();
    };

    const handleLocalConvPinned = (e: any) => {
      const detail = e.detail;
      if (!detail?.conversationId) return;
      const nextPinnedId: string | null = detail.pinnedMessageId || null;
      const nextPinnedMsg: Message | null = detail.pinnedMessage || null;
      updateConversationsState((prev) =>
        prev.map((c) =>
          c.id === detail.conversationId
            ? {
                ...c,
                pinned_message_id: nextPinnedId,
                pinned_message: nextPinnedMsg,
              }
            : c
        )
      );
    };

    const handleLocalConvCleared = (e: any) => {
      const ids: string[] = Array.isArray(e?.detail?.conversationIds)
        ? e.detail.conversationIds
        : e?.detail?.conversationId
        ? [e.detail.conversationId]
        : [];
      const clearedAtIso: string = e?.detail?.clearedAt || new Date().toISOString();
      if (!ids.length) return;
      const idSet = new Set(ids);
      updateConversationsState((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? { ...c, last_message: undefined, unread_count: 0, cleared_at: clearedAtIso }
            : c
        )
      );
    };

    const handleConvUnlockedRest = (e: any) => {
      const detail = e?.detail;
      if (detail?.conversationId) {
        unrecordDeletedConvId(currentUserId, detail.conversationId);
      }
      void fetchConversations();
    };

    window.addEventListener('liveconnect_conversation_message', handleLocalConvMessage);
    window.addEventListener('liveconnect_conversation_created', handleLocalConvCreated);
    window.addEventListener('liveconnect_conversation_pinned', handleLocalConvPinned);
    window.addEventListener('liveconnect_conversation_cleared', handleLocalConvCleared);
    window.addEventListener('liveconnect:conversation-unlocked', handleConvUnlockedRest);

    return () => {
      window.removeEventListener('liveconnect_conversation_message', handleLocalConvMessage);
      window.removeEventListener('liveconnect_conversation_created', handleLocalConvCreated);
      window.removeEventListener('liveconnect_conversation_pinned', handleLocalConvPinned);
      window.removeEventListener('liveconnect_conversation_cleared', handleLocalConvCleared);
      window.removeEventListener('liveconnect:conversation-unlocked', handleConvUnlockedRest);
      clearInterval(pollInterval);
      if (msgBusRef.current) {
        msgBusRef.current.close();
        msgBusRef.current = null;
      }
    };
  }, [currentUserId, fetchConversations, hydrateAndApplyConversations, updateConversationsState, markConversationAsRead]);

  // Search users by ID, username, or display_name
  const searchUsers = useCallback(
    async (queryText: string): Promise<Profile[]> => {
      const cleanQuery = queryText.trim().replace(/^@/, '');
      if (!currentUserId || !cleanQuery) return [];

      if (isFirebaseSessionActive(currentUserId)) {
        try {
          return await searchPublicProfilesFs(cleanQuery, currentUserId);
        } catch (err: any) {
          console.warn('Firestore user search error:', err?.message);
          return [];
        }
      }

      try {
        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/users/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ query: cleanQuery, userId: currentUserId }),
        });
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data.users) ? (data.users as Profile[]) : [];
      } catch (err: any) {
        console.warn('User search error:', err.message);
        return [];
      }
    },
    [currentUserId]
  );

  // Start or open a direct conversation with target user
  const startConversation = async (targetUserId: string, targetProfileData?: Profile): Promise<string | null> => {
    if (!currentUserId || !targetUserId) return null;
    const isSelfChat = targetUserId === currentUserId;

    try {
      const newConvId = isSelfChat
        ? getDeterministicDirectConvId(currentUserId, currentUserId)
        : getDeterministicDirectConvId(currentUserId, targetUserId);

      unrecordDeletedConvId(currentUserId, newConvId);

      if (isFirebaseSessionActive(currentUserId)) {
        const resolvedTargetProf = isSelfChat
          ? currentUserProfile || (await fetchPublicProfileFs(currentUserId))
          : targetProfileData || (await fetchPublicProfileFs(targetUserId, currentUserId));

        if (!isSelfChat && !resolvedTargetProf) {
          return null;
        }

        const nowIso = new Date().toISOString();
        const targetProf = resolvedTargetProf || {
          id: targetUserId,
          username: isSelfChat ? 'self' : 'user',
          display_name: isSelfChat ? 'Note to Self (You)' : 'User',
          avatar_url: null,
          bio: null,
          is_online: true,
          last_seen: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
        };

        const myProf =
          currentUserProfile ||
          (await fetchPublicProfileFs(currentUserId)) || {
            id: currentUserId,
            username: 'user',
            display_name: 'User',
            avatar_url: null,
            bio: null,
            is_online: true,
            last_seen: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
          };

        const existingInList = convRef.current.find((c) => c.id === newConvId);
        const optimisticConv: Conversation = {
          id: newConvId,
          type: 'direct',
          created_at: nowIso,
          updated_at: nowIso,
          other_member: targetProf,
          unread_count: 0,
          member_ids: isSelfChat ? [currentUserId] : [currentUserId, targetUserId],
          ...(existingInList?.theme_id ? { theme_id: existingInList.theme_id } : {}),
          ...(existingInList?.disappearing_seconds !== undefined
            ? { disappearing_seconds: existingInList.disappearing_seconds }
            : {}),
          ...(existingInList?.pinned_message_id !== undefined
            ? { pinned_message_id: existingInList.pinned_message_id }
            : {}),
        };

        updateConversationsState((prev) =>
          cleanAndDeduplicateConversations([optimisticConv, ...prev], currentUserId)
        );
        setActiveConversationId(newConvId);

        const conv = await createOrGetDirectConversationFs(newConvId, myProf, targetProf);
        updateConversationsState((prev) =>
          cleanAndDeduplicateConversations([conv, ...prev], currentUserId)
        );
        setActiveConversationId(newConvId);
        return newConvId;
      }

      let targetProfile = targetProfileData;
      const authHeaders = await getAuthHeaders();

      if (!targetProfile && !isSelfChat) {
        try {
          const profRes = await fetch(
            `/api/users/profile/${encodeURIComponent(targetUserId)}?viewerId=${encodeURIComponent(currentUserId)}`,
            { headers: authHeaders }
          );
          if (profRes.status === 403) {
            return null;
          }
          if (profRes.ok) {
            const profJson = await profRes.json();
            if (profJson?.profile) {
              targetProfile = profJson.profile as Profile;
            }
          }
        } catch {
          // ignore and let create-or-get resolve
        }
      }

      const nowIso = new Date().toISOString();
      const optimisticConv: Conversation = {
        id: newConvId,
        type: 'direct',
        created_at: nowIso,
        updated_at: nowIso,
        other_member:
          targetProfile ||
          (isSelfChat && currentUserProfile ? currentUserProfile : undefined) || {
            id: targetUserId,
            username: isSelfChat ? 'self' : 'user',
            display_name: isSelfChat ? 'Note to Self (You)' : 'User',
            avatar_url: null,
            bio: null,
            is_online: true,
            last_seen: nowIso,
            created_at: nowIso,
            updated_at: nowIso,
          },
        last_message: undefined,
        unread_count: 0,
      };

      updateConversationsState((prev) => [
        optimisticConv,
        ...prev.filter((c) => c.id !== newConvId && c.other_member?.id !== targetUserId),
      ]);
      setActiveConversationId(newConvId);

      const res = await fetch('/api/conversations/create-or-get', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          userId: currentUserId,
          targetUserId,
          userProfile: currentUserProfile || undefined,
          targetProfile,
        }),
      }).catch(() => null);

      if (res && (res.status === 403 || res.status === 404)) {
        updateConversationsState((prev) => prev.filter((c) => c.id !== newConvId));
        if (activeConvIdRef.current === newConvId) {
          setActiveConversationId(null);
        }
        return null;
      }

      if (res && res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.conversation) {
          const resolvedId = data.conversation.id || newConvId;
          unrecordDeletedConvId(currentUserId, resolvedId);
          updateConversationsState((prev) =>
            cleanAndDeduplicateConversations([data.conversation, ...prev], currentUserId)
          );
          setActiveConversationId(resolvedId);
          return resolvedId;
        }
      }

      setTimeout(() => {
        fetchConversations();
      }, 300);

      return newConvId;
    } catch (err: any) {
      console.error('Error starting conversation:', err.message);
      return null;
    }
  };

  useEffect(() => {
    if (activeConversationId && activeTab === 'messages') {
      if (typeof document === 'undefined' || !document.hidden) {
        markConversationAsRead(activeConversationId);
      }
    }
  }, [activeConversationId, activeTab, markConversationAsRead]);

  useEffect(() => {
    const handleFocus = () => {
      if (
        document.visibilityState === 'visible' &&
        activeConvIdRef.current &&
        activeTabRef.current === 'messages'
      ) {
        markConversationAsRead(activeConvIdRef.current);
      }
    };
    document.addEventListener('visibilitychange', handleFocus);
    window.addEventListener('focus', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleFocus);
      window.removeEventListener('focus', handleFocus);
    };
  }, [markConversationAsRead]);

  // Delete conversation completely
  const deleteConversation = async (conversationId: string): Promise<boolean> => {
    if (!conversationId) return false;

    const targetConv = conversations.find((c) => c.id === conversationId);
    const otherMemberId = targetConv?.other_member?.id;
    const canonicalId =
      currentUserId && otherMemberId ? getDeterministicDirectConvId(currentUserId, otherMemberId) : null;

    try {
      recordDeletedConvId(currentUserId, conversationId);
      if (canonicalId) recordDeletedConvId(currentUserId, canonicalId);

      updateConversationsState((prev) =>
        prev.filter(
          (c) =>
            c.id !== conversationId &&
            (!canonicalId || c.id !== canonicalId) &&
            (!otherMemberId || c.other_member?.id !== otherMemberId)
        )
      );
      if (activeConversationId === conversationId || activeConversationId === canonicalId) {
        setActiveConversationId(null);
        if (typeof window !== 'undefined' && currentUserId) {
          localStorage.removeItem(`liveconnect_active_conv_${currentUserId}`);
        }
      }
      if (typeof window !== 'undefined') {
        localStorage.removeItem(`liveconnect_msgs_${conversationId}`);
        localStorage.removeItem(`liveconnect_deleted_ids_${conversationId}`);
        if (canonicalId) {
          localStorage.removeItem(`liveconnect_msgs_${canonicalId}`);
          localStorage.removeItem(`liveconnect_deleted_ids_${canonicalId}`);
        }
      }

      if (isFirebaseSessionActive(currentUserId) && currentUserId) {
        await deleteDoc(doc(db, 'users', currentUserId, 'inbox', conversationId)).catch(() => {});
        if (canonicalId && canonicalId !== conversationId) {
          await deleteDoc(doc(db, 'users', currentUserId, 'inbox', canonicalId)).catch(() => {});
        }
        return true;
      }

      const authHeaders = await getAuthHeaders().catch(() => ({}));
      await fetch('/api/conversations/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ conversationId, userId: currentUserId }),
      }).catch(() => {});

      if (canonicalId && canonicalId !== conversationId) {
        await fetch('/api/conversations/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ conversationId: canonicalId, userId: currentUserId }),
        }).catch(() => {});
      }

      return true;
    } catch (err: any) {
      console.error('Error deleting conversation:', err.message);
      return false;
    }
  };

  const pinConversations = useCallback(
    async (
      conversationIds: string[],
      pinned: boolean
    ): Promise<{ ok: boolean; pinnedIds: string[]; skippedCount: number; maxReached: boolean; message?: string }> => {
      if (!currentUserId || conversationIds.length === 0) {
        return { ok: false, pinnedIds: [], skippedCount: 0, maxReached: false };
      }

      const uniqueIds = Array.from(new Set(conversationIds.filter(Boolean)));
      const currentList = convRef.current;
      const otherUserIds: Record<string, string> = {};
      uniqueIds.forEach((id) => {
        const c = currentList.find((x) => x.id === id);
        if (c?.other_member?.id) otherUserIds[id] = c.other_member.id;
      });

      let targetPinUpdates: Array<{ id: string; isPinned: boolean; pinnedAt: string | null }> = [];
      let skippedCount = 0;

      if (!pinned) {
        targetPinUpdates = uniqueIds.map((id) => ({ id, isPinned: false, pinnedAt: null }));
      } else {
        let currentPinnedCount = currentList.filter((c) => Boolean(c.is_pinned)).length;
        const baseTime = Date.now();
        uniqueIds.forEach((id, idx) => {
          const existing = currentList.find((c) => c.id === id);
          if (existing?.is_pinned) {
            targetPinUpdates.push({ id, isPinned: true, pinnedAt: existing.pinned_at || new Date(baseTime + idx).toISOString() });
            return;
          }
          if (currentPinnedCount >= MAX_PINNED_CHATS) {
            skippedCount++;
            return;
          }
          currentPinnedCount++;
          targetPinUpdates.push({ id, isPinned: true, pinnedAt: new Date(baseTime + idx).toISOString() });
        });

        if (targetPinUpdates.length === 0 && skippedCount > 0) {
          return {
            ok: false,
            pinnedIds: [],
            skippedCount,
            maxReached: true,
            message: 'You can pin up to 3 chats',
          };
        }
      }

      const prevSnapshot = currentList;
      const updateMap = new Map(targetPinUpdates.map((u) => [u.id, u]));
      updateConversationsState((prev) =>
        sortConversations(
          prev.map((c) => {
            const u = updateMap.get(c.id);
            return u ? { ...c, is_pinned: u.isPinned, pinned_at: u.pinnedAt } : c;
          })
        )
      );

      try {
        const authHeaders = await getAuthHeaders();
        const isSingle = uniqueIds.length === 1;
        const endpoint = isSingle ? '/api/conversations/pin-chat' : '/api/conversations/batch/pin';
        const payload = isSingle
          ? { conversationId: uniqueIds[0], pinned, otherUserId: otherUserIds[uniqueIds[0]] }
          : { conversationIds: uniqueIds, pinned, otherUserIds };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify(payload),
        }).catch(() => null);

        if (res && res.status === 400) {
          const errJson = await res.json().catch(() => ({}));
          if (errJson?.code === 'MAX_PINNED_REACHED') {
            updateConversationsState(prevSnapshot);
            return {
              ok: false,
              pinnedIds: [],
              skippedCount: uniqueIds.length,
              maxReached: true,
              message: errJson.error || 'You can pin up to 3 chats',
            };
          }
        }

        if (isFirebaseSessionActive(currentUserId)) {
          await updateInboxPinBatchFs(currentUserId, targetPinUpdates).catch(() => {});
        }

        const pinnedIds = targetPinUpdates.filter((u) => u.isPinned).map((u) => u.id);
        return {
          ok: true,
          pinnedIds,
          skippedCount,
          maxReached: skippedCount > 0,
        };
      } catch (err: any) {
        console.error('Error pinning conversations:', err?.message);
        updateConversationsState(prevSnapshot);
        return { ok: false, pinnedIds: [], skippedCount: 0, maxReached: false };
      }
    },
    [currentUserId, updateConversationsState]
  );

  const muteConversations = useCallback(
    async (conversationIds: string[], duration: ConversationMuteDuration): Promise<boolean> => {
      if (!currentUserId || conversationIds.length === 0) return false;
      const uniqueIds = Array.from(new Set(conversationIds.filter(Boolean)));
      const currentList = convRef.current;
      const otherUserIds: Record<string, string> = {};
      uniqueIds.forEach((id) => {
        const c = currentList.find((x) => x.id === id);
        if (c?.other_member?.id) otherUserIds[id] = c.other_member.id;
      });

      const { isMutedAlways, mutedUntil } = computeConvMuteValuesClient(duration);
      const isMuted = isMutedAlways || Boolean(mutedUntil);
      const idSet = new Set(uniqueIds);

      updateConversationsState((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? { ...c, is_muted_always: isMutedAlways, muted_until: mutedUntil, is_muted: isMuted }
            : c
        )
      );

      try {
        const authHeaders = await getAuthHeaders();
        const isSingle = uniqueIds.length === 1;
        const endpoint = isSingle ? '/api/conversations/mute' : '/api/conversations/batch/mute';
        const payload = isSingle
          ? { conversationId: uniqueIds[0], duration, otherUserId: otherUserIds[uniqueIds[0]] }
          : { conversationIds: uniqueIds, duration, otherUserIds };

        await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify(payload),
        }).catch(() => {});

        if (isFirebaseSessionActive(currentUserId)) {
          await updateInboxMuteBatchFs(currentUserId, uniqueIds, isMutedAlways, mutedUntil).catch(() => {});
        }
        return true;
      } catch (err: any) {
        console.error('Error muting conversations:', err?.message);
        return false;
      }
    },
    [currentUserId, updateConversationsState]
  );

  const clearConversations = useCallback(
    async (conversationIds: string[]): Promise<boolean> => {
      if (!currentUserId || conversationIds.length === 0) return false;
      const uniqueIds = Array.from(new Set(conversationIds.filter(Boolean)));
      const currentList = convRef.current;
      const otherUserIds: Record<string, string> = {};
      const allCacheIds: string[] = [];

      let latestTs = Date.now();
      uniqueIds.forEach((id) => {
        allCacheIds.push(id);
        const c = currentList.find((x) => x.id === id);
        if (c?.other_member?.id) {
          otherUserIds[id] = c.other_member.id;
          allCacheIds.push(getDeterministicDirectConvId(currentUserId, c.other_member.id));
        }
        if (Array.isArray((c as any)?.alias_ids)) {
          (c as any).alias_ids.forEach((aid: string) => {
            if (aid) allCacheIds.push(aid);
          });
        }
        if (c?.last_message?.created_at) {
          const lmMs = new Date(c.last_message.created_at).getTime();
          if (Number.isFinite(lmMs) && lmMs >= latestTs) latestTs = lmMs + 1;
        }
      });

      const clearedAtIso = new Date(latestTs).toISOString();
      const idSet = new Set(uniqueIds);

      if (typeof window !== 'undefined') {
        Array.from(new Set(allCacheIds)).forEach((cid) => {
          try {
            localStorage.setItem(`liveconnect_cleared_at_${cid}`, clearedAtIso);
            localStorage.removeItem(`liveconnect_msgs_${cid}`);
          } catch {}
        });
        window.dispatchEvent(
          new CustomEvent('liveconnect_conversation_cleared', {
            detail: { conversationIds: Array.from(new Set(allCacheIds)), clearedAt: clearedAtIso },
          })
        );
      }

      updateConversationsState((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? { ...c, last_message: undefined, unread_count: 0, cleared_at: clearedAtIso }
            : c
        )
      );

      try {
        const authHeaders = await getAuthHeaders();
        const isSingle = uniqueIds.length === 1;
        const endpoint = isSingle ? '/api/conversations/clear' : '/api/conversations/batch/clear';
        const payload = isSingle
          ? { conversationId: uniqueIds[0], otherUserId: otherUserIds[uniqueIds[0]] }
          : { conversationIds: uniqueIds, otherUserIds };

        await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify(payload),
        }).catch(() => {});

        if (isFirebaseSessionActive(currentUserId)) {
          await clearUserInboxBatchFs(currentUserId, uniqueIds, clearedAtIso).catch(() => {});
        }
        return true;
      } catch (err: any) {
        console.error('Error clearing conversations:', err?.message);
        return false;
      }
    },
    [currentUserId, updateConversationsState]
  );

  const batchDeleteConversations = useCallback(
    async (conversationIds: string[]): Promise<boolean> => {
      if (!currentUserId || conversationIds.length === 0) return false;
      const uniqueIds = Array.from(new Set(conversationIds.filter(Boolean)));
      const currentList = convRef.current;
      const idsToDelete = new Set<string>(uniqueIds);

      uniqueIds.forEach((id) => {
        recordDeletedConvId(currentUserId, id);
        const c = currentList.find((x) => x.id === id);
        if (c?.other_member?.id) {
          const canonical = getDeterministicDirectConvId(currentUserId, c.other_member.id);
          recordDeletedConvId(currentUserId, canonical);
          idsToDelete.add(canonical);
        }
        if (Array.isArray((c as any)?.alias_ids)) {
          (c as any).alias_ids.forEach((aid: string) => {
            if (aid) {
              recordDeletedConvId(currentUserId, aid);
              idsToDelete.add(aid);
            }
          });
        }
      });

      updateConversationsState((prev) => prev.filter((c) => !idsToDelete.has(c.id)));
      if (activeConvIdRef.current && idsToDelete.has(activeConvIdRef.current)) {
        setActiveConversationId(null);
        if (typeof window !== 'undefined') {
          localStorage.removeItem(`liveconnect_active_conv_${currentUserId}`);
        }
      }

      if (typeof window !== 'undefined') {
        idsToDelete.forEach((cid) => {
          localStorage.removeItem(`liveconnect_msgs_${cid}`);
          localStorage.removeItem(`liveconnect_deleted_ids_${cid}`);
        });
      }

      try {
        const authHeaders = await getAuthHeaders();
        await fetch('/api/conversations/batch/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ conversationIds: Array.from(idsToDelete) }),
        }).catch(() => {});

        if (isFirebaseSessionActive(currentUserId)) {
          await deleteUserInboxBatchFs(currentUserId, Array.from(idsToDelete)).catch(() => {});
        }
        return true;
      } catch (err: any) {
        console.error('Error batch deleting conversations:', err?.message);
        return false;
      }
    },
    [currentUserId, updateConversationsState]
  );

  const activeConversation = conversations.find((c) => c.id === activeConversationId) || null;

  const updateConversation = useCallback(
    (updatedConv: Conversation) => {
      if (!updatedConv || !updatedConv.id) return;
      updateConversationsState((prev) => {
        const idx = prev.findIndex((c) => c.id === updatedConv.id);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = { ...next[idx], ...updatedConv };
          return sortConversations(next);
        }
        return sortConversations([updatedConv, ...prev]);
      });
    },
    [updateConversationsState]
  );

  const setDisappearingMessages = useCallback(
    async (
      conversationId: string,
      seconds: number,
      senderProfile?: Profile | null
    ): Promise<{ ok: boolean; systemMessage?: Message }> => {
      if (!currentUserId || !conversationId) return { ok: false };
      const targetConv = convRef.current.find((c) => c.id === conversationId);
      const prevSeconds = targetConv?.disappearing_seconds ?? 0;

      updateConversationsState((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, disappearing_seconds: seconds } : c))
      );

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          const fallbackSender: Profile = senderProfile || {
            id: currentUserId,
            username: 'user',
            display_name: 'User',
            avatar_url: null,
            bio: null,
            is_online: true,
            last_seen: new Date().toISOString(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          const sysMsg = await setDisappearingMessagesFs({
            conversationId,
            senderProfile: fallbackSender,
            receiverProfile: targetConv?.other_member,
            seconds,
          });
          return { ok: true, systemMessage: sysMsg };
        }

        const authHeaders = await getAuthHeaders();
        const res = await fetch('/api/conversations/disappearing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            conversationId,
            seconds,
            otherUserId: targetConv?.other_member?.id,
          }),
        });
        if (!res.ok) {
          throw new Error('Failed to update disappearing messages');
        }
        const data = await res.json().catch(() => null);
        if (data?.systemMessage) {
          msgBusRef.current?.postMessage({
            type: 'new_message',
            conversationId,
            message: data.systemMessage,
          });
        }
        return { ok: true, systemMessage: data?.systemMessage };
      } catch (err: any) {
        console.error('Error setting disappearing messages:', err?.message);
        updateConversationsState((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, disappearing_seconds: prevSeconds } : c))
        );
        return { ok: false };
      }
    },
    [currentUserId, updateConversationsState]
  );

  const setChatTheme = useCallback(
    async (
      conversationId: string,
      themeId: string,
      senderProfile?: Profile | null
    ): Promise<boolean> => {
      if (!currentUserId || !conversationId) return false;
      const targetConv = convRef.current.find((c) => c.id === conversationId);
      const prevTheme = targetConv?.theme_id || 'default';

      updateConversationsState((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, theme_id: themeId } : c))
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('liveconnect_conversation_theme', {
            detail: { conversationId, themeId },
          })
        );
      }

      try {
        if (isFirebaseSessionActive(currentUserId)) {
          const resolvedSender: Profile = senderProfile ||
            currentUserProfile || {
              id: currentUserId,
              username: 'user',
              display_name: 'User',
              avatar_url: null,
              bio: null,
              is_online: true,
              last_seen: new Date().toISOString(),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
          await setChatThemeFs({
            conversationId,
            senderProfile: resolvedSender,
            receiverProfile: targetConv?.other_member,
            themeId,
          });

          // Best-effort sync to SQLite cache without failing Firestore update
          try {
            const authHeaders = await getAuthHeaders();
            if (authHeaders.Authorization) {
              await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/theme`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({
                  themeId,
                  otherUserId: targetConv?.other_member?.id,
                }),
              });
            }
          } catch {}
        } else {
          const authHeaders = await getAuthHeaders();
          const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/theme`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              themeId,
              otherUserId: targetConv?.other_member?.id,
            }),
          });
          if (!res.ok) throw new Error('Failed to update theme');
        }

        msgBusRef.current?.postMessage({
          type: 'theme_updated',
          conversationId,
          themeId,
        });
        return true;
      } catch (err: any) {
        console.error('Error updating chat theme:', err?.message);
        updateConversationsState((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, theme_id: prevTheme } : c))
        );
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('liveconnect_conversation_theme', {
              detail: { conversationId, themeId: prevTheme },
            })
          );
        }
        return false;
      }
    },
    [currentUserId, currentUserProfile, updateConversationsState]
  );

  return {
    conversations,
    loading,
    activeConversationId,
    activeConversation,
    setActiveConversationId,
    fetchConversations,
    searchUsers,
    startConversation,
    deleteConversation,
    pinConversations,
    muteConversations,
    clearConversations,
    batchDeleteConversations,
    setDisappearingMessages,
    setChatTheme,
    markConversationAsRead,
    updateConversation,
  };
}
