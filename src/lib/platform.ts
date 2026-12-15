export function isCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const cap = (window as any).Capacitor;
    if (cap && typeof cap.isNativePlatform === 'function') {
      return Boolean(cap.isNativePlatform());
    }
    return window.location?.protocol === 'capacitor:';
  } catch {
    return false;
  }
}

export function isPWAInstalled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    if (window.matchMedia?.('(display-mode: window-controls-overlay)').matches) return true;
    if (window.matchMedia?.('(display-mode: minimal-ui)').matches) return true;
    if ((window.navigator as any)?.standalone === true) return true;
  } catch {
    // ignore media query errors
  }
  return false;
}

export function isWindows(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    const uaDataPlatform = (navigator as any).userAgentData?.platform;
    if (typeof uaDataPlatform === 'string' && /windows/i.test(uaDataPlatform)) {
      return true;
    }
    return /Windows NT|Win64|Win32|WOW64/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

export function isDesktopWindowsBrowser(): boolean {
  return isWindows() && !isCapacitor();
}
