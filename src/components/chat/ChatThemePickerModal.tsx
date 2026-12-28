import React, { useState, useEffect, useMemo } from 'react';
import { X, Check, Palette, Loader2, Sparkles } from 'lucide-react';
import {
  CHAT_THEME_GROUPS,
  ChatThemeConfig,
  getAvailableChatThemes,
  getChatTheme,
  resolveChatThemePalette,
  getChatThemeTilePreviewStyle,
  subscribeChatThemesRegistry,
} from '@/src/lib/chatThemes';
import { ChatThemeBackground } from './ChatThemeBackground';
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

  const [registryVersion, setRegistryVersion] = useState(0);

  useEffect(() => {
    return subscribeChatThemesRegistry(() => {
      setRegistryVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    if (isOpen) {
      setDraftThemeId(getChatTheme(currentThemeId).id);
    }
  }, [isOpen, currentThemeId]);

  const groupedThemes = useMemo(() => {
    const available = getAvailableChatThemes();
    return CHAT_THEME_GROUPS.map((groupMeta) => ({
      ...groupMeta,
      themes: available.filter((item) => item.group === groupMeta.id),
    })).filter((g) => g.themes.length > 0);
  }, [registryVersion]);

  if (!isOpen) return null;

  const isDarkDocument =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const draftTheme = getChatTheme(draftThemeId);
  const effectiveDarkPreview = Boolean(draftTheme.forcesDarkFeed || isDarkDocument);
  const draftPalette = resolveChatThemePalette(draftTheme, effectiveDarkPreview);

  const handleSave = async (themeToSave: string) => {
    if (saving) return;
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

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Mobile sheet drag handle */}
        <div className="sm:hidden w-10 h-1.5 bg-neutral-300 dark:bg-neutral-700 rounded-full mx-auto mt-2.5 shrink-0" />

        {/* Header */}
        <div className="px-4 py-3 border-b border-neutral-200/80 dark:border-neutral-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Palette className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-base text-neutral-900 dark:text-neutral-100 truncate">
                {t('action.chatTheme', 'Chat Theme')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {t(draftTheme.labelKey, draftTheme.name)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('action.cancel', 'Cancel')}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sticky Top Live Preview Area */}
        <div className="px-4 pt-3 pb-3 border-b border-neutral-200/80 dark:border-neutral-800 shrink-0 bg-neutral-50/70 dark:bg-neutral-950/50">
          <div
            className={cn(
              'relative rounded-2xl p-3.5 border border-neutral-200/80 dark:border-neutral-800 overflow-hidden transition-colors',
              draftTheme.id === 'default' && (isDarkDocument ? 'bg-[#0A0A0A]' : 'bg-[#FAFAFA]')
            )}
          >
            <ChatThemeBackground
              theme={draftTheme}
              isDarkMode={effectiveDarkPreview}
              compact
            />

            <div className="relative z-[1] space-y-2">
              <div className="flex justify-start">
                <div
                  className={cn(
                    'max-w-[78%] px-3 py-1.5 rounded-2xl rounded-bl-xs text-xs shadow-xs border',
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
                  className="max-w-[78%] px-3 py-1.5 rounded-2xl rounded-br-xs text-xs shadow-xs font-medium border"
                  style={{
                    background: draftPalette.sentBubbleBg,
                    color: draftPalette.sentTextColor,
                    borderColor: draftPalette.sentBubbleBorder || 'transparent',
                  }}
                >
                  {t('chat.themePreviewSent', 'Looks awesome! Let’s use this theme.')}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Scrollable 3-Column Theme Grid */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {groupedThemes.map((group) => (
            <div key={group.id} className="space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                {t(group.labelKey, group.defaultLabel)}
              </h4>
              <div className="grid grid-cols-3 gap-2.5">
                {group.themes.map((theme: ChatThemeConfig) => {
                  const isSelected = draftTheme.id === theme.id;
                  const tileDark = Boolean(theme.forcesDarkFeed || isDarkDocument);
                  const tilePalette = resolveChatThemePalette(theme, tileDark);
                  const tileBgStyle = getChatThemeTilePreviewStyle(theme, tileDark);

                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => setDraftThemeId(theme.id)}
                      className={cn(
                        'min-h-[84px] flex flex-col items-center gap-1.5 p-2 rounded-2xl border transition-all cursor-pointer active:scale-[0.98]',
                        isSelected
                          ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-500/25'
                          : 'border-neutral-200/80 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-800/60'
                      )}
                    >
                      <div
                        className="w-full h-11 rounded-xl border border-black/10 dark:border-white/15 relative overflow-hidden flex items-end justify-end p-1.5"
                        style={tileBgStyle}
                      >
                        {/* Static mini sent-bubble swatch inside preview tile */}
                        <span
                          className="w-7 h-3 rounded-lg border border-black/10 dark:border-white/15 shadow-2xs shrink-0"
                          style={{ background: tilePalette.sentBubbleBg }}
                        />

                        {theme.animation !== 'none' && !isSelected && (
                          <span className="absolute top-1 left-1 w-4 h-4 rounded-md bg-black/30 text-white flex items-center justify-center">
                            <Sparkles className="w-2.5 h-2.5" />
                          </span>
                        )}

                        {isSelected && (
                          <span className="absolute inset-0 bg-black/25 flex items-center justify-center">
                            <span className="w-6 h-6 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm">
                              <Check className="w-3.5 h-3.5" strokeWidth={3} />
                            </span>
                          </span>
                        )}
                      </div>

                      <span className="text-[11px] font-semibold text-neutral-700 dark:text-neutral-200 text-center leading-tight line-clamp-1 w-full">
                        {t(theme.labelKey, theme.name)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Sticky Bottom Footer: Cancel + Apply */}
        <div className="px-4 py-3 border-t border-neutral-200/80 dark:border-neutral-800 flex items-center justify-end gap-2.5 shrink-0 bg-neutral-50/90 dark:bg-neutral-900/95 safe-bottom">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-semibold text-neutral-700 dark:text-neutral-300 bg-neutral-200/70 dark:bg-neutral-800 hover:bg-neutral-300/70 dark:hover:bg-neutral-700 cursor-pointer transition-colors disabled:opacity-50"
          >
            {t('action.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave(draftTheme.id)}
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-6 py-2.5 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs disabled:opacity-60 cursor-pointer transition-colors"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{t('action.apply', 'Apply')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
