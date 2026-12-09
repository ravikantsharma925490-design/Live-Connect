import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  X,
  Image as ImageIcon,
  Link2,
  FileText,
  ExternalLink,
  Download,
  Play,
  Loader2,
} from 'lucide-react';
import { useLanguage } from '@/src/lib/LanguageContext';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { fetchSharedMediaFs } from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { SharedMediaItem, SharedMediaTabType } from '@/src/lib/messageContentUtils';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';
import { cn, formatDate } from '@/src/lib/utils';

interface SharedMediaModalProps {
  isOpen: boolean;
  conversationId: string;
  currentUserId?: string;
  otherUserId?: string;
  partnerName?: string;
  clearedAt?: string | null;
  candidateIds?: string[];
  onOpenImage: (url: string, caption?: string) => void;
  onClose: () => void;
}

const PAGE_LIMIT = 36;

export const SharedMediaModal: React.FC<SharedMediaModalProps> = ({
  isOpen,
  conversationId,
  currentUserId,
  otherUserId,
  partnerName,
  clearedAt,
  candidateIds,
  onOpenImage,
  onClose,
}) => {
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState<SharedMediaTabType>('media');
  const [items, setItems] = useState<SharedMediaItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [videoPreview, setVideoPreview] = useState<SharedMediaItem | null>(null);

  const loadTabItems = useCallback(
    async (tab: SharedMediaTabType, targetPage: number, append: boolean) => {
      if (!conversationId) return;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }

      try {
        let result: { items: SharedMediaItem[]; total: number; page: number; hasMore: boolean };
        if (isFirebaseSessionActive(currentUserId) && currentUserId) {
          result = await fetchSharedMediaFs({
            conversationId,
            userId: currentUserId,
            type: tab,
            clearedAtIso: clearedAt,
            page: targetPage,
            limitCount: PAGE_LIMIT,
          });
        } else {
          const authHeaders = await getAuthHeaders();
          const res = await fetch('/api/messages/media', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              conversationId,
              candidateIds,
              otherUserId,
              type: tab,
              page: targetPage,
              limit: PAGE_LIMIT,
            }),
          });
          if (!res.ok) {
            result = { items: [], total: 0, page: targetPage, hasMore: false };
          } else {
            const json = await res.json().catch(() => ({}));
            result = {
              items: Array.isArray(json.items) ? json.items : [],
              total: Number(json.total || 0),
              page: Number(json.page || targetPage),
              hasMore: Boolean(json.hasMore),
            };
          }
        }

        setPage(result.page);
        setHasMore(result.hasMore);
        setItems((prev) => {
          if (!append) return result.items;
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...result.items.filter((i) => !seen.has(i.id))];
        });
      } catch {
        if (!append) setItems([]);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [conversationId, currentUserId, otherUserId, clearedAt, candidateIds]
  );

  useEffect(() => {
    if (!isOpen) return;
    setItems([]);
    setPage(1);
    setHasMore(false);
    void loadTabItems(activeTab, 1, false);
  }, [isOpen, activeTab, loadTabItems]);

  if (!isOpen) return null;

  const isSafeHref = (rawUrl: string): boolean => {
    if (
      rawUrl.startsWith('/api/media/file/') ||
      rawUrl.startsWith('/api/b2/file/') ||
      rawUrl.startsWith('/uploads/')
    ) {
      return true;
    }
    try {
      const parsed = new URL(resolveServerUrl(rawUrl));
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-white dark:bg-neutral-950 flex flex-col animate-in fade-in duration-150">
      {/* Header */}
      <div className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="p-2 -ml-1 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-200 transition-colors cursor-pointer"
            title={t('action.close', 'Close')}
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="font-bold text-base text-neutral-900 dark:text-neutral-100 truncate">
              {t('action.mediaLinksDocs', 'Media, Links, Docs')}
            </h2>
            {partnerName && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {partnerName}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Tabs */}
      <div className="px-4 pt-2 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-2 shrink-0">
        {([
          { id: 'media' as const, label: t('chat.media', 'Media'), icon: ImageIcon },
          { id: 'links' as const, label: t('chat.links', 'Links'), icon: Link2 },
          { id: 'docs' as const, label: t('chat.docs', 'Docs'), icon: FileText },
        ]).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer',
                active
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              )}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="h-full flex items-center justify-center py-16">
            <Loader2 className="w-7 h-7 text-blue-500 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-16 px-4">
            <div className="w-14 h-14 rounded-2xl bg-neutral-100 dark:bg-neutral-900 flex items-center justify-center mb-3 text-neutral-400">
              {activeTab === 'media' ? (
                <ImageIcon className="w-7 h-7" />
              ) : activeTab === 'links' ? (
                <Link2 className="w-7 h-7" />
              ) : (
                <FileText className="w-7 h-7" />
              )}
            </div>
            <p className="text-sm font-medium text-neutral-500 dark:text-neutral-400">
              {activeTab === 'media'
                ? t('chat.noMedia', 'No photos or videos shared yet')
                : activeTab === 'links'
                ? t('chat.noLinks', 'No links shared yet')
                : t('chat.noDocs', 'No documents shared yet')}
            </p>
          </div>
        ) : activeTab === 'media' ? (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-1.5 sm:gap-2">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  const resolved = resolveServerUrl(item.url);
                  if (item.kind === 'video') {
                    setVideoPreview({ ...item, url: resolved });
                  } else {
                    onOpenImage(resolved, item.caption);
                  }
                }}
                className="relative aspect-square rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-900 group cursor-pointer border border-neutral-200/60 dark:border-neutral-800"
              >
                {item.kind === 'video' ? (
                  <>
                    <video
                      src={resolveServerUrl(item.url)}
                      preload="metadata"
                      muted
                      playsInline
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                      <div className="w-10 h-10 rounded-full bg-black/60 text-white flex items-center justify-center backdrop-blur-xs">
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      </div>
                    </div>
                  </>
                ) : (
                  <img
                    src={resolveServerUrl(item.url)}
                    alt={item.caption || 'Shared media'}
                    loading="lazy"
                    className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                  />
                )}
              </button>
            ))}
          </div>
        ) : activeTab === 'links' ? (
          <div className="max-w-2xl mx-auto space-y-2.5">
            {items.map((item) => {
              const resolvedUrl = resolveServerUrl(item.url);
              const safe = isSafeHref(resolvedUrl);
              return (
                <a
                  key={item.id}
                  href={safe ? resolvedUrl : '#'}
                  target={safe ? '_blank' : undefined}
                  rel={safe ? 'noopener noreferrer' : undefined}
                  className="flex items-start gap-3 p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200/70 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800/80 transition-colors"
                >
                  <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                    <Link2 className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-blue-600 dark:text-blue-400 truncate">
                        {item.domain || item.url}
                      </span>
                      <span className="text-[11px] text-neutral-400 shrink-0">
                        {formatDate(item.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-800 dark:text-neutral-200 truncate mt-0.5 font-medium">
                      {item.url}
                    </p>
                    {item.snippet && item.snippet !== item.url && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-2 mt-1">
                        {item.snippet}
                      </p>
                    )}
                  </div>
                  <ExternalLink className="w-4 h-4 text-neutral-400 shrink-0 mt-1" />
                </a>
              );
            })}
          </div>
        ) : (
          <div className="max-w-2xl mx-auto space-y-2.5">
            {items.map((item) => {
              const resolvedUrl = resolveServerUrl(item.url);
              const safe = isSafeHref(resolvedUrl);
              return (
                <a
                  key={item.id}
                  href={safe ? resolvedUrl : '#'}
                  target={safe ? '_blank' : undefined}
                  rel={safe ? 'noopener noreferrer' : undefined}
                  download={item.fileName || undefined}
                  className="flex items-center gap-3 p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200/70 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800/80 transition-colors"
                >
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                      {item.fileName || 'Document'}
                    </p>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      {item.senderName} · {formatDate(item.createdAt)}
                    </p>
                  </div>
                  <Download className="w-4 h-4 text-neutral-400 shrink-0" />
                </a>
              );
            })}
          </div>
        )}

        {hasMore && !loading && (
          <div className="mt-5 flex justify-center">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadTabItems(activeTab, page + 1, true)}
              className="px-4 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-semibold text-neutral-700 dark:text-neutral-200 transition-colors cursor-pointer disabled:opacity-60 flex items-center gap-2"
            >
              {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{t('chat.loadMore', 'Load more')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Inline Video Preview Lightbox */}
      {videoPreview && (
        <div
          onClick={() => setVideoPreview(null)}
          className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setVideoPreview(null)}
            className="absolute top-4 right-4 p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <div onClick={(e) => e.stopPropagation()} className="max-w-3xl w-full">
            <video
              src={resolveServerUrl(videoPreview.url)}
              controls
              autoPlay
              playsInline
              className="w-full max-h-[78vh] rounded-2xl bg-black"
            />
            {videoPreview.caption && (
              <p className="text-white/90 text-sm text-center mt-3">{videoPreview.caption}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
