import React, { useState } from 'react';
import { MapPin, ShieldCheck, Loader2 } from 'lucide-react';
import { getCoarseCoordinatesSafe } from '@/src/lib/capacitorPlugins';
import { syncCoarseGpsLocationApi } from '@/src/lib/friendsApi';

interface LocationPermissionPromptModalProps {
  isOpen: boolean;
  onDismiss: () => void;
  onLocationSynced?: () => void;
}

export const LocationPermissionPromptModal: React.FC<LocationPermissionPromptModalProps> = ({
  isOpen,
  onDismiss,
  onLocationSynced,
}) => {
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const handleAllow = async () => {
    setBusy(true);
    try {
      const coords = await getCoarseCoordinatesSafe();
      if (coords) {
        const ok = await syncCoarseGpsLocationApi(coords.lat, coords.lng);
        if (ok) {
          onLocationSynced?.();
        }
      }
    } catch {
      // Non-blocking fallback
    } finally {
      setBusy(false);
      onDismiss();
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-6 space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/15 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
          <MapPin className="w-6 h-6" />
        </div>

        <div className="text-center space-y-1.5">
          <h3 className="text-base font-extrabold text-neutral-900 dark:text-white">
            To suggest people near you
          </h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
            Allow approximate location so LiveConnect can suggest people in your area. We only store your city and region — never exact coordinates, and never shown on your profile.
          </p>
        </div>

        <div className="p-3 rounded-2xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/80 dark:border-neutral-700/60 flex items-start gap-2 text-[11px] text-neutral-600 dark:text-neutral-400">
          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
          <span>You can turn off Use my location anytime in Settings.</span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onDismiss}
            className="py-2.5 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 text-xs font-bold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleAllow}
            className="py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-600/20 flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Allow location</span>
          </button>
        </div>
      </div>
    </div>
  );
};
