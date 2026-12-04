import React, { useState, useEffect } from 'react';
import { X, Check, Palette, RotateCcw, Loader2 } from 'lucide-react';
import {
  CHAT_THEMES,
  ChatThemeConfig,
  ChatThemeCategory,
  getChatTheme,
} from '@/src/lib/chatThemes';
import { useLanguage } from '@/src/lib/LanguageContext';
import { cn } from '@/src/lib/utils';

interface ChatThemePickerModalProps {
  isOpen: boolean;
  currentThemeId?: string | null;
  onApply: (themeId: string) => Promise<boolean> | boolean;
  onClose: () => void;
}

export const ChatThemePickerModal: React.FC<ChatThemePickerModalProps> = ({
  isOpen,
  currentThemeId,
  onApply,
  onClose,
}) => {
  const { t } = useLanguage();
  const normalizedInitial = getChatTheme(currentThemeId).id;
  const [draftThemeId, setDraftThemeId] = useState<string>(normalizedInitial);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDraftThemeId(getChatTheme(currentThemeId).id);
    }
  }, [isOpen, currentThemeId]);

  if (!isOpen) return null;

  const isDarkDocument =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const draftTheme = getChatTheme(draftThemeId);
  const effectiveDarkPreview = Boolean(draftTheme.forcesDarkFeed || isDarkDocument);

  const handleSave = async (themeToSave: string) => {
    setSaving(true);
    try {
      const ok = await onApply(themeToSave);
      if (ok) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const renderCategorySection = (category: ChatThemeCategory, title: string) => {
    const list = CHAT_THEMES.filter((item) => item.category === category);
    return (
      <div className="space-y-2.5">
        <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
          {title}
        </h4>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
          {list.map((theme: ChatThemeConfig) => {
            const isSelected = draftTheme.id === theme.id;
            const swatchBgImage =
              theme.id === 'pat_doodles'
                ? theme.lightFeedImage
                : theme.id === 'pat_stars_night'
                ? theme.darkFeedImage
                : undefined;

            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => setDraftThemeId(theme.id)}
                className={cn(
                  'flex flex-col items-center gap-1.5 p-2 rounded-2xl border transition-all cursor-pointer',
                  isSelected
                    ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-500/20'
                    : 'border-neutral-200/80 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-800/60'
                )}
              >
                <div
                  className="w-11 h-11 rounded-full shadow-xs border border-black/10 dark:border-white/15 flex items-center justify-center relative overflow-hidden"
                  style={{
                    background: theme.swatchBackground,
                    ...(swatchBgImage
                      ? {
                          backgroundImage: swatchBgImage,
                          backgroundSize: '60px 60px',
                          backgroundRepeat: 'repeat',
                        }
                      : {}),
                  }}
                >
                  {isSelected && (
                    <span className="w-6 h-6 rounded-full bg-black/45 text-white flex items-center justify-center">
                      <Check className="w-3.5 h-3.5" strokeWidth={3} />
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-semibold text-neutral-700 dark:text-neutral-200 text-center leading-tight line-clamp-1">
                  {t(theme.labelKey, theme.name)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-xl bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Palette className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base text-neutral-900 dark:text-neutral-100">
                {t('action.chatTheme', 'Chat Theme')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {t(draftTheme.labelKey, draftTheme.name)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Live Preview */}
          <div
            className="rounded-2xl p-4 border border-neutral-200/80 dark:border-neutral-800 space-y-2.5 transition-all"
            style={{
              backgroundColor: effectiveDarkPreview ? draftTheme.darkFeedBg : draftTheme.lightFeedBg,
              backgroundImage: effectiveDarkPreview
                ? draftTheme.darkFeedImage
                : draftTheme.lightFeedImage,
              backgroundSize: effectiveDarkPreview
                ? draftTheme.darkFeedSize
                : draftTheme.lightFeedSize,
              backgroundRepeat: 'repeat',
            }}
          >
            <div className="flex justify-start">
              <div
                className={cn(
                  'max-w-[78%] px-3.5 py-2 rounded-2xl rounded-bl-xs text-xs shadow-xs border',
                  effectiveDarkPreview
                    ? 'bg-neutral-800 text-neutral-100 border-neutral-700/70'
                    : 'bg-white text-neutral-900 border-neutral-200/90'
                )}
              >
                {t('chat.themePreviewReceived', 'Hey! How does this chat look?')}
              </div>
            </div>
            <div className="flex justify-end">
              <div
                className="max-w-[78%] px-3.5 py-2 rounded-2xl rounded-br-xs text-xs shadow-xs font-medium border"
                style={{
                  background: draftTheme.sentBubbleBackground,
                  color: draftTheme.sentTextColor,
                  borderColor: draftTheme.sentBubbleBorder || 'transparent',
                }}
              >
                {t('chat.themePreviewSent', 'Looks awesome! Let’s use this theme.')}
              </div>
            </div>
          </div>

          {renderCategorySection('solid', t('chat.themeSolid', 'Solid'))}
          {renderCategorySection('gradient', t('chat.themeGradient', 'Gradient'))}
          {renderCategorySection('pattern', t('chat.themePattern', 'Pattern'))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0 bg-neutral-50/80 dark:bg-neutral-900/80">
          <button
            type="button"
            disabled={saving || (draftTheme.id === 'default' && normalizedInitial === 'default')}
            onClick={() => void handleSave('default')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-45 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t('action.resetDefault', 'Default')}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 cursor-pointer transition-colors"
            >
              {t('action.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(draftTheme.id)}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs disabled:opacity-60 cursor-pointer transition-colors"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{t('action.apply', 'Apply')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
