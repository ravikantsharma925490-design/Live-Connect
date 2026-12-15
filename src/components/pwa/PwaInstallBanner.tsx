import React, { useState } from 'react';
import { Download, X } from 'lucide-react';

interface PwaInstallBannerProps {
  visible: boolean;
  onInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  onDismiss: () => void;
}

export const PwaInstallBanner: React.FC<PwaInstallBannerProps> = ({
  visible,
  onInstall,
  onDismiss,
}) => {
  const [installing, setInstalling] = useState(false);

  if (!visible) return null;

  const handleInstall = async () => {
    setInstalling(true);
    try {
      await onInstall();
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Install LiveConnect"
      className="fixed bottom-20 md:bottom-5 left-1/2 -translate-x-1/2 md:left-auto md:right-5 md:translate-x-0 z-40 w-[94%] max-w-sm animate-in slide-in-from-bottom-4 duration-200"
    >
      <div className="bg-white/95 dark:bg-neutral-900/95 backdrop-blur-md border border-neutral-200 dark:border-neutral-800 shadow-xl rounded-2xl p-3 flex items-center gap-3">
        <img
          src="/icons/icon-96x96.png"
          alt="LiveConnect"
          className="w-10 h-10 rounded-xl shrink-0 border border-neutral-200 dark:border-neutral-700"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-extrabold text-neutral-900 dark:text-neutral-100 truncate">
            Install LiveConnect
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
            Fast desktop &amp; mobile app launch
          </p>
        </div>
        <button
          type="button"
          onClick={handleInstall}
          disabled={installing}
          className="min-h-[40px] px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{installing ? 'Installing...' : 'Install'}</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss install prompt"
          className="min-h-[40px] min-w-[36px] flex items-center justify-center rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
