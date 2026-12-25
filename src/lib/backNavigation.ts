import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';

export const BACK_PRIORITY = {
  CALL_GUARD: 110,
  CRITICAL_MODAL: 100, // Step-up security confirm modal
  TOP_OVERLAY: 90, // Image lightbox, translate picker, bubble picker, confirm dialogs, action menus, language modal, legal modal, warnings
  NESTED_MODAL: 80, // Requests sub-view, Report, Verification, Account Status, Blocked Users, Support Tickets, QR Scanner, Profile Modal, Location Prompt, Share Profile
  MODAL: 70, // Add Friends screen, Search modal, Forward modal, Notifications, Settings modal, Join/Create Family, Family Info/Report, Seen By, Call Ended
  PANEL: 60, // Settings & Privacy panel (menu + subviews), Help Center (main + privacy/terms)
  SUB_MODE: 50, // Multi-select mode, Chat search bar, Auth subviews (forgot password / OTP / 2-step), Sign-out inline confirm
  CHAT_VIEW: 40, // Open DM chat or Family chat
  TAB: 20, // Non-home tab -> 'messages' tab
} as const;

export interface BackHandlerOptions {
  /** Whether to push/pop a browser History API sentinel on Web (default: true). */
  syncHistory?: boolean;
  /** Optional Web URL to associate with this history entry (e.g. '/app/help'). */
  url?: string;
  /** Re-arm sentinel when a multi-step component switches sub-step without unmounting. */
  layerKey?: string | number | boolean | null;
}

interface InternalHandler {
  id: string;
  priority: number;
  seq: number;
  onBack: () => boolean | void;
  syncHistory: boolean;
  url?: string;
  poppedByBrowser: boolean;
}

const handlers = new Map<string, InternalHandler>();
let nextSeq = 1;
let nextIdCounter = 1;

// Web history sentinel state (unused on native Android Capacitor)
let sentinelDepth = 0;
let pendingPopSteps = 0;
let microtaskScheduled = false;
let ignorePopStateCount = 0;
let ignorePopResetTimer: ReturnType<typeof setTimeout> | null = null;

// Global platform listeners
let initialized = false;
let rootBackCallback: (() => void) | null = null;
let urlPopStateCallback: ((pathname: string, state: any) => void) | null = null;
let nativeAppModulePromise: Promise<typeof import('@capacitor/app')> | null = null;

function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function getAppModule() {
  if (!nativeAppModulePromise) {
    nativeAppModulePromise = import('@capacitor/app');
  }
  return nativeAppModulePromise;
}

function getSortedHandlers(): InternalHandler[] {
  return Array.from(handlers.values()).sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.seq - a.seq;
  });
}

function flushPendingHistoryPops() {
  microtaskScheduled = false;
  if (typeof window === 'undefined' || isNativePlatform()) {
    pendingPopSteps = 0;
    return;
  }
  if (pendingPopSteps <= 0) return;

  const steps = pendingPopSteps;
  pendingPopSteps = 0;

  try {
    if (window.history && typeof window.history.go === 'function') {
      ignorePopStateCount += 1;
      if (ignorePopResetTimer) clearTimeout(ignorePopResetTimer);
      ignorePopResetTimer = setTimeout(() => {
        ignorePopStateCount = 0;
        ignorePopResetTimer = null;
      }, 450);
      window.history.go(-steps);
    }
  } catch {
    ignorePopStateCount = Math.max(0, ignorePopStateCount - 1);
  }
}

function scheduleHistoryPop(steps = 1) {
  if (typeof window === 'undefined' || isNativePlatform()) return;
  pendingPopSteps += steps;
  if (!microtaskScheduled) {
    microtaskScheduled = true;
    queueMicrotask(flushPendingHistoryPops);
  }
}

function pushHistorySentinel(url?: string) {
  if (typeof window === 'undefined' || isNativePlatform() || !window.history?.pushState) {
    return false;
  }
  // If a close happened in the same React commit, reuse its pending slot instead of back+push thrashing.
  if (pendingPopSteps > 0) {
    pendingPopSteps -= 1;
    sentinelDepth += 1;
    if (url && window.history.replaceState) {
      try {
        window.history.replaceState(
          { ...(window.history.state || {}), __lcSentinel: sentinelDepth },
          '',
          url
        );
      } catch {}
    }
    return true;
  }

  sentinelDepth += 1;
  try {
    const targetUrl = url || window.location.href;
    window.history.pushState(
      { ...(window.history.state || {}), __lcSentinel: sentinelDepth },
      '',
      targetUrl
    );
    return true;
  } catch {
    sentinelDepth = Math.max(0, sentinelDepth - 1);
    return false;
  }
}

/**
 * Trigger the highest-priority registered back handler.
 * Returns true if a handler consumed the event.
 */
export function triggerTopBackHandler(minPriority = 0): boolean {
  const ordered = getSortedHandlers();
  for (const h of ordered) {
    if (h.priority < minPriority) break;
    try {
      const result = h.onBack();
      if (result !== false) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export async function exitCapacitorApp(): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    const { App } = await getAppModule();
    await App.exitApp();
  } catch {}
}

/**
 * Initialize global Android Capacitor `backButton`, Web `popstate`, and `Escape` listeners.
 * Safe to call repeatedly across renders; updates callbacks in place.
 */
export function initBackNavigation(callbacks: {
  onRootBack?: () => void;
  onUrlPopState?: (pathname: string, state: any) => void;
}) {
  rootBackCallback = callbacks.onRootBack || null;
  urlPopStateCallback = callbacks.onUrlPopState || null;

  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // 1. Native Android Hardware Back & Predictive Back Gesture via @capacitor/app
  if (isNativePlatform()) {
    void getAppModule()
      .then(({ App }) => {
        return App.addListener('backButton', () => {
          const consumed = triggerTopBackHandler(0);
          if (!consumed) {
            rootBackCallback?.();
          }
        });
      })
      .catch(() => {});

    // Fallback bridge if any webview environment emits legacy 'backbutton'
    document.addEventListener(
      'backbutton',
      (e: Event) => {
        e.preventDefault();
        const consumed = triggerTopBackHandler(0);
        if (!consumed) {
          rootBackCallback?.();
        }
      },
      true
    );
    return;
  }

  // 2. Web Browser Back Button & Edge Swipe via History API `popstate`
  window.addEventListener('popstate', () => {
    if (ignorePopStateCount > 0) {
      ignorePopStateCount -= 1;
      if (ignorePopStateCount === 0 && ignorePopResetTimer) {
        clearTimeout(ignorePopResetTimer);
        ignorePopResetTimer = null;
      }
      return;
    }

    const ordered = getSortedHandlers();
    const topSyncHandler = ordered.find((h) => h.syncHistory);

    if (sentinelDepth > 0 && topSyncHandler) {
      sentinelDepth = Math.max(0, sentinelDepth - 1);
      topSyncHandler.poppedByBrowser = true;
      try {
        const res = topSyncHandler.onBack();
        // If handler rejected consumption, reset flag
        if (res === false) {
          topSyncHandler.poppedByBrowser = false;
        }
      } catch {
        // already closed or threw; keep flag
      }
      return;
    }

    // Check URL/state sync for route-driven tabs (e.g. /app/search -> /app)
    urlPopStateCallback?.(window.location.pathname, window.history.state);
  });

  // 3. Desktop Web `Escape` key closes active overlays/modals/panels (not tabs)
  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      const consumed = triggerTopBackHandler(BACK_PRIORITY.SUB_MODE);
      if (consumed) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
}

/**
 * Registers an active UI layer onto the unified Back Button stack.
 * Handles Android hardware/gesture back, Web browser back (`popstate`), and `Escape`.
 */
export function useBackHandler(
  active: boolean,
  onBack: () => boolean | void,
  priority: number = BACK_PRIORITY.MODAL,
  options?: BackHandlerOptions
): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const syncHistory = options?.syncHistory ?? true;
  const url = options?.url;
  const layerKey = options?.layerKey ?? null;

  useEffect(() => {
    if (!active) return;

    const id = `bh-${nextIdCounter++}`;
    const entry: InternalHandler = {
      id,
      priority,
      seq: nextSeq++,
      onBack: () => onBackRef.current(),
      syncHistory: !isNativePlatform() && syncHistory,
      url,
      poppedByBrowser: false,
    };

    handlers.set(id, entry);

    let pushedSentinel = false;
    if (entry.syncHistory) {
      pushedSentinel = pushHistorySentinel(url);
    }

    return () => {
      const existing = handlers.get(id);
      handlers.delete(id);

      if (pushedSentinel && existing && !existing.poppedByBrowser && sentinelDepth > 0) {
        sentinelDepth = Math.max(0, sentinelDepth - 1);
        scheduleHistoryPop(1);
      }
    };
  }, [active, priority, syncHistory, url, layerKey]);
}
