import React, { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Info, Flag } from 'lucide-react';
import {
  ADS_BANNER_HTML_DESKTOP,
  ADS_BANNER_HTML_MOBILE,
  ADS_ENABLED,
  ADS_EVERY_N_CALLS,
  ADS_MIN_CALL_DURATION_SECONDS,
} from '@/src/config/ads';

export type CallEndedAdCallStatus = 'ended' | 'missed' | 'rejected' | 'cancelled' | 'failed';

export interface CallEndedAdProps {
  callId: string;
  callStatus: CallEndedAdCallStatus;
  durationSeconds: number;
  onReportAd?: () => void;
}

const CALL_AD_COUNTER_KEY = 'liveconnect_call_ended_ad_count';

// Prevent double-counting or showing more than once for the same callId across re-renders
const callAdDecisions = new Map<string, boolean>();

// ISO 3166-1 alpha-2 codes for EEA (27 EU + IS, LI, NO), UK (+ Crown dependencies), and Switzerland
const EEA_UK_CH_REGIONS = new Set<string>([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO',
  'GB', 'UK', 'GG', 'JE', 'IM', 'GI',
  'CH',
]);

// Best-effort IANA timezone check for EEA, UK, and Switzerland
const EEA_UK_CH_TIMEZONES = new Set<string>([
  'Europe/Amsterdam',
  'Europe/Athens',
  'Europe/Berlin',
  'Europe/Bratislava',
  'Europe/Brussels',
  'Europe/Bucharest',
  'Europe/Budapest',
  'Europe/Busingen',
  'Europe/Copenhagen',
  'Europe/Dublin',
  'Europe/Gibraltar',
  'Europe/Guernsey',
  'Europe/Helsinki',
  'Europe/Isle_of_Man',
  'Europe/Jersey',
  'Europe/Lisbon',
  'Europe/Ljubljana',
  'Europe/London',
  'Europe/Luxembourg',
  'Europe/Madrid',
  'Europe/Malta',
  'Europe/Mariehamn',
  'Europe/Nicosia',
  'Asia/Nicosia',
  'Europe/Oslo',
  'Europe/Paris',
  'Europe/Prague',
  'Europe/Riga',
  'Europe/Rome',
  'Europe/Sofia',
  'Europe/Stockholm',
  'Europe/Tallinn',
  'Europe/Vaduz',
  'Europe/Vienna',
  'Europe/Vilnius',
  'Europe/Warsaw',
  'Europe/Zagreb',
  'Europe/Zurich',
  'Atlantic/Azores',
  'Atlantic/Canary',
  'Atlantic/Madeira',
  'Atlantic/Reykjavik',
  'Arctic/Longyearbyen',
  'Europe/Ceuta',
  'America/Guadeloupe',
  'America/Martinique',
  'America/Cayenne',
  'Indian/Reunion',
  'Indian/Mayotte',
]);

function extractLocaleRegion(localeTag: string): string | null {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Locale === 'function') {
      const parsed = new Intl.Locale(localeTag);
      if (parsed.region) return parsed.region.toUpperCase();
    }
  } catch {
    // Fallback regex parsing below
  }
  const match = String(localeTag || '').match(/[-_]([a-zA-Z]{2})(?:$|[-_])/);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Best-effort check for EEA, UK, or Switzerland users via browser Intl APIs.
 * Without an explicit GDPR/ePrivacy consent mechanism, ads are suppressed in these regions.
 */
export function isEeaUkOrSwitzerlandUser(): boolean {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    const tz = resolved?.timeZone || '';
    if (tz && EEA_UK_CH_TIMEZONES.has(tz)) {
      return true;
    }

    const localeCandidates: string[] = [];
    if (resolved?.locale) localeCandidates.push(resolved.locale);
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
        localeCandidates.push(navigator.languages[0]);
      } else if (navigator.language) {
        localeCandidates.push(navigator.language);
      }
    }

    for (const loc of localeCandidates) {
      const region = extractLocaleRegion(loc);
      if (region && EEA_UK_CH_REGIONS.has(region)) {
        return true;
      }
    }
    return false;
  } catch {
    // Fail closed if environment cannot determine region safely
    return true;
  }
}

function shouldDisplayAdForCompletedCall(
  callId: string,
  callStatus: CallEndedAdCallStatus,
  durationSeconds: number,
  activeBannerHtml: string
): boolean {
  if (!ADS_ENABLED || !activeBannerHtml.trim()) {
    return false;
  }
  if (typeof window === 'undefined' || Capacitor.isNativePlatform()) {
    return false;
  }
  if (!callId || callStatus !== 'ended' || durationSeconds < ADS_MIN_CALL_DURATION_SECONDS) {
    return false;
  }
  if (callAdDecisions.has(callId)) {
    return Boolean(callAdDecisions.get(callId));
  }

  let decision = false;
  if (!isEeaUkOrSwitzerlandUser()) {
    try {
      const prevRaw = window.localStorage.getItem(CALL_AD_COUNTER_KEY);
      const prevCount = prevRaw ? parseInt(prevRaw, 10) : 0;
      const safePrev = Number.isFinite(prevCount) && prevCount >= 0 ? prevCount : 0;
      const nextCount = safePrev + 1;
      window.localStorage.setItem(CALL_AD_COUNTER_KEY, String(nextCount));
      const cadence = Math.max(1, Math.floor(ADS_EVERY_N_CALLS));
      decision = nextCount % cadence === 0;
    } catch {
      decision = false;
    }
  }

  callAdDecisions.set(callId, decision);
  if (callAdDecisions.size > 100) {
    const firstKey = callAdDecisions.keys().next().value;
    if (firstKey) callAdDecisions.delete(firstKey);
  }
  return decision;
}

/**
 * Builds an isolated HTML document for the sandboxed srcdoc iframe.
 * Receives zero user IDs, usernames, phone numbers, or call details.
 * Note: server.ts also exposes a dedicated /ad-frame route with route-scoped CSP
 * if a strict global CSP is added in the future and src="/ad-frame" is needed.
 */
function buildSandboxedAdSrcDoc(bannerHtml: string): string {
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<style>',
    'html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; display: flex; align-items: center; justify-content: center; }',
    '</style>',
    '</head>',
    `<body>${bannerHtml}</body>`,
    '</html>',
  ].join('');
}

export const CallEndedAd: React.FC<CallEndedAdProps> = ({
  callId,
  callStatus,
  durationSeconds,
  onReportAd,
}) => {
  const [showWhyInfo, setShowWhyInfo] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= 400;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 400px)');
    setIsDesktopViewport(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const activeBannerHtml = isDesktopViewport ? ADS_BANNER_HTML_DESKTOP : ADS_BANNER_HTML_MOBILE;

  const shouldRender = useMemo(
    () => shouldDisplayAdForCompletedCall(callId, callStatus, durationSeconds, activeBannerHtml),
    [callId, callStatus, durationSeconds, activeBannerHtml]
  );

  const srcDoc = useMemo(() => {
    if (!shouldRender) return '';
    return buildSandboxedAdSrcDoc(activeBannerHtml);
  }, [shouldRender, activeBannerHtml]);

  if (!shouldRender) {
    return null;
  }

  return (
    <div className="mt-6 w-full flex flex-col items-center">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mb-1.5 select-none">
        Advertisement
      </span>

      <div
        className={
          isDesktopViewport
            ? 'w-[300px] h-[250px] max-w-full rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 bg-neutral-100/80 dark:bg-neutral-950/80 flex items-center justify-center shadow-xs'
            : 'w-[320px] h-[50px] max-w-full rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 bg-neutral-100/80 dark:bg-neutral-950/80 flex items-center justify-center shadow-xs'
        }
      >
        <iframe
          key={isDesktopViewport ? 'desktop-300x250' : 'mobile-320x50'}
          title="Advertisement"
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          loading="lazy"
          scrolling="no"
          className="w-full h-full border-0 block"
        />
      </div>

      <div className="mt-2 flex items-center justify-center gap-3 text-[11px] text-neutral-500 dark:text-neutral-400">
        <button
          type="button"
          onClick={() => setShowWhyInfo((prev) => !prev)}
          className="inline-flex items-center gap-1 hover:text-neutral-800 dark:hover:text-neutral-200 underline-offset-2 hover:underline cursor-pointer"
        >
          <Info className="w-3 h-3" />
          <span>Why this ad?</span>
        </button>

        {onReportAd && (
          <>
            <span aria-hidden="true">•</span>
            <button
              type="button"
              onClick={onReportAd}
              className="inline-flex items-center gap-1 hover:text-rose-600 dark:hover:text-rose-400 underline-offset-2 hover:underline cursor-pointer"
            >
              <Flag className="w-3 h-3" />
              <span>Report ad</span>
            </button>
          </>
        )}
      </div>

      {showWhyInfo && (
        <div className="mt-2 max-w-[300px] p-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700 text-[11px] text-neutral-600 dark:text-neutral-300 leading-relaxed text-center">
          <p>
            Limited ads after calls help keep LiveConnect free. No chat messages, call media, or profile details are shared with advertisers.
          </p>
          {onReportAd && (
            <button
              type="button"
              onClick={onReportAd}
              className="mt-1.5 text-sky-600 dark:text-sky-400 font-semibold hover:underline cursor-pointer"
            >
              Report an issue with this ad
            </button>
          )}
        </div>
      )}
    </div>
  );
};
