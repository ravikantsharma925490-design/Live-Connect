import { Profile } from '@/src/types';

const PROFILES_CACHE_KEY = 'liveconnect_cached_profiles';

export function loadCachedProfiles(): Record<string, Profile> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PROFILES_CACHE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveCachedProfile(profile?: Profile | null) {
  if (typeof window === 'undefined' || !profile?.id) return;
  try {
    const current = loadCachedProfiles();
    current[profile.id] = {
      ...current[profile.id],
      ...profile,
    };
    localStorage.setItem(PROFILES_CACHE_KEY, JSON.stringify(current));
  } catch {
    // ignore
  }
}

export function saveMultipleCachedProfiles(profiles: Profile[]) {
  if (typeof window === 'undefined' || !Array.isArray(profiles) || profiles.length === 0) return;
  try {
    const current = loadCachedProfiles();
    profiles.forEach((p) => {
      if (p?.id) {
        current[p.id] = {
          ...current[p.id],
          ...p,
        };
      }
    });
    localStorage.setItem(PROFILES_CACHE_KEY, JSON.stringify(current));
  } catch {
    // ignore
  }
}
