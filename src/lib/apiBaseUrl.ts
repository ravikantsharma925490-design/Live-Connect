import { Capacitor } from '@capacitor/core';

const SERVER_PATH_PREFIXES = ['/api', '/uploads'] as const;

export function isRelativeServerPath(value: string): boolean {
  if (!value || typeof value !== 'string') return false;
  return SERVER_PATH_PREFIXES.some(
    (prefix) =>
      value === prefix ||
      value.startsWith(`${prefix}/`) ||
      value.startsWith(`${prefix}?`) ||
      value.startsWith(`${prefix}#`)
  );
}

const DEFAULT_NATIVE_API_BASE_URL = 'https://live-connect-qh01.onrender.com';

const LOCAL_PREVIEW_HOST_SUFFIXES = ['.run.app'] as const;

function isLocalOrPreviewHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '[::1]' ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }
  return LOCAL_PREVIEW_HOST_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function normalizeHttpOrigin(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed || (!trimmed.startsWith('https://') && !trimmed.startsWith('http://'))) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getNativeApiBaseUrl(): string {
  const raw = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  const validOrigin = normalizeHttpOrigin(raw);

  try {
    if (Capacitor.isNativePlatform()) {
      return validOrigin ? raw : DEFAULT_NATIVE_API_BASE_URL;
    }
  } catch {
    // Fall through to web check
  }

  // On web builds hosted separately from the Express API (e.g., Cloudflare Pages),
  // route /api and /uploads requests to VITE_API_BASE_URL. Keep same-origin relative
  // paths on local dev servers, AI Studio preview hosts, and when served from the API origin itself.
  if (!validOrigin || typeof window === 'undefined' || !window.location) {
    return '';
  }

  if (isLocalOrPreviewHost(window.location.hostname)) {
    return '';
  }

  if (validOrigin === window.location.origin) {
    return '';
  }

  return raw;
}

export function resolveServerUrl<T extends string | null | undefined>(url: T): T {
  if (typeof url !== 'string' || !url) return url;

  const baseUrl = getNativeApiBaseUrl();
  if (!baseUrl) return url;

  if (isRelativeServerPath(url)) {
    return `${baseUrl}${url}` as T;
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (url.startsWith(`${origin}/`)) {
      const rel = url.slice(origin.length);
      if (isRelativeServerPath(rel)) {
        return `${baseUrl}${rel}` as T;
      }
    }
  }

  return url;
}

export function resolveWebSocketUrl(url: string): string {
  const resolved = resolveServerUrl(url);
  if (resolved !== url) {
    if (resolved.startsWith('https://')) {
      return `wss://${resolved.slice('https://'.length)}`;
    }
    if (resolved.startsWith('http://')) {
      return `ws://${resolved.slice('http://'.length)}`;
    }
  }
  return resolved;
}

const PATCH_FLAG = '__liveconnectNativeNetworkPatched';

export function installNativeNetworkPatch(): void {
  if (typeof window === 'undefined') return;
  const win = window as any;
  if (win[PATCH_FLAG]) return;

  const baseUrl = getNativeApiBaseUrl();
  if (!baseUrl) return;

  win[PATCH_FLAG] = true;

  // 1. Patch global fetch
  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch.bind(window);
    const wrappedFetch: typeof window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input === 'string') {
        return originalFetch(resolveServerUrl(input), init);
      }
      if (input instanceof URL) {
        const rawStr = input.toString();
        const nextStr = resolveServerUrl(rawStr);
        return originalFetch(nextStr === rawStr ? input : nextStr, init);
      }
      if (typeof Request !== 'undefined' && input instanceof Request) {
        const nextUrl = resolveServerUrl(input.url);
        if (nextUrl !== input.url) {
          return originalFetch(new Request(nextUrl, input), init);
        }
      }
      return originalFetch(input, init);
    };
    window.fetch = Object.assign(wrappedFetch, originalFetch);
  }

  // 2. Patch XMLHttpRequest.prototype.open
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype?.open) {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ) {
      const nextUrl =
        typeof url === 'string'
          ? resolveServerUrl(url)
          : url instanceof URL
            ? resolveServerUrl(url.toString())
            : url;
      if (async === undefined) {
        return originalOpen.call(this, method, nextUrl as any, true);
      }
      return originalOpen.call(this, method, nextUrl as any, async, username ?? null, password ?? null);
    };
  }

  // 3. Patch EventSource
  if (typeof window.EventSource === 'function') {
    const OriginalEventSource = window.EventSource;
    const WrappedEventSource = function (url: string | URL, eventSourceInitDict?: EventSourceInit) {
      const rawStr = typeof url === 'string' ? url : url.toString();
      return new OriginalEventSource(resolveServerUrl(rawStr), eventSourceInitDict);
    } as unknown as typeof EventSource;
    WrappedEventSource.prototype = OriginalEventSource.prototype;
    Object.defineProperties(WrappedEventSource, {
      CONNECTING: { value: OriginalEventSource.CONNECTING },
      OPEN: { value: OriginalEventSource.OPEN },
      CLOSED: { value: OriginalEventSource.CLOSED },
    });
    window.EventSource = WrappedEventSource;
  }

  // 4. Patch WebSocket
  if (typeof window.WebSocket === 'function') {
    const OriginalWebSocket = window.WebSocket;
    const WrappedWebSocket = function (url: string | URL, protocols?: string | string[]) {
      const rawStr = typeof url === 'string' ? url : url.toString();
      const nextUrl = resolveWebSocketUrl(rawStr);
      return protocols !== undefined
        ? new OriginalWebSocket(nextUrl, protocols)
        : new OriginalWebSocket(nextUrl);
    } as unknown as typeof WebSocket;
    WrappedWebSocket.prototype = OriginalWebSocket.prototype;
    Object.defineProperties(WrappedWebSocket, {
      CONNECTING: { value: OriginalWebSocket.CONNECTING },
      OPEN: { value: OriginalWebSocket.OPEN },
      CLOSING: { value: OriginalWebSocket.CLOSING },
      CLOSED: { value: OriginalWebSocket.CLOSED },
    });
    window.WebSocket = WrappedWebSocket;
  }
}
