import { useCallback, useEffect, useState } from 'react';
import { notificationService } from '@/src/lib/notification-service';
import { isCapacitor, isPWAInstalled } from '@/src/lib/platform';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

const DISMISS_STORAGE_KEY = 'lc_pwa_install_banner_dismissed_at';
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let sharedDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptSubscribers = new Set<(prompt: BeforeInstallPromptEvent | null) => void>();

function notifyPromptSubscribers() {
  promptSubscribers.forEach((cb) => {
    try {
      cb(sharedDeferredPrompt);
    } catch {
      // ignore
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    if (isCapacitor() || isPWAInstalled()) return;
    event.preventDefault();
    sharedDeferredPrompt = event as BeforeInstallPromptEvent;
    notifyPromptSubscribers();
  });

  window.addEventListener('appinstalled', () => {
    sharedDeferredPrompt = null;
    notifyPromptSubscribers();
  });
}

function isBannerCurrentlyDismissed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

export function usePwaLifecycle() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    sharedDeferredPrompt
  );
  const [installed, setInstalled] = useState<boolean>(() => isPWAInstalled());
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => isBannerCurrentlyDismissed());
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(false);

  const isNative = isCapacitor();

  useEffect(() => {
    const handlePromptChange = (prompt: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(prompt);
    };
    promptSubscribers.add(handlePromptChange);

    const handleInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
    };

    const standaloneQuery =
      typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const wcoQuery =
      typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(display-mode: window-controls-overlay)')
        : null;

    const handleDisplayModeChange = () => {
      setInstalled(isPWAInstalled());
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('appinstalled', handleInstalled);
      standaloneQuery?.addEventListener?.('change', handleDisplayModeChange);
      wcoQuery?.addEventListener?.('change', handleDisplayModeChange);
    }

    const unsubSw = notificationService.subscribeSwUpdate((hasUpdate) => {
      setUpdateAvailable(hasUpdate);
    });

    return () => {
      promptSubscribers.delete(handlePromptChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('appinstalled', handleInstalled);
        standaloneQuery?.removeEventListener?.('change', handleDisplayModeChange);
        wcoQuery?.removeEventListener?.('change', handleDisplayModeChange);
      }
      unsubSw();
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!sharedDeferredPrompt) {
      return 'unavailable';
    }
    try {
      await sharedDeferredPrompt.prompt();
      const choice = await sharedDeferredPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        sharedDeferredPrompt = null;
        setDeferredPrompt(null);
        setInstalled(true);
      }
      return choice?.outcome || 'dismissed';
    } catch {
      return 'unavailable';
    }
  }, []);

  const dismissInstallBanner = useCallback(() => {
    setBannerDismissed(true);
    try {
      localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore storage errors
    }
  }, []);

  const applyUpdate = useCallback(() => {
    notificationService.applySwUpdate();
  }, []);

  const dismissUpdateToast = useCallback(() => {
    setUpdateAvailable(false);
  }, []);

  const canPromptInstall = Boolean(deferredPrompt) && !installed && !isNative;
  const showInstallBanner = canPromptInstall && !bannerDismissed;

  return {
    isNative,
    isInstalled: installed,
    canPromptInstall,
    showInstallBanner,
    promptInstall,
    dismissInstallBanner,
    updateAvailable,
    applyUpdate,
    dismissUpdateToast,
  };
}
