import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Bell,
  Mic,
  Video,
  Users,
  MapPin,
  Bluetooth,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { requestAllAppPermissions, AppPermissionKey } from '@/src/lib/appPermissions';
import { getCoarseCoordinatesSafe } from '@/src/lib/capacitorPlugins';
import { syncCoarseGpsLocationApi } from '@/src/lib/friendsApi';

interface AppPermissionsPromptModalProps {
  isOpen: boolean;
  onAllowComplete: () => void;
  onDeny: () => void;
  syncLocationOnGrant?: boolean;
}

interface PermissionDescriptor {
  key: AppPermissionKey;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  nativeOnly?: boolean;
}

const PERMISSION_ITEMS: PermissionDescriptor[] = [
  {
    key: 'notifications',
    title: 'Notifications',
    description: 'Incoming call alerts and instant message notifications',
    icon: Bell,
  },
  {
    key: 'microphone',
    title: 'Microphone',
    description: 'Clear audio during voice calls, video calls, and voice notes',
    icon: Mic,
  },
  {
    key: 'camera',
    title: 'Camera',
    description: '1-on-1 HD video calls and QR friend code scanning',
    icon: Video,
  },
  {
    key: 'contacts',
    title: 'Contacts',
    description: 'Find friends from your phonebook (never stored publicly)',
    icon: Users,
    nativeOnly: true,
  },
  {
    key: 'location',
    title: 'Approximate Location',
    description: 'Suggest people near your city or region',
    icon: MapPin,
  },
  {
    key: 'bluetooth',
    title: 'Bluetooth Devices',
    description: 'Route call audio automatically to wireless earbuds',
    icon: Bluetooth,
    nativeOnly: true,
  },
];

export const AppPermissionsPromptModal: React.FC<AppPermissionsPromptModalProps> = ({
  isOpen,
  onAllowComplete,
  onDeny,
  syncLocationOnGrant = true,
}) => {
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const isNative = Capacitor.isNativePlatform();
  const visibleItems = PERMISSION_ITEMS.filter((item) => !item.nativeOnly || isNative);

  const handleAllow = async () => {
    setBusy(true);
    try {
      const result = await requestAllAppPermissions();
      if (syncLocationOnGrant && result.location === 'granted') {
        void getCoarseCoordinatesSafe()
          .then((coords) => {
            if (coords) return syncCoarseGpsLocationApi(coords.lat, coords.lng);
            return false;
          })
          .catch(() => {});
      }
    } catch {
      // Non-blocking fallback
    } finally {
      setBusy(false);
      onAllowComplete();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-permissions-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 text-center space-y-2 border-b border-neutral-100 dark:border-neutral-800">
          <div className="w-12 h-12 rounded-2xl bg-blue-600/12 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2
            id="app-permissions-title"
            className="text-lg font-extrabold text-neutral-900 dark:text-white tracking-tight"
          >
            Allow LiveConnect Permissions
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
            Allow these permissions so calls, notifications, and friend discovery work seamlessly right away. You can change them anytime in Settings.
          </p>
        </div>

        {/* Clean hairline-divided permission list */}
        <div className="px-6 py-2 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.key} className="py-3 flex items-center gap-3.5">
                <div className="w-9 h-9 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 leading-tight">
                    {item.title}
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 leading-snug">
                    {item.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Stacked vertical actions: Allow on top, Deny below */}
        <div className="px-6 pt-3 pb-6 border-t border-neutral-100 dark:border-neutral-800 flex flex-col gap-2.5 bg-neutral-50/60 dark:bg-neutral-900">
          <button
            type="button"
            disabled={busy}
            onClick={handleAllow}
            className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white text-sm font-bold shadow-md shadow-blue-600/20 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{busy ? 'Requesting Permissions...' : 'Allow'}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onDeny}
            className="w-full min-h-[48px] py-3 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800/70 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-200 text-sm font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            Deny
          </button>
        </div>
      </div>
    </div>
  );
};
