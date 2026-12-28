import React, { useEffect, useState } from 'react';
import { Download, Sparkles, X } from 'lucide-react';
import type { AppUpdatePopupConfig } from '@/src/lib/bannedWordsCheck';

interface AppUpdateModalProps {
  config?: AppUpdatePopupConfig | null;
}

function getDismissKey(version: string) {
  return `liveconnect_update_dismissed_${version || 'latest'}`;
}

function sanitizeDownloadUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({ config }) => {
  const [dismissed, setDismissed] = useState(false);

  const enabled = Boolean(config?.enabled);
  const versionKey = String(config?.latestVersion || 'latest').trim();
  const forceUpdate = Boolean(config?.forceUpdate);

  useEffect(() => {
    if (!enabled || forceUpdate) {
      setDismissed(false);
      return;
    }
    try {
      setDismissed(localStorage.getItem(getDismissKey(versionKey)) === '1');
    } catch {
      setDismissed(false);
    }
  }, [enabled, forceUpdate, versionKey]);

  if (!enabled || (!forceUpdate && dismissed)) {
    return null;
  }

  const safeHref = sanitizeDownloadUrl(config?.downloadUrl);
  const title = (config?.title || 'New Update Available').trim();
  const message = (
    config?.message ||
    'A newer version of LiveConnect is ready with performance improvements and fixes.'
  ).trim();
  const buttonText = (config?.buttonText || 'Update Now').trim();

  const handleDismiss = () => {
    if (forceUpdate) return;
    try {
      localStorage.setItem(getDismissKey(versionKey), '1');
    } catch {}
    setDismissed(true);
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="w-11 h-11 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          {!forceUpdate && (
            <button
              type="button"
              onClick={handleDismiss}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              aria-label="Close update notice"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          {config?.latestVersion && (
            <p className="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              Version {config.latestVersion}
            </p>
          )}
          <h2 className="text-lg font-bold text-neutral-900 dark:text-neutral-100 leading-snug">
            {title}
          </h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-300 leading-relaxed whitespace-pre-wrap">
            {message}
          </p>
        </div>

        <div className="flex flex-col gap-2 pt-1">
          {safeHref ? (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>{buttonText}</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (!forceUpdate) handleDismiss();
                else window.location.reload();
              }}
              className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>{forceUpdate ? 'Reload App' : 'Got It'}</span>
            </button>
          )}

          {!forceUpdate && safeHref && (
            <button
              type="button"
              onClick={handleDismiss}
              className="w-full py-2 px-4 rounded-xl text-xs font-semibold text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer transition-colors"
            >
              Maybe Later
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
