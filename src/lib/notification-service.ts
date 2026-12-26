import { Capacitor, registerPlugin } from '@capacitor/core';
import { audioTones, isVibrationSettingEnabled } from './audio-tones';

export type NotificationCategory = 'call' | 'message' | 'friend' | 'alert';

export interface PushNotificationPayload {
  title: string;
  body: string;
  icon?: string;
  tag?: string;
  category?: NotificationCategory;
  silent?: boolean;
  data?: any;
  onClick?: () => void;
}

interface NativeNotificationsPluginInterface {
  showNotification(options: {
    title: string;
    body: string;
    category: NotificationCategory;
    playSound: boolean;
    vibrate: boolean;
    tag?: string;
  }): Promise<{ shown: boolean; id?: number }>;
  cancelCallNotifications(): Promise<{ cancelled: boolean }>;
}

const NativeNotifications = registerPlugin<NativeNotificationsPluginInterface>('NativeNotifications');

type NotificationListener = (payload: PushNotificationPayload) => void;

type SwUpdateListener = (hasUpdate: boolean) => void;

class NotificationService {
  private listeners: Set<NotificationListener> = new Set();
  private swUpdateListeners: Set<SwUpdateListener> = new Set();
  private swRegistration: ServiceWorkerRegistration | null = null;
  private hasWaitingUpdate = false;
  private reloadingForSwUpdate = false;

  constructor() {
    this.initServiceWorker();
  }

  private notifySwUpdateListeners(hasUpdate: boolean) {
    this.hasWaitingUpdate = hasUpdate;
    this.swUpdateListeners.forEach((cb) => {
      try {
        cb(hasUpdate);
      } catch {
        // ignore subscriber errors
      }
    });
  }

  // Register service worker for modern browser & mobile push compatibility + PWA lifecycle
  private async initServiceWorker() {
    if (Capacitor.isNativePlatform()) {
      return;
    }
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (this.reloadingForSwUpdate) {
            this.reloadingForSwUpdate = false;
            window.location.reload();
          }
        });

        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        this.swRegistration = reg;

        if (reg.waiting && navigator.serviceWorker.controller) {
          this.notifySwUpdateListeners(true);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              this.notifySwUpdateListeners(true);
            }
          });
        });
      } catch {
        // Fallback to standard Notification API
      }
    }
  }

  subscribeSwUpdate(listener: SwUpdateListener): () => void {
    this.swUpdateListeners.add(listener);
    listener(this.hasWaitingUpdate);
    return () => {
      this.swUpdateListeners.delete(listener);
    };
  }

  applySwUpdate(): boolean {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return false;
    const waiting = this.swRegistration?.waiting;
    if (!waiting) return false;
    this.reloadingForSwUpdate = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return true;
  }

  // Check current permission state
  getPermissionStatus(): 'granted' | 'denied' | 'default' | 'unsupported' {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    return Notification.permission;
  }

  // Check if push notifications are enabled in local storage
  isPushEnabled(): boolean {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('liveconnect_perm_notif') === 'true';
  }

  isVibrationEnabled(): boolean {
    return isVibrationSettingEnabled();
  }

  setVibrationEnabled(enabled: boolean): void {
    if (typeof window !== 'undefined') {
      localStorage.setItem('liveconnect_perm_vibration', enabled ? 'true' : 'false');
    }
    if (!enabled) {
      audioTones.stopVibration();
    }
  }

  cancelCallNotifications(): void {
    audioTones.stopVibration();
    if (Capacitor.isNativePlatform()) {
      NativeNotifications.cancelCallNotifications().catch(() => {});
    }
  }

  // Request permission from browser
  async requestPermission(): Promise<boolean> {
    if (typeof window === 'undefined') return false;

    if (!('Notification' in window)) {
      localStorage.setItem('liveconnect_perm_notif', 'true');
      return true;
    }

    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        localStorage.setItem('liveconnect_perm_notif', 'true');
        return true;
      } else if (permission === 'denied') {
        localStorage.setItem('liveconnect_perm_notif', 'false');
        return false;
      } else {
        localStorage.setItem('liveconnect_perm_notif', 'false');
        return false;
      }
    } catch {
      localStorage.setItem('liveconnect_perm_notif', 'true');
      return true;
    }
  }

  // Disable push notifications
  disablePush(): void {
    if (typeof window !== 'undefined') {
      localStorage.setItem('liveconnect_perm_notif', 'false');
    }
  }

  // Send a push notification (in-app heads-up + native Android / browser system alert)
  async sendNotification(payload: PushNotificationPayload): Promise<boolean> {
    const isEnabled = this.isPushEnabled();
    if (!isEnabled) {
      return false;
    }

    const category: NotificationCategory =
      payload.category ||
      (payload.title.toLowerCase().includes('call') ? 'call' : 'message');
    const isCall = category === 'call';
    const isForeground =
      typeof document === 'undefined' || document.visibilityState === 'visible';
    const isMsgSoundEnabled =
      typeof window !== 'undefined'
        ? localStorage.getItem('liveconnect_perm_msg_sound') !== 'false'
        : true;
    const isCallSoundEnabled =
      typeof window !== 'undefined'
        ? localStorage.getItem('liveconnect_perm_call_sound') !== 'false'
        : true;
    const isVibeEnabled = this.isVibrationEnabled();

    // 1. In-app sound & vibration (never play message chime on incoming calls!)
    if (!payload.silent && !isCall) {
      if (isMsgSoundEnabled && (isForeground || !Capacitor.isNativePlatform())) {
        audioTones.playMessageNotificationSound();
      }
      if (isVibeEnabled && (isForeground || !Capacitor.isNativePlatform())) {
        audioTones.triggerNotificationVibration();
      }
    }

    // 2. Emit in-app Heads-up banner
    this.notifyInAppListeners(payload);

    // 3. Native Android Notification (avoid double sound/vibration when foreground JS already plays it)
    if (Capacitor.isNativePlatform()) {
      try {
        const shouldNativeSound = !payload.silent && !isForeground && (isCall ? isCallSoundEnabled : isMsgSoundEnabled);
        const shouldNativeVibe = !payload.silent && !isForeground && isVibeEnabled;
        await NativeNotifications.showNotification({
          title: payload.title,
          body: payload.body,
          category,
          playSound: shouldNativeSound,
          vibrate: shouldNativeVibe,
          tag: payload.tag,
        });
        return true;
      } catch {
        // Fallback silently to in-app banner
      }
      return true;
    }

    // 4. Native Browser / PWA Notification
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        if (this.swRegistration && 'showNotification' in this.swRegistration) {
          await this.swRegistration.showNotification(payload.title, {
            body: payload.body,
            icon: payload.icon || '/icon.svg',
            badge: '/icon.svg',
            tag: payload.tag || 'liveconnect-notification',
            data: payload.data,
          });
          return true;
        }

        const n = new Notification(payload.title, {
          body: payload.body,
          icon: payload.icon || '/icon.svg',
          tag: payload.tag || 'liveconnect-notification',
          data: payload.data,
        });

        if (payload.onClick) {
          n.onclick = () => {
            window.focus();
            payload.onClick?.();
            n.close();
          };
        }

        return true;
      } catch (err) {
        console.warn('Native push notification error, fallback to in-app notification:', err);
      }
    }

    return true;
  }

  // Subscribe to in-app push banner notifications
  subscribeInApp(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyInAppListeners(payload: PushNotificationPayload) {
    this.listeners.forEach((listener) => {
      try {
        listener(payload);
      } catch (e) {
        console.error('Error in in-app notification listener:', e);
      }
    });
  }
}

export const notificationService = new NotificationService();
