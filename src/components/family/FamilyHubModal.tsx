import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart2,
  CalendarDays,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Images,
  ListChecks,
  Loader2,
  Lock,
  MapPin,
  Plus,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import {
  Family,
  FamilyAlbumPhoto,
  FamilyEvent,
  FamilyEventRsvpStatus,
  FamilyMembership,
  FamilyPoll,
  FamilySharedList,
  Profile,
} from '@/src/types';
import {
  addFamilyAlbumPhoto,
  createFamilyEvent,
  createFamilyList,
  createFamilyPoll,
  deleteFamilyAlbumPhoto,
  deleteFamilyEvent,
  deleteFamilyList,
  deleteFamilyPoll,
  listFamilyAlbumPhotos,
  listFamilyEvents,
  listFamilyLists,
  listFamilyPolls,
  rsvpFamilyEvent,
  subscribeFamilyAlbumFs,
  subscribeFamilyEventsFs,
  subscribeFamilyListsFs,
  subscribeFamilyPollsFs,
  toggleCloseFamilyPoll,
  updateFamilyList,
  voteFamilyPoll,
} from '@/src/lib/family/familyService';
import { getFriendlyFamilyError } from '@/src/lib/family/constants';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import {
  compressAlbumImageIfNeeded,
  uploadMediaToCloudinary,
} from '@/src/lib/cloudinaryClient';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';
import { cn } from '@/src/lib/utils';

type HubTab = 'polls' | 'events' | 'lists' | 'album';

interface FamilyHubModalProps {
  isOpen: boolean;
  family: Family | null;
  membership: FamilyMembership | null;
  currentUser: Profile | null;
  onClose: () => void;
}

function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const FamilyHubModal: React.FC<FamilyHubModalProps> = ({
  isOpen,
  family,
  membership,
  currentUser,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<HubTab>('polls');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [polls, setPolls] = useState<FamilyPoll[]>([]);
  const [events, setEvents] = useState<FamilyEvent[]>([]);
  const [lists, setLists] = useState<FamilySharedList[]>([]);
  const [photos, setPhotos] = useState<FamilyAlbumPhoto[]>([]);

  // Poll composer
  const [showPollForm, setShowPollForm] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '']);
  const [pollAllowMultiple, setPollAllowMultiple] = useState(false);
  const [submittingPoll, setSubmittingPoll] = useState(false);

  // Event composer
  const [showEventForm, setShowEventForm] = useState(false);
  const [eventTitle, setEventTitle] = useState('');
  const [eventStartsAt, setEventStartsAt] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [eventDescription, setEventDescription] = useState('');
  const [submittingEvent, setSubmittingEvent] = useState(false);

  // List composer + per-list new item inputs
  const [newListTitle, setNewListTitle] = useState('');
  const [creatingList, setCreatingList] = useState(false);
  const [listItemDrafts, setListItemDrafts] = useState<Record<string, string>>({});

  // Album uploader & lightbox
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [albumCaption, setAlbumCaption] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [previewPhoto, setPreviewPhoto] = useState<FamilyAlbumPhoto | null>(null);

  const isOwnerOrAdmin = membership?.role === 'owner' || membership?.role === 'admin';

  useBackHandler(
    isOpen && !previewPhoto,
    onClose,
    BACK_PRIORITY.MODAL
  );
  useBackHandler(
    Boolean(previewPhoto),
    () => setPreviewPhoto(null),
    BACK_PRIORITY.TOP_OVERLAY
  );

  const showErr = useCallback((err: unknown, fallback: string) => {
    setErrorMsg(getFriendlyFamilyError(err, fallback));
  }, []);

  const loadAllRest = useCallback(async () => {
    if (!family || !currentUser) return;
    setLoading(true);
    try {
      const [p, e, l, a] = await Promise.all([
        listFamilyPolls(currentUser.id, family.id),
        listFamilyEvents(currentUser.id, family.id),
        listFamilyLists(currentUser.id, family.id),
        listFamilyAlbumPhotos(currentUser.id, family.id),
      ]);
      setPolls(p);
      setEvents(e);
      setLists(l);
      setPhotos(a);
    } catch (err) {
      showErr(err, 'Failed to load Family Hub data.');
    } finally {
      setLoading(false);
    }
  }, [family, currentUser, showErr]);

  useEffect(() => {
    if (!isOpen || !family || !currentUser) return;
    setErrorMsg(null);

    if (isFirebaseSessionActive(currentUser.id)) {
      setLoading(true);
      let pending = 4;
      const markReady = () => {
        pending = Math.max(0, pending - 1);
        if (pending === 0) setLoading(false);
      };

      const unsubPolls = subscribeFamilyPollsFs(
        family.id,
        (data) => {
          setPolls(data);
          markReady();
        },
        () => markReady()
      );
      const unsubEvents = subscribeFamilyEventsFs(
        family.id,
        (data) => {
          setEvents(data);
          markReady();
        },
        () => markReady()
      );
      const unsubLists = subscribeFamilyListsFs(
        family.id,
        (data) => {
          setLists(data);
          markReady();
        },
        () => markReady()
      );
      const unsubAlbums = subscribeFamilyAlbumFs(
        family.id,
        (data) => {
          setPhotos(data);
          markReady();
        },
        () => markReady()
      );

      return () => {
        unsubPolls();
        unsubEvents();
        unsubLists();
        unsubAlbums();
      };
    } else {
      void loadAllRest();
      const timer = window.setInterval(() => {
        void loadAllRest();
      }, 15000);
      return () => window.clearInterval(timer);
    }
  }, [isOpen, family, currentUser, loadAllRest]);

  // Reset transient forms when switching families or closing
  useEffect(() => {
    if (!isOpen) {
      setPreviewPhoto(null);
      setErrorMsg(null);
    }
  }, [isOpen, family?.id]);

  // --- Handlers: Polls ---
  const handleCreatePoll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!family || !currentUser || submittingPoll) return;
    setErrorMsg(null);
    setSubmittingPoll(true);
    try {
      const created = await createFamilyPoll(currentUser, family.id, {
        question: pollQuestion,
        options: pollOptions,
        allowMultiple: pollAllowMultiple,
      });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setPolls((prev) => [created, ...prev]);
      }
      setPollQuestion('');
      setPollOptions(['', '']);
      setPollAllowMultiple(false);
      setShowPollForm(false);
    } catch (err) {
      showErr(err, 'Could not create poll.');
    } finally {
      setSubmittingPoll(false);
    }
  };

  const handleVotePoll = async (poll: FamilyPoll, optionId: string) => {
    if (!family || !currentUser || poll.isClosed) return;
    setErrorMsg(null);
    try {
      const votes = await voteFamilyPoll(currentUser.id, family.id, poll, optionId);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setPolls((prev) => prev.map((p) => (p.id === poll.id ? { ...p, votes } : p)));
      }
    } catch (err) {
      showErr(err, 'Could not submit vote.');
    }
  };

  const handleToggleClosePoll = async (poll: FamilyPoll) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    try {
      const nextClosed = !poll.isClosed;
      await toggleCloseFamilyPoll(currentUser.id, family.id, poll.id, nextClosed);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setPolls((prev) => prev.map((p) => (p.id === poll.id ? { ...p, isClosed: nextClosed } : p)));
      }
    } catch (err) {
      showErr(err, 'Could not update poll.');
    }
  };

  const handleDeletePoll = async (pollId: string) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    try {
      await deleteFamilyPoll(currentUser.id, family.id, pollId);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setPolls((prev) => prev.filter((p) => p.id !== pollId));
      }
    } catch (err) {
      showErr(err, 'Could not delete poll.');
    }
  };

  // --- Handlers: Events ---
  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!family || !currentUser || submittingEvent) return;
    setErrorMsg(null);
    setSubmittingEvent(true);
    try {
      const created = await createFamilyEvent(currentUser, family.id, {
        title: eventTitle,
        startsAt: eventStartsAt,
        location: eventLocation,
        description: eventDescription,
      });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setEvents((prev) => [...prev, created].sort((a, b) => a.startsAt.localeCompare(b.startsAt)));
      }
      setEventTitle('');
      setEventStartsAt('');
      setEventLocation('');
      setEventDescription('');
      setShowEventForm(false);
    } catch (err) {
      showErr(err, 'Could not create event.');
    } finally {
      setSubmittingEvent(false);
    }
  };

  const handleRsvp = async (ev: FamilyEvent, status: FamilyEventRsvpStatus) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    const currentStatus = ev.rsvps[currentUser.id];
    const nextStatus = currentStatus === status ? 'none' : status;
    try {
      const rsvps = await rsvpFamilyEvent(currentUser.id, family.id, ev, nextStatus);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setEvents((prev) => prev.map((item) => (item.id === ev.id ? { ...item, rsvps } : item)));
      }
    } catch (err) {
      showErr(err, 'Could not update RSVP.');
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    try {
      await deleteFamilyEvent(currentUser.id, family.id, eventId);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setEvents((prev) => prev.filter((e) => e.id !== eventId));
      }
    } catch (err) {
      showErr(err, 'Could not delete event.');
    }
  };

  // --- Handlers: Shared Lists ---
  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!family || !currentUser || creatingList || !newListTitle.trim()) return;
    setErrorMsg(null);
    setCreatingList(true);
    try {
      const created = await createFamilyList(currentUser, family.id, { title: newListTitle });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setLists((prev) => [created, ...prev]);
      }
      setNewListTitle('');
    } catch (err) {
      showErr(err, 'Could not create shared list.');
    } finally {
      setCreatingList(false);
    }
  };

  const handleAddListItem = async (list: FamilySharedList) => {
    if (!family || !currentUser) return;
    const draft = (listItemDrafts[list.id] || '').trim();
    if (!draft) return;
    setErrorMsg(null);
    const addedByName = currentUser.display_name || currentUser.username || 'Member';
    const nextItems = [
      ...list.items,
      { id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, text: draft.slice(0, 160), done: false, addedByName },
    ];
    setListItemDrafts((prev) => ({ ...prev, [list.id]: '' }));
    try {
      const updated = await updateFamilyList(currentUser.id, family.id, list, { items: nextItems });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setLists((prev) => prev.map((l) => (l.id === list.id ? updated : l)));
      }
    } catch (err) {
      showErr(err, 'Could not add item.');
    }
  };

  const handleToggleListItem = async (list: FamilySharedList, itemId: string) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    const nextItems = list.items.map((it) => (it.id === itemId ? { ...it, done: !it.done } : it));
    try {
      const updated = await updateFamilyList(currentUser.id, family.id, list, { items: nextItems });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setLists((prev) => prev.map((l) => (l.id === list.id ? updated : l)));
      }
    } catch (err) {
      showErr(err, 'Could not update item.');
    }
  };

  const handleRemoveListItem = async (list: FamilySharedList, itemId: string) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    const nextItems = list.items.filter((it) => it.id !== itemId);
    try {
      const updated = await updateFamilyList(currentUser.id, family.id, list, { items: nextItems });
      if (!isFirebaseSessionActive(currentUser.id)) {
        setLists((prev) => prev.map((l) => (l.id === list.id ? updated : l)));
      }
    } catch (err) {
      showErr(err, 'Could not remove item.');
    }
  };

  const handleDeleteList = async (listId: string) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    try {
      await deleteFamilyList(currentUser.id, family.id, listId);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setLists((prev) => prev.filter((l) => l.id !== listId));
      }
    } catch (err) {
      showErr(err, 'Could not delete list.');
    }
  };

  // --- Handlers: Photo Album ---
  const handleSelectAlbumFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !family || !currentUser) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select an image file for the Family Album.');
      return;
    }

    setErrorMsg(null);
    setUploadingPhoto(true);
    try {
      const readyFile = await compressAlbumImageIfNeeded(file);
      const uploaded = await uploadMediaToCloudinary({
        fileOrBlob: readyFile,
        category: 'family-album',
        userId: currentUser.id,
        conversationId: family.id,
        fileName: readyFile.name,
        mimeType: readyFile.type || 'image/webp',
      });

      const saved = await addFamilyAlbumPhoto(currentUser, family.id, {
        mediaUrl: uploaded.url,
        cloudinaryPublicId: uploaded.cloudinary_public_id || null,
        b2FileId: uploaded.b2_file_id || null,
        caption: albumCaption,
      });

      if (!isFirebaseSessionActive(currentUser.id)) {
        setPhotos((prev) => [saved, ...prev]);
      }
      setAlbumCaption('');
    } catch (err) {
      showErr(err, 'Failed to upload photo to Family Album.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleDeleteAlbumPhoto = async (photo: FamilyAlbumPhoto) => {
    if (!family || !currentUser) return;
    setErrorMsg(null);
    try {
      await deleteFamilyAlbumPhoto(currentUser.id, family.id, photo);
      if (!isFirebaseSessionActive(currentUser.id)) {
        setPhotos((prev) => prev.filter((p) => p.id !== photo.id));
      }
      if (previewPhoto?.id === photo.id) {
        setPreviewPhoto(null);
      }
    } catch (err) {
      showErr(err, 'Could not delete album photo.');
    }
  };

  const counts = useMemo(
    () => ({
      polls: polls.length,
      events: events.length,
      lists: lists.length,
      album: photos.length,
    }),
    [polls.length, events.length, lists.length, photos.length]
  );

  if (!isOpen || !family || !currentUser) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-neutral-900 border-0 sm:border sm:border-neutral-200 dark:sm:border-neutral-800 w-full h-full sm:h-[86vh] sm:max-w-2xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 sm:px-5 pt-[max(0.9rem,env(safe-area-inset-top))] pb-3 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100 truncate">
              {family.name} Hub
            </h3>
            <p className="text-[11px] text-neutral-500 truncate">
              Polls, events, checklists, and shared photos
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-3 sm:px-5 pt-2 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-1 overflow-x-auto shrink-0">
          {(
            [
              { id: 'polls', label: 'Polls', icon: BarChart2, count: counts.polls },
              { id: 'events', label: 'Events', icon: CalendarDays, count: counts.events },
              { id: 'lists', label: 'Lists', icon: ListChecks, count: counts.lists },
              { id: 'album', label: 'Album', icon: Images, count: counts.album },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer',
                  active
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Error Notice */}
        {errorMsg && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/60 flex items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300 shrink-0">
            <span className="truncate">{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/40 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading && polls.length === 0 && events.length === 0 && lists.length === 0 && photos.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-neutral-500">
              <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
              <span>Syncing Family Hub...</span>
            </div>
          ) : null}

          {/* TAB 1: POLLS */}
          {activeTab === 'polls' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                  Family Polls
                </h4>
                <button
                  type="button"
                  onClick={() => setShowPollForm((v) => !v)}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showPollForm ? 'Cancel' : 'New Poll'}</span>
                </button>
              </div>

              {showPollForm && (
                <form
                  onSubmit={handleCreatePoll}
                  className="p-3.5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-800/40 space-y-2.5"
                >
                  <input
                    type="text"
                    value={pollQuestion}
                    onChange={(e) => setPollQuestion(e.target.value)}
                    placeholder="Ask a question..."
                    maxLength={240}
                    required
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-sm text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <div className="space-y-2">
                    {pollOptions.map((opt, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={opt}
                          onChange={(e) => {
                            const next = [...pollOptions];
                            next[idx] = e.target.value;
                            setPollOptions(next);
                          }}
                          placeholder={`Option ${idx + 1}`}
                          maxLength={120}
                          required={idx < 2}
                          className="flex-1 px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        {pollOptions.length > 2 && (
                          <button
                            type="button"
                            onClick={() => setPollOptions(pollOptions.filter((_, i) => i !== idx))}
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-3">
                      {pollOptions.length < 10 && (
                        <button
                          type="button"
                          onClick={() => setPollOptions([...pollOptions, ''])}
                          className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          + Add option
                        </button>
                      )}
                      <label className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pollAllowMultiple}
                          onChange={(e) => setPollAllowMultiple(e.target.checked)}
                          className="rounded border-neutral-300 text-blue-600"
                        />
                        <span>Allow multiple</span>
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={submittingPoll}
                      className="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5"
                    >
                      {submittingPoll && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Create Poll</span>
                    </button>
                  </div>
                </form>
              )}

              {polls.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No polls yet. Start a vote to decide dinner, trips, or weekend plans!
                </div>
              ) : (
                <div className="space-y-3">
                  {polls.map((poll) => {
                    const uniqueVoters = new Set<string>();
                    (Object.values(poll.votes || {}) as unknown[]).forEach((list) => {
                      if (Array.isArray(list)) {
                        list.forEach((uid) => uniqueVoters.add(String(uid)));
                      }
                    });
                    const totalVotesCount = uniqueVoters.size;
                    const canManage = poll.creatorId === currentUser.id || isOwnerOrAdmin;

                    return (
                      <div
                        key={poll.id}
                        className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                              {poll.question}
                            </p>
                            <p className="text-[11px] text-neutral-500 mt-0.5">
                              By {poll.creatorName} • {totalVotesCount} voter{totalVotesCount === 1 ? '' : 's'}
                              {poll.allowMultiple ? ' • Multiple choice' : ''}
                              {poll.isClosed ? ' • Closed' : ''}
                            </p>
                          </div>
                          {canManage && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handleToggleClosePoll(poll)}
                                title={poll.isClosed ? 'Reopen poll' : 'Close poll'}
                                className="p-1.5 rounded-lg text-neutral-400 hover:text-blue-600 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                              >
                                {poll.isClosed ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeletePoll(poll.id)}
                                title="Delete poll"
                                className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="space-y-2">
                          {poll.options.map((opt) => {
                            const voters = poll.votes[opt.id] || [];
                            const votedByMe = voters.includes(currentUser.id);
                            const pct =
                              totalVotesCount > 0
                                ? Math.round((voters.length / totalVotesCount) * 100)
                                : 0;

                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={poll.isClosed}
                                onClick={() => void handleVotePoll(poll, opt.id)}
                                className={cn(
                                  'w-full relative overflow-hidden rounded-xl border text-left px-3 py-2 transition-colors',
                                  poll.isClosed ? 'cursor-default' : 'cursor-pointer hover:border-blue-400',
                                  votedByMe
                                    ? 'border-blue-500 bg-blue-50/40 dark:bg-blue-950/30'
                                    : 'border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-800/30'
                                )}
                              >
                                <div
                                  className={cn(
                                    'absolute inset-y-0 left-0 transition-all duration-300',
                                    votedByMe
                                      ? 'bg-blue-500/15 dark:bg-blue-500/20'
                                      : 'bg-neutral-200/50 dark:bg-neutral-700/30'
                                  )}
                                  style={{ width: `${pct}%` }}
                                />
                                <div className="relative flex items-center justify-between gap-2 text-xs">
                                  <span className="flex items-center gap-1.5 font-semibold text-neutral-900 dark:text-neutral-100">
                                    {votedByMe && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                                    <span>{opt.text}</span>
                                  </span>
                                  <span className="text-[11px] font-bold text-neutral-600 dark:text-neutral-300 shrink-0">
                                    {voters.length} ({pct}%)
                                  </span>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: EVENTS */}
          {activeTab === 'events' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                  Upcoming Events
                </h4>
                <button
                  type="button"
                  onClick={() => setShowEventForm((v) => !v)}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showEventForm ? 'Cancel' : 'Add Event'}</span>
                </button>
              </div>

              {showEventForm && (
                <form
                  onSubmit={handleCreateEvent}
                  className="p-3.5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-800/40 space-y-2.5"
                >
                  <input
                    type="text"
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    placeholder="Event title (e.g. Sunday Family Dinner)"
                    maxLength={140}
                    required
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-sm text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="datetime-local"
                      value={eventStartsAt}
                      onChange={(e) => setEventStartsAt(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <input
                      type="text"
                      value={eventLocation}
                      onChange={(e) => setEventLocation(e.target.value)}
                      placeholder="Location (optional)"
                      maxLength={200}
                      className="w-full px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <textarea
                    value={eventDescription}
                    onChange={(e) => setEventDescription(e.target.value)}
                    placeholder="Notes or details (optional)"
                    rows={2}
                    maxLength={600}
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submittingEvent}
                      className="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5"
                    >
                      {submittingEvent && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Save Event</span>
                    </button>
                  </div>
                </form>
              )}

              {events.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No events scheduled yet. Plan a meetup, call, or celebration together!
                </div>
              ) : (
                <div className="space-y-3">
                  {events.map((ev) => {
                    const myRsvp = ev.rsvps[currentUser.id];
                    const goingCount = Object.values(ev.rsvps).filter((s) => s === 'going').length;
                    const maybeCount = Object.values(ev.rsvps).filter((s) => s === 'maybe').length;
                    const canManage = ev.creatorId === currentUser.id || isOwnerOrAdmin;

                    return (
                      <div
                        key={ev.id}
                        className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                              {ev.title}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500 mt-1">
                              <span className="flex items-center gap-1 text-blue-600 dark:text-blue-400 font-semibold">
                                <Clock className="w-3 h-3" />
                                {formatShortDate(ev.startsAt)}
                              </span>
                              {ev.location && (
                                <span className="flex items-center gap-1">
                                  <MapPin className="w-3 h-3" />
                                  {ev.location}
                                </span>
                              )}
                              <span>By {ev.creatorName}</span>
                            </div>
                          </div>
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteEvent(ev.id)}
                              title="Delete event"
                              className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {ev.description && (
                          <p className="text-xs text-neutral-600 dark:text-neutral-300 whitespace-pre-wrap">
                            {ev.description}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-neutral-100 dark:border-neutral-800">
                          <span className="text-[11px] text-neutral-500">
                            {goingCount} going • {maybeCount} maybe
                          </span>
                          <div className="flex items-center gap-1.5">
                            {(
                              [
                                { id: 'going', label: 'Going' },
                                { id: 'maybe', label: 'Maybe' },
                                { id: 'not_going', label: "Can't go" },
                              ] as const
                            ).map((btn) => (
                              <button
                                key={btn.id}
                                type="button"
                                onClick={() => void handleRsvp(ev, btn.id)}
                                className={cn(
                                  'px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer',
                                  myRsvp === btn.id
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                                )}
                              >
                                {btn.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SHARED LISTS */}
          {activeTab === 'lists' && (
            <div className="space-y-3">
              <form onSubmit={handleCreateList} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newListTitle}
                  onChange={(e) => setNewListTitle(e.target.value)}
                  placeholder="New checklist title (e.g. Groceries, Trip Packing)..."
                  maxLength={120}
                  className="flex-1 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="submit"
                  disabled={creatingList || !newListTitle.trim()}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {creatingList ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Create</span>
                </button>
              </form>

              {lists.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No shared checklists yet. Create one so everyone can add and check off items!
                </div>
              ) : (
                <div className="space-y-3">
                  {lists.map((list) => {
                    const doneCount = list.items.filter((i) => i.done).length;
                    const canDeleteList = list.creatorId === currentUser.id || isOwnerOrAdmin;
                    const draft = listItemDrafts[list.id] || '';

                    return (
                      <div
                        key={list.id}
                        className="p-4 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                              {list.title}
                            </p>
                            <p className="text-[11px] text-neutral-500">
                              {doneCount}/{list.items.length} completed • By {list.creatorName}
                            </p>
                          </div>
                          {canDeleteList && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteList(list.id)}
                              title="Delete list"
                              className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {list.items.length > 0 && (
                          <div className="space-y-1.5">
                            {list.items.map((item) => (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-neutral-50 dark:bg-neutral-800/50"
                              >
                                <button
                                  type="button"
                                  onClick={() => void handleToggleListItem(list, item.id)}
                                  className="flex items-center gap-2 text-left flex-1 min-w-0 cursor-pointer"
                                >
                                  {item.done ? (
                                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                                  ) : (
                                    <Circle className="w-4 h-4 text-neutral-400 shrink-0" />
                                  )}
                                  <span
                                    className={cn(
                                      'text-xs truncate',
                                      item.done
                                        ? 'line-through text-neutral-400'
                                        : 'text-neutral-800 dark:text-neutral-200 font-medium'
                                    )}
                                  >
                                    {item.text}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveListItem(list, item.id)}
                                  className="p-1 rounded text-neutral-400 hover:text-rose-500 cursor-pointer shrink-0"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleAddListItem(list);
                          }}
                          className="flex items-center gap-2 pt-1"
                        >
                          <input
                            type="text"
                            value={draft}
                            onChange={(e) =>
                              setListItemDrafts((prev) => ({ ...prev, [list.id]: e.target.value }))
                            }
                            placeholder="Add item..."
                            maxLength={160}
                            className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <button
                            type="submit"
                            disabled={!draft.trim()}
                            className="px-2.5 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 disabled:opacity-40 text-xs font-bold cursor-pointer"
                          >
                            Add
                          </button>
                        </form>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: PHOTO ALBUM */}
          {activeTab === 'album' && (
            <div className="space-y-3">
              <div className="p-3 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-800/40 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  value={albumCaption}
                  onChange={(e) => setAlbumCaption(e.target.value)}
                  placeholder="Optional caption before choosing photo..."
                  maxLength={300}
                  className="flex-1 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-neutral-100 outline-none focus:ring-2 focus:ring-blue-500"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleSelectAlbumFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  {uploadingPhoto ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Uploading...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Add Photo</span>
                    </>
                  )}
                </button>
              </div>

              {photos.length === 0 ? (
                <div className="py-12 text-center text-xs text-neutral-500">
                  No album photos yet. Share favorite Family moments stored permanently in cloud storage!
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {photos.map((photo) => {
                    const canDelete = photo.uploaderId === currentUser.id || isOwnerOrAdmin;
                    return (
                      <div
                        key={photo.id}
                        className="group relative aspect-square rounded-2xl overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-800"
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewPhoto(photo)}
                          className="w-full h-full block cursor-pointer"
                        >
                          <img
                            src={photo.mediaUrl}
                            alt={photo.caption || 'Family photo'}
                            loading="lazy"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        </button>
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/75 via-black/30 to-transparent text-white">
                          <p className="text-[10px] font-bold truncate">{photo.uploaderName}</p>
                          {photo.caption && (
                            <p className="text-[10px] text-white/85 truncate">{photo.caption}</p>
                          )}
                        </div>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteAlbumPhoto(photo)}
                            title="Delete photo"
                            className="absolute top-1.5 right-1.5 p-1.5 rounded-xl bg-black/60 hover:bg-rose-600 text-white opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Album Photo Lightbox */}
      {previewPhoto && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            setPreviewPhoto(null);
          }}
          className="fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl flex flex-col items-center gap-3"
          >
            <div className="w-full flex items-center justify-between text-white">
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{previewPhoto.uploaderName}</p>
                <p className="text-[11px] text-white/70">{formatShortDate(previewPhoto.createdAt)}</p>
              </div>
              <div className="flex items-center gap-2">
                {(previewPhoto.uploaderId === currentUser.id || isOwnerOrAdmin) && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteAlbumPhoto(previewPhoto)}
                    className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewPhoto(null)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <img
              src={previewPhoto.mediaUrl}
              alt={previewPhoto.caption || 'Family photo'}
              className="max-h-[75vh] w-auto rounded-2xl object-contain"
            />
            {previewPhoto.caption && (
              <p className="text-xs text-white/90 text-center max-w-lg">{previewPhoto.caption}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
