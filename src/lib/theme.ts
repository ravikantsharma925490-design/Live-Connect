export type AppThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'theme';
export const THEME_CHANGE_EVENT = 'liveconnect_theme_changed';

export function getSavedThemeMode(): AppThemeMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // ignore storage read errors
  }
  return null;
}

export function isDarkThemeEnabled(): boolean {
  const saved = getSavedThemeMode();
  if (saved) return saved === 'dark';
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('dark');
  }
  return false;
}

export function applyAppTheme(dark: boolean, persist = true): boolean {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', dark ? '#03050c' : '#fafafa');
    }
  }

  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
    } catch {
      // ignore storage write errors
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { isDark: dark } }));
  }

  return dark;
}

export function initAppTheme(): boolean {
  const saved = getSavedThemeMode();
  const dark = saved
    ? saved === 'dark'
    : typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  return applyAppTheme(dark, false);
}
