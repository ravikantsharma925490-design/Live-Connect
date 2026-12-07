import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import {
  BUBBLE_STYLES,
  DEFAULT_BUBBLE_ID,
  isValidBubbleId,
} from '@/src/lib/chatBubbles';
import { StyledBubble } from './StyledBubble';
import { useLanguage } from '@/src/lib/LanguageContext';
import { cn } from '@/src/lib/utils';

interface BubbleStylePickerModalProps {
  isOpen: boolean;
  currentStyleId?: string | null;
  onClose: () => void;
  onSave: (styleId: string) => Promise<void>;
}

export const BubbleStylePickerModal: React.FC<BubbleStylePickerModalProps> = ({
  isOpen,
  currentStyleId,
  onClose,
  onSave,
}) => {
  const { t } = useLanguage();
  const normalizedCurrentId =
    currentStyleId && isValidBubbleId(currentStyleId)
      ? currentStyleId
      : DEFAULT_BUBBLE_ID;

  const [selectedId, setSelectedId] = useState<string>(normalizedCurrentId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const historyPushedRef = useRef(false);

  // Sync pre-selected style whenever the modal opens
  useEffect(() => {
    if (isOpen) {
      setSelectedId(normalizedCurrentId);
      setSaveError(null);
      setSaving(false);
    }
  }, [isOpen, normalizedCurrentId]);

  const handleCancel = useCallback(() => {
    if (saving) return;
    setSelectedId(normalizedCurrentId);
    setSaveError(null);
    onClose();
  }, [saving, normalizedCurrentId, onClose]);

  // Handle Escape, browser popstate, and Capacitor Android hardware backbutton
  useEffect(() => {
    if (!isOpen) {
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        try {
          if (typeof window !== 'undefined' && window.history?.state?.liveconnectBubblePicker) {
            window.history.back();
          }
        } catch {
          // ignore
        }
      }
      return;
    }

    if (
      typeof window !== 'undefined' &&
      window.history?.pushState &&
      !historyPushedRef.current
    ) {
      try {
        window.history.pushState(
          { ...(window.history.state || {}), liveconnectBubblePicker: true },
          ''
        );
        historyPushedRef.current = true;
      } catch {
        // ignore
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
      }
    };

    const onPopState = () => {
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        handleCancel();
      }
    };

    const onCordovaBack = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      handleCancel();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('popstate', onPopState, true);
    document.addEventListener('backbutton', onCordovaBack, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('popstate', onPopState, true);
      document.removeEventListener('backbutton', onCordovaBack, true);
    };
  }, [isOpen, handleCancel]);

  if (!isOpen) return null;

  const hasChanged = selectedId !== normalizedCurrentId;
  const previewText = t(
    'bubblePicker.previewText',
    'Did you know you can change your bubble style and all your chats get the new look? So cool!'
  );

  const handleSaveClick = async () => {
    if (!hasChanged || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(selectedId);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || t('error.saveBubbleStyle', 'Could not save bubble style.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-end md:items-center justify-center bg-black/55 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label={t('title.selectBubbleStyle', 'Select bubble style')}
      onClick={handleCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full h-full md:h-auto md:max-h-[90vh] md:max-w-[520px] bg-white dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100 md:rounded-3xl md:border md:border-neutral-200 dark:md:border-neutral-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Bar: Cancel | Title | Save */}
        <div className="shrink-0 flex items-center justify-between px-4 py-3.5 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 pt-[max(14px,env(safe-area-inset-top))]">
          <button
            type="button"
            onClick={handleCancel}
            disabled={saving}
            className="text-sm font-medium text-neutral-700 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white px-2 py-1 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            {t('action.cancel', 'Cancel')}
          </button>

          <h2 className="text-[15.5px] font-bold text-neutral-900 dark:text-white truncate px-2">
            {t('title.selectBubbleStyle', 'Select bubble style')}
          </h2>

          <button
            type="button"
            onClick={handleSaveClick}
            disabled={!hasChanged || saving}
            className={cn(
              'text-sm font-bold px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1.5',
              hasChanged && !saving
                ? 'text-[#0095F6] hover:text-blue-600 dark:text-blue-400 cursor-pointer'
                : 'text-neutral-400 dark:text-neutral-600 cursor-not-allowed'
            )}
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{t('action.save', 'Save')}</span>
          </button>
        </div>

        {/* Preview Section */}
        <div className="shrink-0 px-4 py-4 bg-neutral-50 dark:bg-neutral-900/70 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex justify-end">
            <div className="max-w-[85%] sm:max-w-[78%] flex justify-end overflow-visible">
              <StyledBubble styleId={selectedId} variant="message">
                <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                  {previewText}
                </p>
              </StyledBubble>
            </div>
          </div>

          <p className="mt-3 text-center text-[11.5px] leading-snug text-neutral-500 dark:text-neutral-400 px-2">
            {t(
              'bubblePicker.hint',
              'The bubble applies to all chats. It only affects messages you send after saving.'
            )}
          </p>

          {saveError && (
            <p className="mt-2 text-center text-xs font-medium text-rose-600 dark:text-rose-400">
              {saveError}
            </p>
          )}
        </div>

        {/* Single Scrollable 3-Column Grid of All 24 Bubbles */}
        <div className="flex-1 overflow-y-auto px-3 py-4 pb-[max(20px,env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-3 gap-2.5">
            {BUBBLE_STYLES.map((bubble) => {
              const isSelected = bubble.id === selectedId;
              return (
                <button
                  key={bubble.id}
                  type="button"
                  onClick={() => setSelectedId(bubble.id)}
                  aria-pressed={isSelected}
                  className={cn(
                    'flex flex-col items-center justify-between rounded-2xl p-2 transition-all cursor-pointer select-none focus:outline-none',
                    isSelected
                      ? 'ring-2 ring-neutral-900 dark:ring-white bg-neutral-100 dark:bg-neutral-800/90 shadow-xs'
                      : 'border border-neutral-200/80 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-900/80'
                  )}
                >
                  <div className="w-full min-h-[76px] flex items-center justify-center overflow-visible">
                    <StyledBubble
                      styleId={bubble.id}
                      variant="tile"
                      tileWidth={68}
                      tileHeight={28}
                    />
                  </div>
                  <span
                    className={cn(
                      'mt-1 text-[11.5px] leading-tight text-center truncate max-w-full px-1',
                      isSelected
                        ? 'font-bold text-neutral-900 dark:text-white'
                        : 'font-medium text-neutral-600 dark:text-neutral-300'
                    )}
                  >
                    {t(`bubbleStyle.name.${bubble.id}`, bubble.name)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
