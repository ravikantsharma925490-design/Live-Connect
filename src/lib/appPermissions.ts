import { Capacitor, registerPlugin } from '@capacitor/core';

export type AppPermissionKey =
  | 'notifications'
  | 'microphone'
  | 'camera'
  | 'contacts'
  | 'location'
  | 'bluetooth';

export type AppPermissionStatus = 'granted' | 'denied' | 'prompt' | 'unsupported';

export type AppPermissionsMap = Record<AppPermissionKey, AppPermissionStatus>;

interface AppPermissionsNativePlugin {
  checkAllPermissions(): Promise<AppPermissionsMap>;
  requestAllPermissions(): Promise<AppPermissionsMap>;
  requestSinglePermission(options: { permission: AppPermissionKey }): Promise<{
    status: AppPermissionStatus;
    all: AppPermissionsMap;
  }>;
  openAppSettings(): Promise<{ opened: boolean; error?: string }>;
}

const NativeAppPermissions = registerPlugin<AppPermissionsNativePlugin>('AppPermissions');

const PROMPT_DONE_PREFIX = 'liveconnect_app_permissions_prompted_v1_';

export const DEFAULT_APP_PERMISSIONS: AppPermissionsMap = {
  notifications: 'prompt',
  microphone: 'prompt',
  camera: 'prompt',
  contacts: 'prompt',
  location: 'prompt',
  bluetooth: 'prompt',
};

function syncLocalPermissionFlags(map: AppPermissionsMap): void {
  if (typeof window === 'undefined') return;
  try {
    if (map.microphone === 'granted') {
      localStorage.setItem('liveconnect_perm_mic', 'true');
    } else if (map.microphone === 'denied') {
      localStorage.setItem('liveconnect_perm_mic', 'false');
    }

    if (map.camera === 'granted') {
      localStorage.setItem('liveconnect_perm_cam', 'true');
    } else if (map.camera === 'denied') {
      localStorage.setItem('liveconnect_perm_cam', 'false');
    }

    if (map.notifications === 'granted') {
      localStorage.setItem('liveconnect_perm_notif', 'true');
    } else if (map.notifications === 'denied') {
      localStorage.setItem('liveconnect_perm_notif', 'false');
    }
  } catch {
    // Ignore storage quota / private mode issues
  }
}

export function isAppPermissionsPromptDone(userId?: string): boolean {
  if (typeof window === 'undefined') return true;
  try {
    if (userId && localStorage.getItem(`${PROMPT_DONE_PREFIX}${userId}`) === '1') {
      return true;
    }
    return localStorage.getItem(`${PROMPT_DONE_PREFIX}global`) === '1';
  } catch {
    return true;
  }
}

export function markAppPermissionsPromptDone(userId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PROMPT_DONE_PREFIX}global`, '1');
    if (userId) {
      localStorage.setItem(`${PROMPT_DONE_PREFIX}${userId}`, '1');
      localStorage.setItem(`liveconnect_loc_prompt_done_${userId}`, '1');
    }
  } catch {
    // Ignore storage issues
  }
}

async function queryBrowserPermission(
  name: 'microphone' | 'camera' | 'geolocation'
): Promise<AppPermissionStatus> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'prompt';
  }
  try {
    const res = await navigator.permissions.query({ name: name as PermissionName });
    if (res.state === 'granted') return 'granted';
    if (res.state === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

export async function checkAllAppPermissions(): Promise<AppPermissionsMap> {
  if (Capacitor.isNativePlatform()) {
    try {
      const map = await NativeAppPermissions.checkAllPermissions();
      syncLocalPermissionFlags(map);
      return map;
    } catch {
      return { ...DEFAULT_APP_PERMISSIONS };
    }
  }

  let notifications: AppPermissionStatus = 'unsupported';
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') notifications = 'granted';
    else if (Notification.permission === 'denied') notifications = 'denied';
    else notifications = 'prompt';
  }

  const [microphone, camera, location] = await Promise.all([
    queryBrowserPermission('microphone'),
    queryBrowserPermission('camera'),
    queryBrowserPermission('geolocation'),
  ]);

  const map: AppPermissionsMap = {
    notifications,
    microphone,
    camera,
    contacts: 'unsupported',
    location,
    bluetooth: 'unsupported',
  };

  if (typeof window !== 'undefined') {
    if (map.microphone === 'prompt' && localStorage.getItem('liveconnect_perm_mic') === 'true') {
      map.microphone = 'granted';
    }
    if (map.camera === 'prompt' && localStorage.getItem('liveconnect_perm_cam') === 'true') {
      map.camera = 'granted';
    }
  }

  syncLocalPermissionFlags(map);
  return map;
}

export async function requestAllAppPermissions(): Promise<AppPermissionsMap> {
  if (Capacitor.isNativePlatform()) {
    try {
      const map = await NativeAppPermissions.requestAllPermissions();
      syncLocalPermissionFlags(map);
      return map;
    } catch {
      return await checkAllAppPermissions();
    }
  }

  // Web / PWA sequential runtime requests
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // Ignore iframe / blocked permission error
    }
  }

  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      stream.getTracks().forEach((t) => t.stop());
      localStorage.setItem('liveconnect_perm_mic', 'true');
      localStorage.setItem('liveconnect_perm_cam', 'true');
    } catch {
      // Try audio & video individually in case device lacks a webcam or one was blocked
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioStream.getTracks().forEach((t) => t.stop());
        localStorage.setItem('liveconnect_perm_mic', 'true');
      } catch {
        localStorage.setItem('liveconnect_perm_mic', 'false');
      }
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({ video: true });
        videoStream.getTracks().forEach((t) => t.stop());
        localStorage.setItem('liveconnect_perm_cam', 'true');
      } catch {
        localStorage.setItem('liveconnect_perm_cam', 'false');
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    await new Promise<void>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        () => resolve(),
        () => resolve(),
        { enableHighAccuracy: false, timeout: 4000, maximumAge: 600000 }
      );
    });
  }

  return await checkAllAppPermissions();
}

export async function requestSingleAppPermission(
  permission: AppPermissionKey
): Promise<{ status: AppPermissionStatus; all: AppPermissionsMap }> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await NativeAppPermissions.requestSinglePermission({ permission });
      syncLocalPermissionFlags(res.all);
      return res;
    } catch {
      const all = await checkAllAppPermissions();
      return { status: all[permission], all };
    }
  }

  if (permission === 'notifications' && typeof window !== 'undefined' && 'Notification' in window) {
    try {
      await Notification.requestPermission();
    } catch {
      // Ignore
    }
  } else if (permission === 'microphone' && navigator.mediaDevices?.getUserMedia) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      localStorage.setItem('liveconnect_perm_mic', 'true');
    } catch {
      localStorage.setItem('liveconnect_perm_mic', 'false');
    }
  } else if (permission === 'camera' && navigator.mediaDevices?.getUserMedia) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      localStorage.setItem('liveconnect_perm_cam', 'true');
    } catch {
      localStorage.setItem('liveconnect_perm_cam', 'false');
    }
  } else if (permission === 'location' && navigator.geolocation) {
    await new Promise<void>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        () => resolve(),
        () => resolve(),
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 600000 }
      );
    });
  }

  const all = await checkAllAppPermissions();
  return { status: all[permission], all };
}

export async function openNativeAppSettings(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const res = await NativeAppPermissions.openAppSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}
