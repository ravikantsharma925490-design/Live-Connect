import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Search, ChevronUp, ChevronDown, X, Loader2 } from 'lucide-react';
import { Message } from '@/src/types';
import { useLanguage } from '@/src/lib/LanguageContext';
import { isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { searchMessagesFs } from '@/src/lib/firebase/services';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { cn } from '@/src/lib/utils';

interface ChatSearchBarProps {
  conversationId: string;
  currentUserId?: string;
  otherUserId?: string;
  clearedAt?: string | null;
  candidateIds?: string[];
  onSelectMatch: (message: Message, query: string) => void | Promise<void>;
  onQueryChange?: (query: string) => void;
  onClose: () => void;
}

const PAGE_LIMIT = 30;

export const ChatSearchBar: React.FC<ChatSearchBarProps> = ({
  conversationId,
  currentUserId,
  otherUserId,
  clearedAt,
  candidateIds,
  onSelectMatch,
  onQueryChange,
  onClose,
}) => {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Message[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, []);

  const executeSearch = useCallback(
    async (searchQuery: string, targetPage: number, append: boolean) => {
      const trimmed = searchQuery.trim();
      const seq = ++reqSeqRef.current;

      if (!trimmed) {
        setMatches([]);
        setTotal(0);
        setPage(1);
        setHasMore(false);
        setActiveIndex(0);
        setSearching(false);
        return;
      }

      setSearching(true);
      try {
        let result: { matches: Message[]; total: number; page: number; hasMore: boolean };
        if (isFirebaseSessionActive(currentUserId) && currentUserId) {
          result = await searchMessagesFs({
            conversationId,
            userId: currentUserId,
            queryStr: trimmed,
            clearedAtIso: clearedAt,
            page: targetPage,
            limitCount: PAGE_LIMIT,
          });
        } else {
          const authHeaders = await getAuthHeaders();
          const res = await fetch('/api/messages/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              conversationId,
              candidateIds,
              otherUserId,
              query: trimmed,
              page: targetPage,
              limit: PAGE_LIMIT,
            }),
          });
          if (!res.ok) {
            result = { matches: [], total: 0, page: targetPage, hasMore: false };
          } else {
            const json = await res.json().catch(() => ({}));
            result = {
              matches: Array.isArray(json.matches) ? json.matches : [],
              total: Number(json.total || 0),
              page: Number(json.page || targetPage),
              hasMore: Boolean(json.hasMore),
            };
          }
        }

        if (seq !== reqSeqRef.current) return;

        setTotal(result.total);
        setPage(result.page);
        setHasMore(result.hasMore);

        if (append) {
          setMatches((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const merged = [...prev, ...result.matches.filter((m) => !seen.has(m.id))];
            return merged;
          });
        } else {
          setMatches(result.matches);
          setActiveIndex(0);
          if (result.matches.length > 0) {
            void onSelectMatch(result.matches[0], trimmed);
          }
        }
      } catch {
        if (seq === reqSeqRef.current && !append) {
          setMatches([]);
          setTotal(0);
          setHasMore(false);
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [conversationId, currentUserId, otherUserId, clearedAt, candidateIds, onSelectMatch]
  );

  useEffect(() => {
    onQueryChange?.(query);
    const trimmed = query.trim();
    if (!trimmed) {
      reqSeqRef.current += 1;
      setMatches([]);
      setTotal(0);
      setPage(1);
      setHasMore(false);
      setActiveIndex(0);
      setSearching(false);
      return;
    }

    const timer = setTimeout(() => {
      void executeSearch(trimmed, 1, false);
    }, 260);
    return () => clearTimeout(timer);
  }, [query, executeSearch, onQueryChange]);

  // Jump to older match (index + 1, since matches are newest-first)
  const handleStepOlder = async () => {
    if (matches.length === 0) return;
    const nextIdx = activeIndex + 1;
    if (nextIdx < matches.length) {
      setActiveIndex(nextIdx);
      await onSelectMatch(matches[nextIdx], query.trim());
      return;
    }
    if (hasMore && !searching) {
      const nextPage = page + 1;
      await executeSearch(query.trim(), nextPage, true);
      // After appending, check if new matches exist at nextIdx via functional read on next render or wait
      setActiveIndex((curr) => curr + 1);
    }
  };

  // Jump to newer match (index - 1)
  const handleStepNewer = async () => {
    if (matches.length === 0 || activeIndex <= 0) return;
    const nextIdx = activeIndex - 1;
    setActiveIndex(nextIdx);
    await onSelectMatch(matches[nextIdx], query.trim());
  };

  // When matches append after Load More on Up click, ensure we jump to activeIndex if within bounds
  const lastJumpedIdRef = useRef<string | null>(null);
  useEffect(() => {
    const target = matches[activeIndex];
    if (target && lastJumpedIdRef.current !== target.id) {
      lastJumpedIdRef.current = target.id;
      void onSelectMatch(target, query.trim());
    }
  }, [matches, activeIndex, onSelectMatch, query]);

  const trimmedQuery = query.trim();
  const displayCount =
    trimmedQuery.length > 0 && !searching
      ? total > 0
        ? t('chat.searchResultsCount', '{current} of {total}', {
            current: Math.min(activeIndex + 1, total),
            total,
          })
        : t('chat.noSearchResults', 'No results')
      : '';

  return (
    <div className="px-3 sm:px-4 py-2 bg-white/95 dark:bg-neutral-900/95 backdrop-blur-md border-b border-neutral-200/80 dark:border-neutral-800/80 flex items-center gap-2 shrink-0 z-20 animate-in slide-in-from-top-1 duration-150">
      <div className="flex-1 flex items-center gap-2 bg-neutral-100 dark:bg-neutral-800 rounded-xl px-3 py-1.5 min-w-0">
        {searching ? (
          <Loader2 className="w-4 h-4 text-blue-500 animate-spin shrink-0" />
        ) : (
          <Search className="w-4 h-4 text-neutral-400 shrink-0" />
        )}
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) {
                void handleStepNewer();
              } else if (matches.length > 0 && activeIndex + 1 < matches.length) {
                void handleStepOlder();
              } else if (trimmedQuery) {
                void executeSearch(trimmedQuery, 1, false);
              }
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder={t('chat.searchPlaceholder', 'Search in conversation...')}
          className="flex-1 bg-transparent border-0 outline-none text-sm text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 min-w-0"
        />
        {displayCount && (
          <span className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 whitespace-nowrap shrink-0">
            {displayCount}
          </span>
        )}
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="p-0.5 rounded-full text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 cursor-pointer shrink-0"
            title={t('action.clear', 'Clear')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => void handleStepOlder()}
          disabled={matches.length === 0 || (!hasMore && activeIndex >= matches.length - 1)}
          className={cn(
            'p-1.5 rounded-lg transition-colors cursor-pointer',
            matches.length === 0 || (!hasMore && activeIndex >= matches.length - 1)
              ? 'text-neutral-300 dark:text-neutral-700 cursor-not-allowed'
              : 'text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800'
          )}
          title={t('action.previous', 'Older match')}
        >
          <ChevronUp className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => void handleStepNewer()}
          disabled={matches.length === 0 || activeIndex <= 0}
          className={cn(
            'p-1.5 rounded-lg transition-colors cursor-pointer',
            matches.length === 0 || activeIndex <= 0
              ? 'text-neutral-300 dark:text-neutral-700 cursor-not-allowed'
              : 'text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800'
          )}
          title={t('action.next', 'Newer match')}
        >
          <ChevronDown className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
          title={t('action.close', 'Close')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
