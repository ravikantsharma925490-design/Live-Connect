import React from 'react';
import { RefreshCw, X } from 'lucide-react';

interface PwaUpdateToastProps {
  visible: boolean;
  onReload: () => void;
  onDismiss: () => void;
}

export const PwaUpdateToast: React.FC<PwaUpdateToastProps> = ({
  visible,
  onReload,
  onDismiss,
}) => {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-sm animate-in slide-in-from-top-4 duration-200"
    >
      <div className="bg-neutral-900 dark:bg-neutral-800 text-white border border-neutral-700 shadow-2xl rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5">
        <span className="text-xs font-semibold truncate">
          Update available
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onReload}
            className="min-h-[36px] px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reload</span>
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss update notice"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-700 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
