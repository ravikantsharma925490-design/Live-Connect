import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';

interface PasskeyNativePlugin {
  isSupported(): Promise<{ supported: boolean; sdkInt?: number }>;
  getDeviceInfo(): Promise<{
    manufacturer?: string;
    model?: string;
    deviceName?: string;
    platform?: string;
    sdkInt?: number;
  }>;
  getSigningFingerprint(): Promise<{ fingerprint: string }>;
  createPasskey(options: { optionsJson: string }): Promise<{ responseJson: string }>;
  getPasskey(options: { optionsJson: string }): Promise<{ responseJson: string }>;
}

const PasskeyNative = registerPlugin<PasskeyNativePlugin>('Passkey');

const DEVICE_LABEL_CACHE_KEY = 'liveconnect_device_label_cache';
let cachedAndroidDeviceName: string | null = null;

export function isAndroidNativeApp(): boolean {
  return typeof window !== 'undefined' && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function getClientPlatform(): string {
  if (typeof window === 'undefined') return 'web';
  if (Capacitor.isNativePlatform()) {
    return Capacitor.getPlatform() || 'android';
  }
  return 'web';
}

function parseBrowserDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = 'Device';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return `${browser} on ${os}`;
}

export function getCachedDeviceLabel(): string {
  if (cachedAndroidDeviceName) return cachedAndroidDeviceName;
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem(DEVICE_LABEL_CACHE_KEY);
      if (saved) {
        if (isAndroidNativeApp()) {
          cachedAndroidDeviceName = saved;
        }
        return saved;
      }
    } catch {}
  }
  return isAndroidNativeApp() ? 'Android App' : parseBrowserDeviceLabel();
}

export async function initClientDeviceMetadata(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (isAndroidNativeApp()) {
    try {
      const info = await PasskeyNative.getDeviceInfo();
      if (info?.deviceName) {
        cachedAndroidDeviceName = info.deviceName;
        try {
          localStorage.setItem(DEVICE_LABEL_CACHE_KEY, info.deviceName);
        } catch {}
      }
    } catch {
      // Fallback safely
    }
    return;
  }
  try {
    localStorage.setItem(DEVICE_LABEL_CACHE_KEY, parseBrowserDeviceLabel());
  } catch {}
}

export async function isPasskeySupportedOnDevice(): Promise<{
  supported: boolean;
  isAndroidNative: boolean;
}> {
  if (isAndroidNativeApp()) {
    try {
      const res = await PasskeyNative.isSupported();
      return { supported: Boolean(res?.supported), isAndroidNative: true };
    } catch {
      return { supported: false, isAndroidNative: true };
    }
  }
  const supported =
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    browserSupportsWebAuthn();
  return { supported, isAndroidNative: false };
}

export async function registerPasskeyClient(optionsJSON: any): Promise<any> {
  if (isAndroidNativeApp()) {
    const res = await PasskeyNative.createPasskey({
      optionsJson: JSON.stringify(optionsJSON),
    });
    if (!res?.responseJson) {
      throw new Error('Device did not return a passkey registration response.');
    }
    return JSON.parse(res.responseJson);
  }
  return await startRegistration({ optionsJSON });
}

export async function authenticatePasskeyClient(optionsJSON: any): Promise<any> {
  if (isAndroidNativeApp()) {
    const res = await PasskeyNative.getPasskey({
      optionsJson: JSON.stringify(optionsJSON),
    });
    if (!res?.responseJson) {
      throw new Error('Device did not return a passkey sign-in response.');
    }
    return JSON.parse(res.responseJson);
  }
  return await startAuthentication({ optionsJSON });
}

export async function getAndroidSigningFingerprint(): Promise<string | null> {
  if (!isAndroidNativeApp()) return null;
  try {
    const res = await PasskeyNative.getSigningFingerprint();
    return res?.fingerprint || null;
  } catch {
    return null;
  }
}
