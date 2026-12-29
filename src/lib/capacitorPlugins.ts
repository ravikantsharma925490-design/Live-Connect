import { Capacitor } from '@capacitor/core';
import { Contacts } from '@capacitor-community/contacts';
import { Geolocation } from '@capacitor/geolocation';
import { Share } from '@capacitor/share';

export const LIVECONNECT_INVITE_URL = (
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_URL) ||
  (typeof window !== 'undefined' &&
  window.location?.origin &&
  /^https?:\/\//i.test(window.location.origin) &&
  !window.location.hostname.endsWith('localhost')
    ? window.location.origin
    : 'https://live-connect-qh01.onrender.com')
).replace(/\/+$/, '');

export interface DeviceContactEntry {
  id: string;
  name: string;
  phones: string[];
}

export interface ContactsReadResult {
  status: 'granted' | 'denied' | 'unsupported';
  contacts: DeviceContactEntry[];
  error?: string;
}

export async function readDeviceContactsSafe(): Promise<ContactsReadResult> {
  // On Capacitor native platforms (Android / iOS), use @capacitor-community/contacts
  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await Contacts.requestPermissions();
      if (perm.contacts !== 'granted') {
        return {
          status: 'denied',
          contacts: [],
          error: 'Contacts permission was denied. Please enable Contacts access in your phone settings.',
        };
      }

      const result = await Contacts.getContacts({
        projection: {
          name: true,
          phones: true,
        },
      });

      const normalized: DeviceContactEntry[] = [];
      for (const raw of result.contacts || []) {
        const displayName =
          raw.name?.display ||
          [raw.name?.given, raw.name?.middle, raw.name?.family].filter(Boolean).join(' ').trim() ||
          'Contact';
        const phoneNums = (raw.phones || [])
          .map((p) => (p.number || '').trim())
          .filter((n) => n.replace(/\D/g, '').length >= 7);

        if (phoneNums.length > 0) {
          normalized.push({
            id: raw.contactId || `${displayName}_${normalized.length}`,
            name: displayName,
            phones: Array.from(new Set(phoneNums)),
          });
        }
      }

      return { status: 'granted', contacts: normalized };
    } catch (err: any) {
      return {
        status: 'denied',
        contacts: [],
        error: err?.message || 'Unable to access device contacts.',
      };
    }
  }

  // On Android Chrome / supported PWAs, check Web Contact Picker API if available
  const navAny = typeof navigator !== 'undefined' ? (navigator as any) : null;
  if (navAny?.contacts && typeof navAny.contacts.select === 'function') {
    try {
      const selected = await navAny.contacts.select(['name', 'tel'], { multiple: true });
      const normalized: DeviceContactEntry[] = [];
      for (const item of selected || []) {
        const displayName = (Array.isArray(item.name) ? item.name[0] : item.name) || 'Contact';
        const phoneNums = (Array.isArray(item.tel) ? item.tel : [])
          .map((n: string) => String(n || '').trim())
          .filter((n: string) => n.replace(/\D/g, '').length >= 7);
        if (phoneNums.length > 0) {
          normalized.push({
            id: `web_contact_${normalized.length}`,
            name: displayName,
            phones: Array.from(new Set(phoneNums)),
          });
        }
      }
      return { status: 'granted', contacts: normalized };
    } catch (err: any) {
      if (err?.name === 'SecurityError' || err?.name === 'NotAllowedError') {
        return {
          status: 'denied',
          contacts: [],
          error: 'Contact access was cancelled or denied.',
        };
      }
      return {
        status: 'unsupported',
        contacts: [],
        error: 'Device contacts are only available in the LiveConnect Android app or supported mobile browsers.',
      };
    }
  }

  return {
    status: 'unsupported',
    contacts: [],
    error: 'Reading phone contacts is supported in the LiveConnect Android app.',
  };
}

export async function getCoarseCoordinatesSafe(): Promise<{ lat: number; lng: number } | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await Geolocation.requestPermissions();
      if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
        return null;
      }
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 600000,
      });
      return {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
      };
    } catch {
      return null;
    }
  }

  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
      );
    });
  }

  return null;
}

export async function shareInviteLinkSafe(contactName?: string): Promise<'shared' | 'copied' | 'cancelled'> {
  const text = contactName
    ? `Hey ${contactName}, join me on LiveConnect! ${LIVECONNECT_INVITE_URL}`
    : `Join me on LiveConnect! ${LIVECONNECT_INVITE_URL}`;

  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({
        title: 'Join me on LiveConnect',
        text,
        url: LIVECONNECT_INVITE_URL,
        dialogTitle: 'Invite to LiveConnect',
      });
      return 'shared';
    } catch {
      // Fall through to navigator.share / clipboard
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: 'Join me on LiveConnect',
        text,
        url: LIVECONNECT_INVITE_URL,
      });
      return 'shared';
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      return 'cancelled';
    }
  }

  return 'cancelled';
}
