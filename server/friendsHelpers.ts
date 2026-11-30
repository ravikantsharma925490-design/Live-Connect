import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type express from 'express';
import geoip from 'geoip-lite';
import { createRequire } from 'module';
import { db, DbProfileRow } from './db';

// Cached ephemeral fallback secret if PHONE_HASH_SECRET is omitted in dev
let ephemeralHashSecret: string | null = null;
let warnedMissingSecret = false;
let cachedClaimSecret: string | null = null;

export function getPhoneHashSecret(): string {
  const configured = (process.env.PHONE_HASH_SECRET || '').trim();
  if (configured) return configured;
  if (!ephemeralHashSecret) {
    ephemeralHashSecret = crypto.randomBytes(32).toString('hex');
  }
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      '[LiveConnect Security] PHONE_HASH_SECRET is not configured. Using ephemeral per-process secret for phone hashing.'
    );
  }
  return ephemeralHashSecret;
}

function getPhoneClaimSecret(): string {
  const configured = (process.env.PHONE_HASH_SECRET || '').trim();
  if (configured) return configured;
  if (cachedClaimSecret) return cachedClaimSecret;
  let projectId = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (!projectId) {
    try {
      const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        projectId = String(parsed?.projectId || '').trim();
      }
    } catch {}
  }
  cachedClaimSecret = `lc_phone_claim_v1:${projectId || 'liveconnect'}`;
  return cachedClaimSecret;
}

/**
 * Normalizes a raw phone number + optional country dial code into strict E.164 (+[1-9]\d{6,14}).
 * Never logs the input or output phone number.
 */
export function normalizePhoneToE164(
  rawPhone: string | undefined | null,
  defaultDialCode = '+91'
): string | null {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  let cleaned = rawPhone.trim();
  if (!cleaned) return null;

  // Replace leading 00 with +
  if (cleaned.startsWith('00')) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  // Keep leading + if present, strip all other non-digits
  const hasPlus = cleaned.startsWith('+');
  const digitsOnly = cleaned.replace(/\D/g, '');
  if (!digitsOnly) return null;

  let candidate: string;
  if (hasPlus) {
    candidate = `+${digitsOnly}`;
  } else {
    const dialDigits = String(defaultDialCode || '+91').replace(/\D/g, '') || '91';
    let localDigits = digitsOnly;
    // Strip leading trunk '0' (common in local phone numbers like 09876543210)
    if (localDigits.startsWith('0') && localDigits.length > 7) {
      localDigits = localDigits.replace(/^0+/, '');
    }
    // If the user already typed the dial code (e.g. 919876543210 for 10-digit +91 numbers)
    if (
      dialDigits === '91' &&
      localDigits.length === 12 &&
      localDigits.startsWith('91')
    ) {
      candidate = `+${localDigits}`;
    } else if (
      dialDigits === '1' &&
      localDigits.length === 11 &&
      localDigits.startsWith('1')
    ) {
      candidate = `+${localDigits}`;
    } else {
      candidate = `+${dialDigits}${localDigits}`;
    }
  }

  if (!/^\+[1-9]\d{6,14}$/.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Computes deterministic HMAC-SHA256 hex digest of an E.164 phone number for privacy-preserving contact matching.
 */
export function computePhoneHash(e164Phone: string): string {
  return crypto
    .createHmac('sha256', getPhoneHashSecret())
    .update(e164Phone)
    .digest('hex');
}

/**
 * Computes deterministic HMAC-SHA256 hex key for Firestore `/phone_claims/{phoneHash}` uniqueness checks.
 */
export function computePhoneClaimKey(e164Phone: string): string {
  return crypto
    .createHmac('sha256', getPhoneClaimSecret())
    .update(e164Phone)
    .digest('hex');
}

/**
 * Masks an E.164 phone number for Super Admin view before reveal (e.g. +91******10).
 */
export function maskPhoneNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = String(phone).trim();
  if (trimmed.length <= 4) return '****';
  const prefixLen = trimmed.startsWith('+') ? Math.min(3, trimmed.length - 2) : 2;
  const prefix = trimmed.slice(0, prefixLen);
  const suffix = trimmed.slice(-2);
  const maskedLen = Math.max(4, trimmed.length - prefixLen - 2);
  return `${prefix}${'*'.repeat(maskedLen)}${suffix}`;
}

export function getClientIpFromRequest(req: express.Request): string | null {
  const xff = req.headers['x-forwarded-for'];
  let ip = '';
  if (typeof xff === 'string' && xff.trim()) {
    ip = xff.split(',')[0].trim();
  } else if (Array.isArray(xff) && xff.length > 0) {
    ip = String(xff[0]).trim();
  } else {
    ip = req.ip || req.socket?.remoteAddress || '';
  }
  if (!ip) return null;
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  // Ignore loopback / local network addresses
  if (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  ) {
    return null;
  }
  return ip;
}

const REGION_DISPLAY_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

function countryCodeToName(code: string | undefined | null): string | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return null;
  try {
    return REGION_DISPLAY_NAMES.of(upper) || upper;
  } catch {
    return upper;
  }
}

/**
 * Offline IP GeoIP estimation via geoip-lite. Zero external HTTP API calls.
 */
export function lookupIpGeo(req: express.Request): {
  city: string | null;
  region: string | null;
  country: string | null;
} | null {
  const ip = getClientIpFromRequest(req);
  if (!ip) return null;
  try {
    const geo = geoip.lookup(ip);
    if (!geo) return null;
    const city = geo.city ? String(geo.city).trim().slice(0, 100) : null;
    const region = geo.region ? String(geo.region).trim().slice(0, 100) : null;
    const country = countryCodeToName(geo.country);
    if (!city && !region && !country) return null;
    return { city, region, country };
  } catch {
    return null;
  }
}

interface RawCityEntry {
  name: string;
  lat: string;
  lng: string;
  country: string;
  admin1?: string;
}

interface IndexedCity {
  name: string;
  lat: number;
  lng: number;
  country: string;
  admin1: string;
}

let cachedCitiesIndex: IndexedCity[] | null = null;

function getCitiesIndex(): IndexedCity[] {
  if (cachedCitiesIndex) return cachedCitiesIndex;
  try {
    const loader =
      typeof require === 'function'
        ? require
        : createRequire(path.join(process.cwd(), 'package.json'));
    const rawList = loader('cities.json') as RawCityEntry[];
    cachedCitiesIndex = rawList.map((c) => ({
      name: c.name,
      lat: parseFloat(c.lat),
      lng: parseFloat(c.lng),
      country: c.country,
      admin1: c.admin1 || '',
    }));
  } catch (err) {
    console.warn('[Offline Cities] Failed to load cities.json:', err);
    cachedCitiesIndex = [];
  }
  return cachedCitiesIndex;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Resolves coarse GPS coordinates to nearest city/region/country offline via cities.json.
 * Caller MUST discard raw lat/lng immediately after calling.
 */
export function lookupNearestCityOffline(
  lat: number,
  lng: number
): { city: string; region: string | null; country: string | null } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  const cities = getCitiesIndex();
  if (cities.length === 0) return null;

  // Fast bounding-box pre-filter (~2 deg, ~220 km); widen to 5 deg if sparse area
  let bestCity: IndexedCity | null = null;
  let bestDistKm = Infinity;

  for (const radiusDeg of [1.5, 4.0, 12.0]) {
    const minLat = lat - radiusDeg;
    const maxLat = lat + radiusDeg;
    const minLng = lng - radiusDeg;
    const maxLng = lng + radiusDeg;

    for (let i = 0; i < cities.length; i++) {
      const c = cities[i];
      if (c.lat < minLat || c.lat > maxLat || c.lng < minLng || c.lng > maxLng) continue;
      const dist = haversineKm(lat, lng, c.lat, c.lng);
      if (dist < bestDistKm) {
        bestDistKm = dist;
        bestCity = c;
      }
    }
    if (bestCity && bestDistKm <= 250) break;
  }

  if (!bestCity || bestDistKm > 500) return null;
  return {
    city: bestCity.name.slice(0, 100),
    region: bestCity.admin1 ? `${bestCity.country}-${bestCity.admin1}`.slice(0, 100) : null,
    country: countryCodeToName(bestCity.country),
  };
}

export interface FriendSuggestionCard {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  is_verified: boolean;
  is_private: boolean;
  is_online: boolean;
  subtitle: string | null;
}

function seededHashFloat(seedStr: string): number {
  const digest = crypto.createHash('sha256').update(seedStr).digest();
  // Read first 4 bytes as uint32 in [0, 1)
  return digest.readUInt32BE(0) / 0x100000000;
}

function normalizeGenderCategory(gender: string | null | undefined): 'male' | 'female' | 'other' {
  const clean = String(gender || '').trim().toLowerCase();
  if (clean === 'male' || clean === 'm' || clean === 'man') return 'male';
  if (clean === 'female' || clean === 'f' || clean === 'woman') return 'female';
  return 'other';
}

export function buildFriendSuggestions(params: {
  viewerId: string;
  limit?: number;
  offset?: number;
}): {
  enabled: boolean;
  suggestions: FriendSuggestionCard[];
  nextOffset: number;
  hasMore: boolean;
  totalEligible: number;
} {
  const { viewerId } = params;
  const limit = Math.min(30, Math.max(20, Number(params.limit || 24)));
  const offset = Math.max(0, Number(params.offset || 0));

  const viewerProfile = db
    .prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1')
    .get(viewerId) as unknown as DbProfileRow | undefined;

  if (viewerProfile && Number(viewerProfile.find_friends_enabled ?? 1) === 0) {
    return {
      enabled: false,
      suggestions: [],
      nextOffset: 0,
      hasMore: false,
      totalEligible: 0,
    };
  }

  // Step 1 hard exclusions sets
  const followingIds = new Set(
    (
      db
        .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
        .all(viewerId) as Array<{ following_id: string }>
    ).map((r) => r.following_id)
  );

  const blockedIds = new Set<string>();
  const blockRows = db
    .prepare(
      'SELECT blocker_id, blocked_id FROM blocked_users WHERE blocker_id = ? OR blocked_id = ?'
    )
    .all(viewerId, viewerId) as Array<{ blocker_id: string; blocked_id: string }>;
  for (const b of blockRows) {
    if (b.blocker_id !== viewerId) blockedIds.add(b.blocker_id);
    if (b.blocked_id !== viewerId) blockedIds.add(b.blocked_id);
  }

  const outgoingRequestIds = new Set(
    (
      db
        .prepare("SELECT target_id FROM follow_requests WHERE requester_id = ? AND status = 'pending'")
        .all(viewerId) as Array<{ target_id: string }>
    ).map((r) => r.target_id)
  );

  const dismissedIds = new Set(
    (
      db
        .prepare('SELECT target_id FROM dismissed_suggestions WHERE user_id = ?')
        .all(viewerId) as Array<{ target_id: string }>
    ).map((r) => r.target_id)
  );

  // Signals from graph:
  // (a) Users who follow viewer (and aren't excluded)
  const followerOfViewerIds = new Set(
    (
      db
        .prepare('SELECT follower_id FROM follows WHERE following_id = ?')
        .all(viewerId) as Array<{ follower_id: string }>
    ).map((r) => r.follower_id)
  );

  // (b) 2nd-degree mutuals (users followed by people I follow, OR who follow people who follow me)
  const mutualCounts = new Map<string, number>();
  if (followingIds.size > 0) {
    const fRows = db
      .prepare(
        `SELECT f2.following_id as candidate_id, COUNT(DISTINCT f2.follower_id) as cnt
         FROM follows f1
         INNER JOIN follows f2 ON f1.following_id = f2.follower_id
         WHERE f1.follower_id = ? AND f2.following_id != ?
         GROUP BY f2.following_id`
      )
      .all(viewerId, viewerId) as Array<{ candidate_id: string; cnt: number }>;
    for (const row of fRows) {
      mutualCounts.set(row.candidate_id, Number(row.cnt || 0));
    }
  }

  // (c) Shared active Family group members
  const sharedFamilyIds = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT fm2.user_id
           FROM family_members fm1
           INNER JOIN family_members fm2 ON fm1.family_id = fm2.family_id
           WHERE fm1.user_id = ? AND fm1.status = 'active'
             AND fm2.status = 'active' AND fm2.user_id != ?`
        )
        .all(viewerId, viewerId) as Array<{ user_id: string }>
    ).map((r) => r.user_id)
  );

  // Fetch all active non-excluded profiles
  const allCandidateRows = db
    .prepare(
      `SELECT p.*, u.status as user_status, u.last_active_at as user_last_active_at, u.is_verified as user_is_verified
       FROM profiles p
       LEFT JOIN users u ON u.id = p.id
       WHERE p.id != ?
         AND COALESCE(p.find_friends_enabled, 1) = 1
         AND COALESCE(u.status, 'active') NOT IN ('suspended', 'disabled', 'deactivated')`
    )
    .all(viewerId) as unknown as Array<
    DbProfileRow & { user_status?: string; user_last_active_at?: string | null; user_is_verified?: number }
  >;

  const nowMs = Date.now();
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);

  const viewerCity = (viewerProfile?.city || '').trim().toLowerCase();
  const viewerRegion = (viewerProfile?.region || '').trim().toLowerCase();
  const viewerCountry = (viewerProfile?.country || '').trim().toLowerCase();
  const viewerUseLocation = viewerProfile ? Number(viewerProfile.use_my_location ?? 1) === 1 : true;

  interface ScoredCandidate {
    row: DbProfileRow & { user_is_verified?: number };
    isNew48h: boolean;
    genderCat: 'male' | 'female' | 'other';
    score: number;
    tieJitter: number;
    subtitle: string | null;
  }

  const scored: ScoredCandidate[] = [];

  for (const row of allCandidateRows) {
    const cid = row.id;
    if (followingIds.has(cid)) continue;
    if (blockedIds.has(cid)) continue;
    if (outgoingRequestIds.has(cid)) continue;
    if (dismissedIds.has(cid)) continue;

    const createdMs = Date.parse(row.created_at || '');
    const isNew48h = Number.isFinite(createdMs) && nowMs - createdMs <= FORTY_EIGHT_HOURS_MS;

    const followsMe = followerOfViewerIds.has(cid);
    const mutualCount = mutualCounts.get(cid) || 0;
    const sameFamily = sharedFamilyIds.has(cid);

    let score = 0;
    if (followsMe) score += 1000;
    if (mutualCount > 0) score += Math.min(500, mutualCount * 90);
    if (sameFamily) score += 320;

    // Location affinity (only if viewer has use_my_location on)
    if (viewerUseLocation && Number(row.use_my_location ?? 1) === 1) {
      const cCity = (row.city || '').trim().toLowerCase();
      const cRegion = (row.region || '').trim().toLowerCase();
      const cCountry = (row.country || '').trim().toLowerCase();
      if (viewerCity && cCity && cCity === viewerCity && viewerCountry && cCountry === viewerCountry) {
        score += 180;
      } else if (
        viewerRegion &&
        cRegion &&
        cRegion === viewerRegion &&
        viewerCountry &&
        cCountry === viewerCountry
      ) {
        score += 110;
      } else if (viewerCountry && cCountry && cCountry === viewerCountry) {
        score += 55;
      }
    }

    // Active within 7 days bonus
    const lastActiveStr = row.user_last_active_at || row.last_seen || row.updated_at;
    const lastActiveMs = Date.parse(lastActiveStr || '');
    if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs <= SEVEN_DAYS_MS) {
      score += 45;
    }

    const isVerified = Boolean(row.user_is_verified || row.is_verified);
    if (isVerified) score += 20;
    if (row.avatar_url) score += 12;
    if (row.bio && row.bio.trim() && row.bio.trim() !== 'Hey there! I am using LiveConnect.') {
      score += 10;
    }

    // Daily deterministic jitter inside score tiers (e.g., 0..19) so order rotates daily cleanly
    const tieJitter = seededHashFloat(`${viewerId}:${todayKey}:${cid}`);

    // Subtitle rules: strictly one of 'Recently joined' | 'Follows you' | 'N mutual' | null
    let subtitle: string | null = null;
    if (isNew48h) {
      subtitle = 'Recently joined';
    } else if (followsMe) {
      subtitle = 'Follows you';
    } else if (mutualCount > 0) {
      subtitle = `${mutualCount} mutual`;
    }

    scored.push({
      row,
      isNew48h,
      genderCat: normalizeGenderCategory(row.gender),
      score,
      tieJitter,
      subtitle,
    });
  }

  // Sort by score + daily deterministic tie-breaker
  const compareScored = (a: ScoredCandidate, b: ScoredCandidate) => {
    // 48h accounts ALWAYS rank at very top within their cohort
    if (a.isNew48h !== b.isNew48h) return a.isNew48h ? -1 : 1;
    // Bucket scores by 25 pts so similarly relevant people shuffle cleanly each day
    const bucketA = Math.floor(a.score / 25);
    const bucketB = Math.floor(b.score / 25);
    if (bucketA !== bucketB) return bucketB - bucketA;
    return b.tieJitter - a.tieJitter;
  };

  const viewerGender = normalizeGenderCategory(viewerProfile?.gender);
  let ordered: ScoredCandidate[];

  if (viewerGender === 'male' || viewerGender === 'female') {
    const oppositeGender = viewerGender === 'male' ? 'female' : 'male';
    const oppositeList = scored.filter((c) => c.genderCat === oppositeGender).sort(compareScored);
    const mixedRest = scored.filter((c) => c.genderCat !== oppositeGender).sort(compareScored);

    // Step 4+5: Preserve 48h boost at very top, mixing ~70% opposite / ~30% other within both 48h and regular tiers
    const interleave7030 = (opp: ScoredCandidate[], rest: ScoredCandidate[]): ScoredCandidate[] => {
      const out: ScoredCandidate[] = [];
      let iOpp = 0;
      let iRest = 0;
      let cycle = 0;
      // Pattern of 10 slots: 7 opposite, 3 rest (positions 2, 6, 9 -> ~70/30)
      const restSlots = new Set([2, 6, 9]);
      while (iOpp < opp.length || iRest < rest.length) {
        const wantRest = restSlots.has(cycle % 10);
        if (wantRest && iRest < rest.length) {
          out.push(rest[iRest++]);
        } else if (iOpp < opp.length) {
          out.push(opp[iOpp++]);
        } else if (iRest < rest.length) {
          out.push(rest[iRest++]);
        }
        cycle++;
      }
      return out;
    };

    const opp48 = oppositeList.filter((c) => c.isNew48h);
    const rest48 = mixedRest.filter((c) => c.isNew48h);
    const oppReg = oppositeList.filter((c) => !c.isNew48h);
    const restReg = mixedRest.filter((c) => !c.isNew48h);

    ordered = [...interleave7030(opp48, rest48), ...interleave7030(oppReg, restReg)];
  } else {
    ordered = [...scored].sort(compareScored);
  }

  const pageItems = ordered.slice(offset, offset + limit).map((item) => ({
    id: item.row.id,
    username: item.row.username,
    display_name: item.row.display_name,
    avatar_url: item.row.avatar_url || null,
    is_verified: Boolean(item.row.user_is_verified || item.row.is_verified),
    is_private: Boolean(item.row.is_private),
    is_online: Boolean(item.row.is_online),
    subtitle: item.subtitle,
  }));

  const nextOffset = offset + pageItems.length;
  return {
    enabled: true,
    suggestions: pageItems,
    nextOffset,
    hasMore: nextOffset < ordered.length,
    totalEligible: ordered.length,
  };
}
