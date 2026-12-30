import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import crypto from 'crypto';
import { spawn } from 'child_process';
import nodemailer from 'nodemailer';
import dns from 'dns';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  ADS_ENABLED,
  ADS_BANNER_HTML_DESKTOP,
  ADS_BANNER_HTML_MOBILE,
} from './src/config/ads';
import {
  db,
  UPLOADS_DIR,
  generateId,
  hashPassword,
  verifyPassword,
  formatAuthUser,
  formatProfile,
  isAccountHiddenStatus,
  createSessionForUser,
  revokeAllSessionsForUser,
  updateSessionLastActive,
  getUserBySessionToken,
  deleteSessionToken,
  restoreFirebaseSessionRow,
  getSessionSigningSecret,
  getDeterministicProjectSecret,
  verifySignedSessionToken,
  isSessionTokenRevoked,
  hydrateWipedUserAndProfileFromSignedPayload,
  restoreUserSecurityFromSnapshotBlob,
  restoreUserCredentialsFromSnapshotBlob,
  findPermanentBanByIdentifier,
  findUserByEmail,
  findUserById,
  getProfileById,
  getProfileByUsername,
  getProfileBubbleStyle,
  updateProfileBubbleStyle,
  refreshSessionTokenForUserProfile,
  recordMediaAssetOwner,
  getMediaAssetOwner,
  refreshSessionTokenForBubbleStyle,
  findOtherUserByPhone,
  upsertProfile,
  deleteAccountCompletely,
  isAccountDeleted,
  recordDeletedAccountTombstone,
  getAppSetting,
  setAppSetting,
  getSocialMediaHandles,
  findMatchedBannedWords,
  resolveEffectiveAdminRole,
  recordActivityEvent,
  SERVER_BOOT_ID,
  getSnapshotPeerHint,
  recordFriendResolution,
  clearFriendResolution,
  isRequestStaleByResolution,
  buildSignedSocialSnapshotToken,
  hydrateSocialSnapshotFromToken,
  SUPER_ADMIN_EMAIL,
  DbUserRow,
  DbProfileRow,
} from './server/db';
import {
  logSecurityEnvWarnings,
  getFromAddress,
  parseDeviceInfoFromRequest,
  signTwoStepChallengeToken,
  buildAssetLinksPayload,
  recordSecurityAlert,
  hasUserSeenDeviceBefore,
  getUnusedBackupCodesCount,
  restoreTwoStepFromFirestoreIfMissing,
  hasRecentTwoStepCloudVerification,
  restoreCredentialsFromFirestoreIfMissing,
  hasRecentCredentialsCloudVerification,
  dispatchEmailLinkChallenge,
  TwoStepMethod,
} from './server/securityService';
import { createSecurityRouter, cacheUserFirebaseToken, getCachedUserFirebaseToken } from './server/securityRoutes';
import { isValidBubbleId } from './src/lib/chatBubbles';
import { CHAT_THEME_IDS, isValidChatThemeId } from './src/lib/chatThemes';
import {
  AccountStatus,
  buildModerationTemplate,
  sendModerationEmail,
  resolveLiveUserRow,
  startModerationScheduler,
  writeAuditLog,
  formatRuleLabel,
  OFFICIAL_NOTIFICATION_TYPES,
  RESERVED_SYSTEM_ACTOR_IDS,
  isNonUserAdminNotificationType,
  sanitizeServerNotificationActor,
  sanitizeLegacyAdminNotifications,
} from './server/moderationService';
import {
  uploadBufferToCloudinary,
  deleteAssetFromCloudinary,
  validateCloudinaryFileSize,
  CloudinaryMediaCategory,
} from './server/cloudinaryService';
import {
  extractB2KeyFromRef,
  isB2AssetRef,
  isB2Configured,
  streamB2FileToResponse,
} from './server/b2Service';
import { createFamilyRouter } from './server/familyRoutes';
import { createAdminRouter, FirebaseJwtClaims } from './server/adminRoutes';
import {
  fsRestGetDoc,
  fsRestGetDocWithStatus,
  fsRestSetOrPatchDoc,
  fsRestDeleteDoc,
  fsRestRunStructuredQuery,
  fsRestRunStructuredQueryResult,
  fsRestListCollection,
  fsRestListAllCollection,
} from './server/firestoreRest';
import {
  initCloudMirrorBeforeListen,
  flushCloudMirrorOnShutdown,
} from './server/cloudMirror';
import {
  normalizePhoneToE164,
  computePhoneHash,
  computePhoneClaimKey,
  maskPhoneNumber,
  lookupIpGeo,
  lookupNearestCityOffline,
  buildFriendSuggestions,
} from './server/friendsHelpers';

const EXTERNAL_ENV_KEYS = new Set(
  Object.keys(process.env).filter((k) => Boolean(String(process.env[k] || '').trim()))
);

dotenv.config({ override: false });

function readEnvSetting(key: string): string {
  if (EXTERNAL_ENV_KEYS.has(key)) {
    const fromExt = (process.env[key] || '').trim();
    if (fromExt) return fromExt;
  }
  const envCandidates = [
    path.join(process.cwd(), '.env'),
    ...(typeof __dirname !== 'undefined'
      ? [path.resolve(__dirname, '.env'), path.resolve(__dirname, '..', '.env')]
      : []),
  ];
  for (const envPath of envCandidates) {
    try {
      if (fs.existsSync(envPath)) {
        const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf-8'));
        const fromFile = (parsed[key] || '').trim();
        if (fromFile) return fromFile;
      }
    } catch {
      // Ignore .env read errors
    }
  }
  const fromProc = (process.env[key] || '').trim();
  if (fromProc) return fromProc;
  return '';
}

function generateUUID(): string {
  return generateId();
}

function getSmtpConfig() {
  const host = readEnvSetting('SMTP_HOST');
  const rawPort = readEnvSetting('SMTP_PORT');
  const port = /^\d+$/.test(rawPort) ? parseInt(rawPort, 10) : NaN;
  const user = readEnvSetting('SMTP_USER');
  const pass = readEnvSetting('SMTP_PASS');
  const from = readEnvSetting('SMTP_FROM');
  return { host, port, user, pass, from };
}

// Helper: Create SMTP Transporter (Forces IPv4 to prevent ENETUNREACH)
function createStandardTransporter(host?: string, port?: number, user?: string, pass?: string) {
  const cfg = getSmtpConfig();
  const finalHost = (host || cfg.host).trim();
  const finalPort = typeof port === 'number' && Number.isFinite(port) && port > 0 ? port : cfg.port;
  const finalUser = (user || cfg.user).trim();
  const finalPass = pass ?? cfg.pass;
  const isSecure = finalPort === 465;

  return nodemailer.createTransport({
    host: finalHost,
    port: finalPort,
    secure: isSecure,
    requireTLS: !isSecure,
    auth: { user: finalUser, pass: finalPass },
    lookup: (hostname: string, _options: any, callback: any) => {
      dns.lookup(hostname, { family: 4 }, callback);
    },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  } as any);
}

function getDailySmtpOtpLimit(): number {
  const raw = readEnvSetting('SMTP_DAILY_OTP_LIMIT')
    .split('#')[0]
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
  const parsed = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 250;
}

function getCurrentQuotaDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

interface DailySmtpOtpUsage {
  date: string;
  count: number;
  exhausted: boolean;
}

function getStoredDailySmtpOtpUsage(today: string): { count: number; exhausted: boolean } {
  const raw = getAppSetting('smtp_otp_daily_usage', '');
  if (!raw) return { count: 0, exhausted: false };
  try {
    const parsed = JSON.parse(raw) as Partial<DailySmtpOtpUsage>;
    if (parsed.date === today) {
      return {
        count: Math.max(0, Number(parsed.count) || 0),
        exhausted: Boolean(parsed.exhausted),
      };
    }
  } catch {
    // Ignore malformed stored value
  }
  return { count: 0, exhausted: false };
}

function getDailySmtpOtpUsage(): DailySmtpOtpUsage {
  const today = getCurrentQuotaDayKey();
  const limit = getDailySmtpOtpLimit();
  const stored = getStoredDailySmtpOtpUsage(today);

  let tableCountToday = 0;
  try {
    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM user_otps WHERE substr(created_at, 1, 10) = ?')
      .get(today) as { cnt?: number } | undefined;
    tableCountToday = Math.max(0, Number(row?.cnt) || 0);
  } catch {
    tableCountToday = 0;
  }

  const count = Math.max(stored.count, tableCountToday);
  return {
    date: today,
    count,
    exhausted: stored.exhausted || count >= limit,
  };
}

function saveDailySmtpOtpUsage(usage: DailySmtpOtpUsage) {
  setAppSetting('smtp_otp_daily_usage', JSON.stringify(usage), 'system');
}

function incrementDailySmtpOtpUsage(): DailySmtpOtpUsage {
  const today = getCurrentQuotaDayKey();
  const limit = getDailySmtpOtpLimit();
  const prevStored = getStoredDailySmtpOtpUsage(today);
  const current = getDailySmtpOtpUsage();
  const nextCount = Math.max(prevStored.count + 1, current.count);
  const next: DailySmtpOtpUsage = {
    date: today,
    count: nextCount,
    exhausted: prevStored.exhausted || nextCount >= limit,
  };
  saveDailySmtpOtpUsage(next);
  if (next.exhausted) {
    console.log(`[OTP Quota] Daily OTP limit reached (${next.count}/${limit}). Switching future signups to verification link.`);
  }
  return next;
}

function markDailySmtpOtpExhausted(): DailySmtpOtpUsage {
  const limit = getDailySmtpOtpLimit();
  const current = getDailySmtpOtpUsage();
  const next: DailySmtpOtpUsage = {
    date: current.date,
    count: Math.max(current.count, limit),
    exhausted: true,
  };
  saveDailySmtpOtpUsage(next);
  console.log(`[OTP Quota] Marked daily OTP quota exhausted (${next.count}/${limit}).`);
  return next;
}

function isDailySmtpOtpExhausted(): boolean {
  const limit = getDailySmtpOtpLimit();
  const usage = getDailySmtpOtpUsage();
  return usage.exhausted || usage.count >= limit;
}

function getDailySmtpOtpStatusSummary() {
  const limit = getDailySmtpOtpLimit();
  const usage = getDailySmtpOtpUsage();
  const smtpConfigured = isSmtpConfigured();
  const exhausted = usage.exhausted || usage.count >= limit;
  return {
    dailyUsed: usage.count,
    dailyLimit: limit,
    remaining: Math.max(0, limit - usage.count),
    exhausted,
    smtpConfigured,
    mode: (exhausted || !smtpConfigured ? 'verification_link' : 'otp') as 'otp' | 'verification_link',
  };
}

function isSmtpQuotaOrLimitError(err: any): boolean {
  const rawCode = Number(err?.responseCode || 0);
  const msg = String(err?.response || err?.message || '').toLowerCase();
  const parsedCodeMatch = msg.match(/\b(450|452|550|554)\b/);
  const code = rawCode || (parsedCodeMatch ? Number(parsedCodeMatch[1]) : 0);
  if (code !== 450 && code !== 452 && code !== 550 && code !== 554) {
    return false;
  }
  return /daily|quota|limit exceeded|sending limit|5\.4\.5/i.test(msg);
}

// Helper: Send OTP Verification Email via SMTP with Quota Status
async function sendOtpEmailWithStatus(
  toEmail: string,
  otpCode: string
): Promise<{ ok: boolean; quotaExceeded?: boolean; errorMessage?: string }> {
  if (!toEmail || !toEmail.includes('@')) {
    return { ok: false, errorMessage: 'Invalid email address' };
  }

  if (isDailySmtpOtpExhausted()) {
    return { ok: false, quotaExceeded: true, errorMessage: 'Daily OTP email limit reached' };
  }

  if (!isSmtpConfigured()) {
    return { ok: false, errorMessage: 'SMTP not configured' };
  }

  const fromAddr = getFromAddress('LiveConnect Auth', readEnvSetting);
  const transporter = createStandardTransporter();
  const formattedCode = String(otpCode).trim();

  const htmlContent = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #09090b; margin: 0; padding: 24px;">
  <div style="max-width: 460px; margin: 0 auto; background: #18181b; border-radius: 16px; padding: 32px 24px; border: 1px solid #27272a; text-align: center;">
    <h2 style="color: #38bdf8; margin-top: 0; margin-bottom: 8px; font-size: 24px; font-weight: 800;">LiveConnect</h2>
    <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5; margin: 0 0 24px 0;">Enter this 6-digit verification code to verify your email and complete creating your new account.</p>
    <div style="background-color: #09090b; border: 1.5px solid #0284c7; border-radius: 12px; padding: 18px 20px; margin-bottom: 24px;">
      <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 34px; font-weight: 800; letter-spacing: 10px; color: #f4f4f5; display: block;">
        ${formattedCode}
      </span>
    </div>
    <p style="color: #71717a; font-size: 12px; line-height: 1.5; margin: 0;">This code expires in <strong style="color: #d4d4d8;">10 minutes</strong> and can only be used once. If you did not request this, you can safely ignore this email.</p>
  </div>
</body>
</html>`;

  try {
    await transporter.sendMail({
      from: fromAddr,
      to: toEmail,
      subject: `${formattedCode} - Your LiveConnect Verification Code`,
      html: htmlContent,
    });
    incrementDailySmtpOtpUsage();
    return { ok: true };
  } catch (err: any) {
    const quotaExceeded = isSmtpQuotaOrLimitError(err);
    if (quotaExceeded) {
      markDailySmtpOtpExhausted();
    }
    const errCode = err?.responseCode ?? err?.code ?? 'UNKNOWN';
    const errMsg = String(err?.message || err || 'Unknown error');
    console.warn(`[OTP Email] failed: ${errCode} ${errMsg}`);
    return { ok: false, quotaExceeded, errorMessage: err?.message || 'Failed to send email' };
  }
}

async function sendOtpEmail(toEmail: string, otpCode: string) {
  const res = await sendOtpEmailWithStatus(toEmail, otpCode);
  return res.ok;
}

function isSmtpConfigured(): boolean {
  const { host, port, user, pass, from } = getSmtpConfig();
  return Boolean(host && Number.isFinite(port) && port > 0 && user && pass && (from || user));
}

let cachedOtpHmacSecret: string | null = null;
function getOtpHmacSecret(): string {
  if (cachedOtpHmacSecret) return cachedOtpHmacSecret;
  const fromEnv = (
    readEnvSetting('OTP_HMAC_SECRET') ||
    readEnvSetting('PHONE_HASH_SECRET') ||
    process.env.OTP_HMAC_SECRET ||
    process.env.PHONE_HASH_SECRET ||
    ''
  ).trim();
  if (fromEnv) {
    cachedOtpHmacSecret = fromEnv;
    return cachedOtpHmacSecret;
  }
  const encKey = (readEnvSetting('TWO_STEP_ENC_KEY') || process.env.TWO_STEP_ENC_KEY || '').trim();
  if (encKey.length >= 16) {
    cachedOtpHmacSecret = crypto
      .createHmac('sha256', encKey)
      .update('liveconnect-otp-hmac-v1')
      .digest('hex');
    return cachedOtpHmacSecret;
  }
  cachedOtpHmacSecret = getDeterministicProjectSecret('liveconnect-otp-hmac-v1');
  return cachedOtpHmacSecret;
}

function hashOtpCode(email: string, code: string): string {
  return crypto
    .createHmac('sha256', getOtpHmacSecret())
    .update(`otp:${email.trim().toLowerCase()}:${code.trim()}`)
    .digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createSignedOtpProofToken(email: string, ttlMs = 30 * 60 * 1000): string {
  const cleanEmail = email.trim().toLowerCase();
  const payload = Buffer.from(
    JSON.stringify({ email: cleanEmail, purpose: 'otp', exp: Date.now() + ttlMs, nonce: crypto.randomBytes(8).toString('hex') }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getOtpHmacSecret()).update(`proof:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedOtpProofToken(token: string, expectedEmail: string): boolean {
  try {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getOtpHmacSecret())
      .update(`proof:${payloadB64}`)
      .digest('base64url');
    if (!timingSafeEqualStr(sig, expectedSig)) return false;
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      email?: string;
      purpose?: string;
      exp?: number;
    };
    if (!parsed.email || !parsed.exp || parsed.exp < Date.now()) return false;
    if (parsed.purpose && parsed.purpose !== 'otp') return false;
    return parsed.email === expectedEmail.trim().toLowerCase();
  } catch {
    return false;
  }
}

function createSignedLinkFallbackToken(email: string, ttlMs = 10 * 60 * 1000): string {
  const cleanEmail = email.trim().toLowerCase();
  const payload = Buffer.from(
    JSON.stringify({ email: cleanEmail, purpose: 'link_fallback', exp: Date.now() + ttlMs, nonce: crypto.randomBytes(8).toString('hex') }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getOtpHmacSecret()).update(`linkproof:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedLinkFallbackToken(token: string, expectedEmail: string): boolean {
  try {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getOtpHmacSecret())
      .update(`linkproof:${payloadB64}`)
      .digest('base64url');
    if (!timingSafeEqualStr(sig, expectedSig)) return false;
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      email?: string;
      purpose?: string;
      exp?: number;
    };
    if (!parsed.email || !parsed.exp || parsed.exp < Date.now()) return false;
    if (parsed.purpose !== 'link_fallback') return false;
    if (parsed.email === '*') {
      return isDailySmtpOtpExhausted();
    }
    return parsed.email === expectedEmail.trim().toLowerCase();
  } catch {
    return false;
  }
}

function getUserVerificationMethod(userRow?: DbUserRow | null): string {
  if (!userRow?.user_metadata) return '';
  try {
    const parsed = JSON.parse(userRow.user_metadata) as { verification_method?: string };
    return String(parsed?.verification_method || '');
  } catch {
    return '';
  }
}

function markUserEmailLinkConfirmed(userId: string) {
  const row = findUserById(userId);
  if (!row) return;
  let metaObj: Record<string, any> = {};
  try {
    metaObj = row.user_metadata ? JSON.parse(row.user_metadata) : {};
  } catch {
    metaObj = {};
  }
  metaObj.verification_method = 'email_link_verified';
  db.prepare('UPDATE users SET email_confirmed = 1, user_metadata = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(metaObj),
    new Date().toISOString(),
    userId
  );
}

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

const otpEmailSendMap = new Map<string, { lastSentAt: number; timestamps: number[] }>();
const otpIpSendMap = new Map<string, number[]>();
const authRateMap = new Map<string, number[]>();

function checkSlidingRateLimit(map: Map<string, number[]>, key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = (map.get(key) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxRequests) {
    map.set(key, prev);
    return false;
  }
  prev.push(now);
  map.set(key, prev);
  return true;
}

const app = express();
app.set('trust proxy', 1);
function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = parseInt(args[i + 1], 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = parseInt(arg.slice('--port='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) return parsed;
    }
  }
  const envPort = parseInt(process.env.PORT || '3000', 10);
  return Number.isFinite(envPort) && envPort > 0 && envPort < 65536 ? envPort : 3000;
}
const PORT = resolveServerPort();

// Baseline safe HTTP headers compatible with embedded preview iframe & Firebase popups
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const STATIC_ALLOWED_API_ORIGINS = new Set<string>([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'https://live-connect-qh01.onrender.com',
]);

function getConfiguredServerOrigins(): Set<string> {
  const origins = new Set<string>();
  for (const key of ['APP_URL', 'RENDER_EXTERNAL_URL', 'VITE_API_BASE_URL']) {
    const raw = readEnvSetting(key);
    if (!raw) continue;
    try {
      origins.add(new URL(raw).origin);
    } catch {
      // Ignore malformed env URL
    }
  }
  const extraOrigins = readEnvSetting('ALLOWED_ORIGINS');
  if (extraOrigins) {
    for (const part of extraOrigins.split(',')) {
      const candidate = part.trim();
      if (!candidate) continue;
      try {
        origins.add(new URL(candidate).origin);
      } catch {
        // Ignore malformed origin entry
      }
    }
  }
  return origins;
}

function isAllowedApiOrigin(origin: string, req: express.Request): boolean {
  if (!origin) return false;
  if (STATIC_ALLOWED_API_ORIGINS.has(origin)) return true;
  if (getConfiguredServerOrigins().has(origin)) return true;

  const rawHostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (rawHostHeader) {
    if (origin === `https://${rawHostHeader}` || origin === `http://${rawHostHeader}`) {
      return true;
    }
  }

  return false;
}

app.use('/api', (req, res, next) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const originAllowed = origin ? isAllowedApiOrigin(origin, req) : false;

  if (originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-device-id, x-session-token, x-firebase-token, x-device-name, x-device-platform, x-admin-session, x-social-snapshot, X-Requested-With, Accept, Origin'
    );
    res.setHeader('Access-Control-Expose-Headers', 'X-Refreshed-Session-Token');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    if (origin && !originAllowed) {
      return res.status(403).end();
    }
    return res.sendStatus(204);
  }

  return next();
});

// Media cache + disk storage
interface MediaFileRecord {
  id: string;
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
  size: number;
  createdAt: string;
  mp3Buffer?: Buffer;
}
const mediaFilesStore = new Map<string, MediaFileRecord>();

function transcodeAudioToMp3(inputBuffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const ff = spawn('ffmpeg', [
        '-y',
        '-i', 'pipe:0',
        '-vn',
        '-c:a', 'libmp3lame',
        '-b:a', '128k',
        '-ar', '44100',
        '-f', 'mp3',
        'pipe:1',
      ]);

      const chunks: Buffer[] = [];
      ff.stdout.on('data', (chunk) => chunks.push(chunk));
      ff.stderr.on('data', () => {});
      ff.on('close', (code) => {
        if (code === 0 && chunks.length > 0) {
          resolve(Buffer.concat(chunks));
        } else {
          reject(new Error(`FFmpeg audio conversion exited with code ${code}`));
        }
      });
      ff.on('error', (err) => reject(err));

      ff.stdin.write(inputBuffer);
      ff.stdin.end();
    } catch (err) {
      reject(err);
    }
  });
}

// Fast caches synchronized with SQLite
const registeredUsernames = new Map<string, string>();
const serverProfilesStore = new Map<string, any>();
const typingStateMap = new Map<string, Map<string, number>>(); // convId -> Map<userId, expiresAt>

// Hydrate initial profile caches from SQLite
try {
  const profileRows = db.prepare('SELECT * FROM profiles').all() as unknown as DbProfileRow[];
  for (const row of profileRows) {
    const p = formatProfile(row);
    if (p) {
      serverProfilesStore.set(p.id, p);
      if (p.username) registeredUsernames.set(p.username.toLowerCase(), p.id);
    }
  }
} catch (err) {
  console.warn('[SQLite Init] Profile cache hydration warning:', err);
}

// Helper: Extract bearer token
function extractBearerToken(req: express.Request): string {
  const authHeader = req.headers.authorization || '';
  return authHeader.replace(/^Bearer\s+/i, '').trim();
}

// Lazy-load Firebase config for verifying Firebase ID tokens on Express endpoints
let cachedFirebaseConfig: { apiKey: string | null; projectId: string | null } | null = null;
function getFirebaseConfigInfo(): { apiKey: string | null; projectId: string | null } {
  if (cachedFirebaseConfig) return cachedFirebaseConfig;
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    ...(typeof __dirname !== 'undefined'
      ? [
          path.resolve(__dirname, 'firebase-applet-config.json'),
          path.resolve(__dirname, '..', 'firebase-applet-config.json'),
        ]
      : []),
  ];
  for (const cfgPath of candidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
        cachedFirebaseConfig = {
          apiKey: parsed?.apiKey || null,
          projectId: parsed?.projectId || null,
        };
        return cachedFirebaseConfig;
      }
    } catch {
      // try next path
    }
  }
  cachedFirebaseConfig = {
    apiKey: process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY || null,
    projectId: process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || null,
  };
  return cachedFirebaseConfig;
}

function getFirebaseWebApiKey(): string | null {
  return getFirebaseConfigInfo().apiKey;
}

const verifiedFirebaseTokenCache = new Map<string, { claims: FirebaseJwtClaims; expiresAt: number }>();
let googleCertsCache: { certs: Record<string, string>; expiresAt: number } | null = null;
const lastActiveTouchMap = new Map<string, number>();
const sessionLastActiveTouchMap = new Map<string, number>();

async function getGoogleFirebaseCerts(): Promise<Record<string, string> | null> {
  if (googleCertsCache && googleCertsCache.expiresAt > Date.now()) {
    return googleCertsCache.certs;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    if (!resp.ok) return googleCertsCache?.certs || null;
    const certs = (await resp.json()) as Record<string, string>;
    const cc = resp.headers.get('cache-control') || '';
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 3600;
    googleCertsCache = {
      certs,
      expiresAt: Date.now() + Math.max(60, maxAgeSec) * 1000,
    };
    return certs;
  } catch {
    return googleCertsCache?.certs || null;
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64');
}

async function verifyFirebaseJwtClaimsLocally(token: string, expectedProjectId: string): Promise<FirebaseJwtClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8')) as { alg?: string; kid?: string };
    const payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      user_id?: string;
      email?: string;
      email_verified?: boolean;
      auth_time?: number;
      name?: string;
      picture?: string;
      exp?: number;
      iat?: number;
      firebase?: { sign_in_provider?: string };
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (header.alg !== 'RS256' || !header.kid) return null;
    if (!payload.sub || payload.sub.length > 128) return null;
    if (payload.aud !== expectedProjectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 60) return null;

    const certs = await getGoogleFirebaseCerts();
    const certPem = certs?.[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const sig = decodeBase64Url(parts[2]);
    const valid = verifier.verify(certPem, sig);
    if (!valid) return null;
    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
      emailVerified: Boolean(payload.email_verified),
      authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
      iat: typeof payload.iat === 'number' ? payload.iat : undefined,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      picture: typeof payload.picture === 'string' ? payload.picture : undefined,
      signInProvider:
        typeof payload.firebase?.sign_in_provider === 'string'
          ? payload.firebase.sign_in_provider
          : undefined,
    };
  } catch {
    return null;
  }
}

async function verifyFirebaseClaims(token: string): Promise<FirebaseJwtClaims | null> {
  if (!token || token.split('.').length !== 3) return null;

  const cached = verifiedFirebaseTokenCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.claims;
  }

  const { apiKey, projectId } = getFirebaseConfigInfo();
  if (projectId) {
    const localClaims = await verifyFirebaseJwtClaimsLocally(token, projectId);
    if (localClaims) {
      verifiedFirebaseTokenCache.set(token, { claims: localClaims, expiresAt: Date.now() + 5 * 60_000 });
      return localClaims;
    }
  }

  if (apiKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          users?: Array<{
            localId?: string;
            email?: string;
            emailVerified?: boolean;
            displayName?: string;
            photoUrl?: string;
          }>;
        };
        const u = data?.users?.[0];
        if (u?.localId) {
          let authTime: number | undefined;
          let iat: number | undefined;
          let signInProvider: string | undefined;
          try {
            const payload = JSON.parse(decodeBase64Url(token.split('.')[1]).toString('utf8')) as {
              auth_time?: number;
              iat?: number;
              firebase?: { sign_in_provider?: string };
            };
            authTime = typeof payload.auth_time === 'number' ? payload.auth_time : undefined;
            iat = typeof payload.iat === 'number' ? payload.iat : undefined;
            signInProvider =
              typeof payload.firebase?.sign_in_provider === 'string'
                ? payload.firebase.sign_in_provider
                : undefined;
          } catch {}
          const claims: FirebaseJwtClaims = {
            uid: u.localId,
            email: u.email ? u.email.toLowerCase() : undefined,
            emailVerified: Boolean(u.emailVerified),
            authTime,
            iat,
            name: u.displayName,
            picture: u.photoUrl,
            signInProvider,
          };
          verifiedFirebaseTokenCache.set(token, { claims, expiresAt: Date.now() + 60_000 });
          return claims;
        }
      }
    } catch {
      // Verification failed or offline
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function verifyAuthToken(token: string): Promise<string | null> {
  if (!token) return null;

  const sessionInfo = getUserBySessionToken(token);
  if (sessionInfo?.userRow?.id) {
    return sessionInfo.userRow.id;
  }

  const claims = await verifyFirebaseClaims(token);
  if (!claims?.uid) return null;
  const live = findUserById(claims.uid) || ensureFirebaseUserRowSynced(claims);
  return live?.id || claims.uid;
}

async function getOptionalAuthUserId(req: express.Request): Promise<string | null> {
  const token = extractBearerToken(req);
  const rawHeaderFb = req.headers['x-firebase-token'];
  const headerFbToken = typeof rawHeaderFb === 'string' && rawHeaderFb.trim() ? rawHeaderFb.trim() : '';

  if (headerFbToken && headerFbToken.split('.').length === 3 && !(req as any).firebaseAuthToken) {
    const fbClaims = await verifyFirebaseClaims(headerFbToken);
    if (fbClaims?.uid) {
      (req as any).firebaseAuthToken = headerFbToken;
      (req as any).firebaseUid = fbClaims.uid;
      if (!token) {
        const live = findUserById(fbClaims.uid) || ensureFirebaseUserRowSynced(fbClaims);
        return live?.id || fbClaims.uid;
      }
    }
  }

  if (!token) return null;

  if (token.split('.').length === 3 && !(req as any).firebaseAuthToken) {
    const claims = await verifyFirebaseClaims(token);
    if (claims?.uid) {
      (req as any).firebaseAuthToken = token;
      (req as any).firebaseUid = claims.uid;
      const live = findUserById(claims.uid) || ensureFirebaseUserRowSynced(claims);
      return live?.id || claims.uid;
    }
  }

  return verifyAuthToken(token);
}

function getRequestDeviceId(req: express.Request): string | null {
  const fromHeader = req.headers['x-device-id'];
  if (typeof fromHeader === 'string' && fromHeader.trim()) return fromHeader.trim().slice(0, 128);
  const fromBody = req.body?.deviceId;
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim().slice(0, 128);
  return null;
}

function invalidateTokenCachesForUser(userId: string) {
  for (const [tok, val] of verifiedFirebaseTokenCache.entries()) {
    if (val.claims.uid === userId) verifiedFirebaseTokenCache.delete(tok);
  }
}

function syncProfileCacheAfterModeration(userId: string, status: AccountStatus) {
  invalidateTokenCachesForUser(userId);
  const fresh = getProfileById(userId);
  if (fresh) {
    serverProfilesStore.set(userId, {
      ...fresh,
      status,
      is_online: isAccountHiddenStatus(status) ? false : fresh.is_online,
    });
  }
}

function refreshProfileCache(userId: string) {
  const fresh = getProfileById(userId);
  const liveUser = findUserById(userId);
  if (fresh) {
    serverProfilesStore.set(userId, {
      ...fresh,
      status: liveUser?.status || fresh.status || 'active',
      is_verified: Boolean(liveUser?.is_verified || fresh.is_verified),
    });
  }
}

function ensureFirebaseUserRowSynced(claims: FirebaseJwtClaims): DbUserRow | undefined {
  if (isAccountDeleted(claims.uid)) return undefined;
  const nowIso = new Date().toISOString();
  const cleanEmail = (claims.email || '').trim().toLowerCase();
  const isSuperAdminEmail = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(claims.emailVerified);

  let userRow = findUserById(claims.uid);
  if (!userRow && cleanEmail) {
    userRow = findUserByEmail(cleanEmail);
  }

  if (!userRow && !cleanEmail) return undefined;
  if (userRow && isAccountDeleted(userRow.id)) return undefined;

  if (!userRow) {
    const assignedAdminRole = isSuperAdminEmail ? 'super_admin' : 'none';
    const assignedRole = isSuperAdminEmail ? 'admin' : 'user';
    db.prepare(`
      INSERT OR IGNORE INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, last_active_at, created_at, updated_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      claims.uid,
      cleanEmail,
      claims.emailVerified ? 1 : 0,
      JSON.stringify({
        full_name: claims.name || cleanEmail.split('@')[0],
        display_name: claims.name || cleanEmail.split('@')[0],
        avatar_url: claims.picture || null,
        provider: 'google',
      }),
      assignedRole,
      assignedAdminRole,
      nowIso,
      nowIso,
      nowIso
    );
    userRow = findUserById(claims.uid);
  }

  if (userRow) {
    if (isSuperAdminEmail && (userRow.admin_role !== 'super_admin' || userRow.role !== 'admin')) {
      db.prepare("UPDATE users SET role = 'admin', admin_role = 'super_admin', email_confirmed = 1, updated_at = ? WHERE id = ?").run(
        nowIso,
        userRow.id
      );
      userRow = findUserById(userRow.id) || userRow;
    }
  }

  return userRow;
}

const firestoreHydrationInFlight = new Map<string, Promise<DbProfileRow | null>>();
const missingFirestoreProfileCache = new Map<string, number>();

async function hydrateFirebaseProfileFromFirestore(
  firebaseIdToken: string | null | undefined,
  userId: string,
  firestoreUid?: string | null,
  headerSessionToken?: string | null
): Promise<DbProfileRow | null> {
  if (!userId || isAccountDeleted(userId)) return null;

  const existingProf = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbProfileRow
    | undefined;
  if (existingProf && existingProf.username && existingProf.phone_number && Number(existingProf.age) >= 18) {
    missingFirestoreProfileCache.delete(userId);
    return existingProf;
  }

  if (!existingProf && headerSessionToken && headerSessionToken.startsWith('lcs1.')) {
    const parsed = verifySignedSessionToken(headerSessionToken);
    if (parsed && parsed.uid === userId && !isSessionTokenRevoked(headerSessionToken, userId, parsed.iat * 1000)) {
      hydrateWipedUserAndProfileFromSignedPayload(parsed, userId);
      const afterTokenHydrate = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
      if (
        afterTokenHydrate &&
        afterTokenHydrate.username &&
        afterTokenHydrate.phone_number &&
        Number(afterTokenHydrate.age) >= 18
      ) {
        missingFirestoreProfileCache.delete(userId);
        serverProfilesStore.set(userId, afterTokenHydrate);
        if (afterTokenHydrate.username) registeredUsernames.set(afterTokenHydrate.username.toLowerCase(), userId);
        return afterTokenHydrate;
      }
    }
  }

  if (!firebaseIdToken || firebaseIdToken.split('.').length !== 3) {
    return existingProf || null;
  }

  const missedAt = missingFirestoreProfileCache.get(userId) || 0;
  if (missedAt && Date.now() - missedAt < 15_000) {
    return existingProf || null;
  }

  const cacheKey = `${userId}:${firestoreUid || userId}`;
  const inFlight = firestoreHydrationInFlight.get(cacheKey);
  if (inFlight) return inFlight;

  const job = (async (): Promise<DbProfileRow | null> => {
    try {
      const targetFsUid = firestoreUid || userId;
      const [pubDoc, privDoc, deletedDoc] = await Promise.all([
        fsRestGetDoc(firebaseIdToken, `public_profiles/${targetFsUid}`).catch(() => null),
        fsRestGetDoc(firebaseIdToken, `users/${targetFsUid}/private/info`).catch(() => null),
        fsRestGetDoc(firebaseIdToken, `deleted_accounts/${targetFsUid}`).catch(() => null),
      ]);

      if (deletedDoc) {
        recordDeletedAccountTombstone({
          userId,
          deletedBy: String((deletedDoc as any).deletedBy || userId),
          reason: (deletedDoc as any).reason || 'Account permanently deleted',
          deletedAt: (deletedDoc as any).deletedAt || new Date().toISOString(),
        });
        try {
          deleteAccountCompletely(userId, false);
        } catch {}
        return null;
      }

      const currentUser = findUserById(userId);
      const nowIso = new Date().toISOString();

      if (currentUser && privDoc) {
        const cleanEmail = String(privDoc.email || currentUser.email || '').trim().toLowerCase();
        const isSuperAdmin = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(currentUser.email_confirmed);
        const nextRole = isSuperAdmin
          ? 'admin'
          : typeof privDoc.role === 'string' && ['user', 'moderator', 'admin'].includes(privDoc.role)
            ? privDoc.role
            : currentUser.role || 'user';
        const nextAdminRole = isSuperAdmin
          ? 'super_admin'
          : typeof privDoc.adminRole === 'string' &&
              ['none', 'moderator', 'admin', 'super_admin'].includes(privDoc.adminRole)
            ? privDoc.adminRole
            : currentUser.admin_role || 'none';
        const nextVerified = privDoc.isVerified || pubDoc?.isVerified || currentUser.is_verified ? 1 : 0;
        const nextForceLogoutAfter =
          typeof privDoc.forceLogoutAfter === 'string' && privDoc.forceLogoutAfter
            ? privDoc.forceLogoutAfter
            : currentUser.force_logout_after || null;

        db.prepare(
          `UPDATE users SET
             role = ?,
             admin_role = ?,
             is_verified = ?,
             force_logout_after = COALESCE(?, force_logout_after),
             updated_at = ?
           WHERE id = ?`
        ).run(nextRole, nextAdminRole, nextVerified, nextForceLogoutAfter, nowIso, userId);
      }

      const rawUsername = String(pubDoc?.username || existingProf?.username || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '');

      if (!rawUsername && !existingProf) {
        missingFirestoreProfileCache.set(userId, Date.now());
        return null;
      }

      let safeUsername = rawUsername || existingProf?.username || `user_${userId.slice(0, 8)}`;
      const usernameOwner = getProfileByUsername(safeUsername);
      if (usernameOwner && usernameOwner.id !== userId) {
        safeUsername = `${safeUsername}_${userId.slice(0, 4)}`.slice(0, 32);
      }

      const rawPhoneStr = privDoc?.phoneNumber ? String(privDoc.phoneNumber).trim() : '';
      const normalizedPhone = rawPhoneStr
        ? normalizePhoneToE164(rawPhoneStr, '') || (rawPhoneStr.startsWith('+') ? rawPhoneStr : null)
        : existingProf?.phone_number || null;
      const phoneHash = normalizedPhone ? computePhoneHash(normalizedPhone) : existingProf?.phone_hash || null;
      const rawAge = privDoc?.age !== undefined && privDoc?.age !== null ? Number(privDoc.age) : existingProf?.age ?? null;
      const validAge = rawAge !== null && Number.isFinite(rawAge) && rawAge >= 18 ? Math.floor(rawAge) : existingProf?.age ?? null;

      const bubbleCandidate =
        typeof pubDoc?.bubbleStyle === 'string' && isValidBubbleId(pubDoc.bubbleStyle)
          ? pubDoc.bubbleStyle
          : existingProf?.bubble_style;

      let upsertedFormatted: ReturnType<typeof upsertProfile>;
      try {
        upsertedFormatted = upsertProfile({
          id: userId,
          username: safeUsername,
          display_name:
            (pubDoc?.displayName ? String(pubDoc.displayName).trim() : null) ||
            existingProf?.display_name ||
            safeUsername,
          avatar_url:
            pubDoc?.avatarUrl !== undefined ? pubDoc.avatarUrl || null : existingProf?.avatar_url ?? null,
          bio:
            pubDoc?.bio !== undefined && pubDoc.bio !== null
              ? String(pubDoc.bio)
              : existingProf?.bio ?? 'Hey there! I am using LiveConnect.',
          gender: pubDoc?.gender !== undefined ? pubDoc.gender || null : existingProf?.gender ?? null,
          country: pubDoc?.country !== undefined ? pubDoc.country || null : existingProf?.country ?? null,
          email: (privDoc?.email ? String(privDoc.email).trim().toLowerCase() : null) || existingProf?.email || currentUser?.email || null,
          phone_number: normalizedPhone,
          phone_hash: phoneHash,
          age: validAge,
          is_private: true,
          bubble_style: bubbleCandidate,
          is_verified: Boolean(pubDoc?.isVerified || privDoc?.isVerified || existingProf?.is_verified || currentUser?.is_verified),
          cloudinary_public_id:
            pubDoc?.cloudinaryPublicId !== undefined ? pubDoc.cloudinaryPublicId || null : existingProf?.cloudinary_public_id ?? null,
          b2_file_id: pubDoc?.b2FileId !== undefined ? pubDoc.b2FileId || null : existingProf?.b2_file_id ?? null,
          b2_file_name: pubDoc?.b2FileName !== undefined ? pubDoc.b2FileName || null : existingProf?.b2_file_name ?? null,
        });
      } catch (dbErr: any) {
        if (String(dbErr?.message || '').toUpperCase().includes('UNIQUE')) {
          upsertedFormatted = upsertProfile({
            id: userId,
            username: safeUsername,
            display_name:
              (pubDoc?.displayName ? String(pubDoc.displayName).trim() : null) ||
              existingProf?.display_name ||
              safeUsername,
            avatar_url:
              pubDoc?.avatarUrl !== undefined ? pubDoc.avatarUrl || null : existingProf?.avatar_url ?? null,
            bio:
              pubDoc?.bio !== undefined && pubDoc.bio !== null
                ? String(pubDoc.bio)
                : existingProf?.bio ?? 'Hey there! I am using LiveConnect.',
            gender: pubDoc?.gender !== undefined ? pubDoc.gender || null : existingProf?.gender ?? null,
            country: pubDoc?.country !== undefined ? pubDoc.country || null : existingProf?.country ?? null,
            email: (privDoc?.email ? String(privDoc.email).trim().toLowerCase() : null) || existingProf?.email || currentUser?.email || null,
            age: validAge,
            is_private: true,
            bubble_style: bubbleCandidate,
            is_verified: Boolean(pubDoc?.isVerified || privDoc?.isVerified || existingProf?.is_verified || currentUser?.is_verified),
          });
        } else {
          throw dbErr;
        }
      }

      if (upsertedFormatted) {
        serverProfilesStore.set(userId, upsertedFormatted);
        if (upsertedFormatted.username) registeredUsernames.set(upsertedFormatted.username.toLowerCase(), userId);
      }
      const savedRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
      return savedRow || existingProf || null;
    } catch {
      return existingProf || null;
    } finally {
      firestoreHydrationInFlight.delete(cacheKey);
    }
  })();

  firestoreHydrationInFlight.set(cacheKey, job);
  return job;
}

const APPEAL_ALLOWED_API_PATHS = new Set([
  '/appeals',
  '/appeals/me',
  '/appeals/upload',
  '/account/export-data',
  '/account/status',
  '/account/templates',
  '/account/delete',
  '/account/deactivate',
  '/account/reactivate',
  '/account/acknowledge-restored',
  '/auth/session',
  '/auth/firebase-session',
  '/auth/two-step/verify',
  '/auth/two-step/resend-otp',
  '/auth/logout',
  '/auth/check-ban-status',
  '/auth/login',
  '/auth/google',
  '/auth/send-otp',
  '/auth/verify-otp',
  '/auth/truecaller/initiate',
  '/auth/truecaller/status',
  '/auth/truecaller/verify-otp',
  '/auth/truecaller/verify-number',
  '/passkeys/login/options',
  '/passkeys/login/verify',
  '/health',
]);

const MAINTENANCE_BYPASS_PATHS = new Set([
  '/app/config',
  '/auth/session',
  '/auth/firebase-session',
  '/auth/two-step/verify',
  '/auth/two-step/resend-otp',
  '/auth/logout',
  '/auth/check-ban-status',
  '/passkeys/login/options',
  '/passkeys/login/verify',
  '/health',
]);

// Global API middleware: verifies live account status, force-logout, session validity, last_active_at, and maintenance mode
app.use('/api', async (req, res, next) => {
  try {
    const reqPath = req.path || '/';
    // Let dedicated Admin Router enforce strict 404 & PIN auth for /api/admin/*
    if (reqPath.startsWith('/admin/') || reqPath === '/admin') {
      return next();
    }

    const maintenanceOn = getAppSetting('maintenance_mode', 'false') === 'true';
    const maintenanceMessage = getAppSetting(
      'maintenance_message',
      'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
    );
    const isMediaServe = reqPath.startsWith('/media/file/') || reqPath.startsWith('/b2/file/');
    if (!isMediaServe) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Access-Control-Expose-Headers', 'X-Refreshed-Session-Token');
    }
    const isMaintenanceBypass = MAINTENANCE_BYPASS_PATHS.has(reqPath) || isMediaServe;

    const token = extractBearerToken(req);
    const headerSessionToken =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const headerFirebaseToken =
      typeof req.headers['x-firebase-token'] === 'string' ? req.headers['x-firebase-token'].trim() : '';

    if (!token) {
      if (maintenanceOn && !isMaintenanceBypass) {
        return res.status(503).json({
          error: maintenanceMessage,
          code: 'MAINTENANCE_MODE',
          maintenanceMode: true,
          maintenanceMessage,
        });
      }
      return next();
    }

    const sessionInfo = token.startsWith('lcs1.')
      ? getUserBySessionToken(token, {
          ...parseDeviceInfoFromRequest(req),
          deviceId: getRequestDeviceId(req),
        })
      : getUserBySessionToken(token);
    const fbClaims = sessionInfo ? null : await verifyFirebaseClaims(token);
    const headerSessionInfo = !sessionInfo && headerSessionToken ? getUserBySessionToken(headerSessionToken) : null;
    const rawUid = sessionInfo?.userRow?.id || fbClaims?.uid;
    if (!rawUid) {
      if (maintenanceOn && !isMaintenanceBypass) {
        return res.status(503).json({
          error: maintenanceMessage,
          code: 'MAINTENANCE_MODE',
          maintenanceMode: true,
          maintenanceMessage,
        });
      }
      return next();
    }

    let liveRow = await resolveLiveUserRow(rawUid, syncProfileCacheAfterModeration);
    if (!liveRow && fbClaims) {
      liveRow = ensureFirebaseUserRowSynced(fbClaims);
      if (liveRow && liveRow.id !== fbClaims.uid) {
        liveRow = (await resolveLiveUserRow(liveRow.id, syncProfileCacheAfterModeration)) || liveRow;
      }
    }
    if (!liveRow) return next();
    const uid = liveRow.id;

    // Backfill phone_hash if a wipe-restored profile has phone_number without phone_hash
    try {
      const profPhoneRow = db
        .prepare('SELECT phone_number, phone_hash FROM profiles WHERE id = ? LIMIT 1')
        .get(uid) as { phone_number?: string | null; phone_hash?: string | null } | undefined;
      if (profPhoneRow?.phone_number && !profPhoneRow.phone_hash) {
        db.prepare('UPDATE profiles SET phone_hash = ? WHERE id = ? AND phone_hash IS NULL').run(
          computePhoneHash(profPhoneRow.phone_number),
          uid
        );
      }
    } catch {}

    // Enforce revoked tracked sessions (remote device logout, password change) without false logouts after ephemeral DB wipes
    let restoredHeaderSessionToken: string | null = null;
    if (
      fbClaims &&
      headerSessionToken &&
      (!headerSessionInfo || headerSessionInfo.userRow.id !== uid) &&
      reqPath !== '/auth/logout' &&
      reqPath !== '/auth/firebase-session' &&
      reqPath !== '/health'
    ) {
      const fbAuthTimeMs = fbClaims.authTime ? fbClaims.authTime * 1000 : undefined;
      const fbIssuedMs = fbAuthTimeMs || (fbClaims.iat ? fbClaims.iat * 1000 : undefined);
      const restored = restoreFirebaseSessionRow(
        headerSessionToken,
        uid,
        parseDeviceInfoFromRequest(req),
        getRequestDeviceId(req),
        fbIssuedMs,
        fbAuthTimeMs
      );
      if (!restored.ok && restored.revoked) {
        return res.status(401).json({
          error: 'Your session has ended. Please sign in again.',
          code: 'FORCE_LOGOUT',
        });
      }
      if (restored.ok) {
        restoredHeaderSessionToken = restored.token;
        if (restored.replaced && restored.token) {
          res.setHeader('X-Refreshed-Session-Token', restored.token);
        }
      }
    }

    if (fbClaims?.emailVerified && !liveRow.email_confirmed) {
      markUserEmailLinkConfirmed(liveRow.id);
      liveRow = findUserById(liveRow.id) || liveRow;
    }

    let resolvedFbToken: string | null = fbClaims ? token : null;
    let resolvedFbUid: string | null = fbClaims?.uid || null;
    if (!fbClaims && headerFirebaseToken && headerFirebaseToken !== token) {
      const headerFbClaims = await verifyFirebaseClaims(headerFirebaseToken);
      const emailMatches =
        Boolean(headerFbClaims?.emailVerified && headerFbClaims?.email && liveRow.email) &&
        headerFbClaims!.email!.trim().toLowerCase() === liveRow.email.trim().toLowerCase();
      if (headerFbClaims?.uid && (headerFbClaims.uid === uid || emailMatches)) {
        resolvedFbToken = headerFirebaseToken;
        resolvedFbUid = headerFbClaims.uid;
      }
    }

    if (resolvedFbToken && resolvedFbUid) {
      cacheUserFirebaseToken(uid, resolvedFbToken, resolvedFbUid);
    }

    // Lazily hydrate wiped SQLite profile from Firestore on any Firebase API request if not already complete
    if (fbClaims && reqPath !== '/auth/logout' && reqPath !== '/auth/firebase-session' && reqPath !== '/health') {
      try {
        const profCheck = db
          .prepare('SELECT id, phone_number, age FROM profiles WHERE id = ? LIMIT 1')
          .get(uid) as { id?: string; phone_number?: string | null; age?: number | null } | undefined;
        if (!profCheck || !profCheck.phone_number || !profCheck.age || Number(profCheck.age) < 18) {
          await hydrateFirebaseProfileFromFirestore(
            token,
            uid,
            fbClaims.uid,
            restoredHeaderSessionToken || headerSessionToken || null
          ).catch(() => null);
        }
      } catch {}
    }

    if (
      resolvedFbToken &&
      resolvedFbUid &&
      reqPath !== '/auth/logout' &&
      reqPath !== '/auth/firebase-session' &&
      reqPath !== '/health'
    ) {
      try {
        const secRow = db
          .prepare('SELECT two_step_enabled FROM user_security WHERE user_id = ? LIMIT 1')
          .get(uid) as { two_step_enabled?: number } | undefined;
        const needTwoStepCheck = !secRow || !secRow.two_step_enabled || !hasRecentTwoStepCloudVerification(uid);
        const needCredsCheck = !hasRecentCredentialsCloudVerification(uid);
        if (needTwoStepCheck || needCredsCheck) {
          const [restoredTwoStep, restoredCreds] = await Promise.all([
            needTwoStepCheck
              ? restoreTwoStepFromFirestoreIfMissing(
                  req,
                  uid,
                  resolvedFbToken,
                  resolvedFbUid,
                  readEnvSetting
                ).catch(() => false)
              : Promise.resolve(false),
            needCredsCheck
              ? restoreCredentialsFromFirestoreIfMissing(
                  req,
                  uid,
                  resolvedFbToken,
                  resolvedFbUid,
                  readEnvSetting
                ).catch(() => false)
              : Promise.resolve(false),
          ]);
          if (restoredTwoStep || restoredCreds) {
            const candidateTok =
              restoredHeaderSessionToken ||
              (headerSessionInfo?.userRow?.id === uid ? headerSessionInfo.session.access_token : '') ||
              headerSessionToken ||
              (token.startsWith('lcs1.') ? token : '');
            if (candidateTok && candidateTok.startsWith('lcs1.')) {
              const nextTok = refreshSessionTokenForUserProfile(candidateTok, uid, {
                deviceId: getRequestDeviceId(req),
                meta: parseDeviceInfoFromRequest(req),
              });
              if (nextTok && nextTok !== candidateTok) {
                restoredHeaderSessionToken = nextTok;
                res.setHeader('X-Refreshed-Session-Token', nextTok);
              }
            }
          }
        }
      } catch {}
    }

    // Enforce server-side Force Logout timestamp (invalidates both SQLite sessions & older Firebase JWTs)
    if (liveRow.force_logout_after && reqPath !== '/auth/logout' && reqPath !== '/health') {
      const cutoffMs = Date.parse(liveRow.force_logout_after);
      const tokenIssuedMs = sessionInfo?.session?.created_at
        ? Date.parse(sessionInfo.session.created_at)
        : fbClaims?.iat
          ? fbClaims.iat * 1000
          : 0;
      if (Number.isFinite(cutoffMs) && (!tokenIssuedMs || tokenIssuedMs < cutoffMs - 2000)) {
        if (reqPath === '/app/config' || reqPath === '/auth/check-ban-status') {
          (req as any).forceLoggedOut = true;
        } else {
          return res.status(401).json({
            error: 'Your session was ended by an administrator. Please sign in again.',
            code: 'FORCE_LOGOUT',
          });
        }
      }
    }

    // Track user last_active_at (throttled every 30s per user)
    const nowMs = Date.now();
    const lastTouch = lastActiveTouchMap.get(uid) || 0;
    if (nowMs - lastTouch > 30_000) {
      lastActiveTouchMap.set(uid, nowMs);
      const nowIso = new Date(nowMs).toISOString();
      try {
        db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(nowIso, uid);
      } catch {}
    }

    // Track active session last_active_at (throttled every 5 minutes per session)
    const activeSessionToken =
      sessionInfo?.session?.access_token ||
      (headerSessionInfo?.userRow?.id === uid ? headerSessionInfo.session.access_token : null) ||
      restoredHeaderSessionToken ||
      null;
    if (activeSessionToken) {
      const sessLastTouch = sessionLastActiveTouchMap.get(activeSessionToken) || 0;
      if (nowMs - sessLastTouch > 5 * 60_000) {
        sessionLastActiveTouchMap.set(activeSessionToken, nowMs);
        updateSessionLastActive(activeSessionToken, new Date(nowMs).toISOString());
      }
    }

    const tokenScope = sessionInfo?.session?.token_scope || 'full';
    (req as any).authUserId = uid;
    (req as any).authUserRow = liveRow;
    (req as any).tokenScope = tokenScope;
    (req as any).fbClaims = fbClaims || null;
    (req as any).firebaseAuthToken = resolvedFbToken;
    (req as any).firebaseUid = resolvedFbUid;
    (req as any).currentSessionToken = activeSessionToken || null;

    // Enforce Maintenance Mode (admins can still enter)
    const effectiveAdminRole = resolveEffectiveAdminRole(liveRow);
    if (maintenanceOn && effectiveAdminRole === 'none' && !isMaintenanceBypass) {
      return res.status(503).json({
        error: maintenanceMessage,
        code: 'MAINTENANCE_MODE',
        maintenanceMode: true,
        maintenanceMessage,
      });
    }

    if (APPEAL_ALLOWED_API_PATHS.has(reqPath) || isMediaServe || reqPath.startsWith('/app/') || reqPath.startsWith('/support/')) {
      return next();
    }

    if (
      !liveRow.email_confirmed &&
      getUserVerificationMethod(liveRow) === 'email_link' &&
      !reqPath.startsWith('/auth/')
    ) {
      return res.status(403).json({
        error: 'Please click the verification link sent to your email before continuing.',
        code: 'EMAIL_VERIFICATION_REQUIRED',
      });
    }

    if (
      tokenScope === 'appeal_only' ||
      liveRow.status === 'suspended' ||
      liveRow.status === 'disabled' ||
      liveRow.status === 'deactivated'
    ) {
      return res.status(403).json({
        error:
          liveRow.status === 'disabled'
            ? 'Your account has been permanently disabled. Only the appeal and data-export APIs are permitted.'
            : liveRow.status === 'deactivated'
              ? 'Your account is deactivated. Please reactivate your account to continue.'
              : 'Your account has been suspended. Only the appeal and data-export APIs are permitted.',
        code: 'ACCOUNT_SUSPENDED',
        accountStatus: liveRow.status,
        banReason: liveRow.ban_reason || null,
        ruleBroken: liveRow.rule_broken || null,
        ruleLabel: formatRuleLabel(liveRow.rule_broken),
        banUntil: liveRow.ban_until || liveRow.banned_until || null,
        scheduledDeletionAt: liveRow.scheduled_deletion_at || null,
      });
    }

    const restrictedWriteRoutes = new Set([
      '/messages/send',
      '/messages/react',
      '/calls/create',
      '/relations/follow',
      '/conversations/create-or-get',
    ]);
    if (liveRow.status === 'restricted' && restrictedWriteRoutes.has(reqPath)) {
      return res.status(403).json({
        error: 'Your account is temporarily restricted from sending messages, starting calls, or following users.',
        code: 'ACCOUNT_RESTRICTED',
        accountStatus: 'restricted',
        restrictedUntil: liveRow.restricted_until || null,
      });
    }

    return next();
  } catch {
    return next();
  }
});

// Auth middleware: requires valid session or Firebase Bearer token AND verifies live account row
async function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const uid = (req as any).authUserId || (await verifyAuthToken(token));
  if (!uid) {
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
  if (!(req as any).authUserRow) {
    (req as any).authUserRow = await resolveLiveUserRow(uid, syncProfileCacheAfterModeration);
  }
  (req as any).authUserId = uid;
  return next();
}

// Sliding-window rate limiter for Block / Unblock endpoints (max 12 requests per 60s per user)
const blockRateLimitBuckets = new Map<string, number[]>();
const BLOCK_RATE_LIMIT_MAX = 12;
const BLOCK_RATE_LIMIT_WINDOW_MS = 60_000;

function blockRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anonymous');
  const now = Date.now();
  const windowStart = now - BLOCK_RATE_LIMIT_WINDOW_MS;
  const timestamps = (blockRateLimitBuckets.get(key) || []).filter((ts) => ts > windowStart);

  if (timestamps.length >= BLOCK_RATE_LIMIT_MAX) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + BLOCK_RATE_LIMIT_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: 'Too many block/unblock requests. Please wait a moment and try again.',
      retryAfterSeconds: retryAfterSec,
    });
  }

  timestamps.push(now);
  blockRateLimitBuckets.set(key, timestamps);
  return next();
}

// Sliding-window rate limiter for Appeal API (max 5 requests per 10 minutes per user)
const appealRateLimitBuckets = new Map<string, number[]>();
const APPEAL_RATE_LIMIT_MAX = 5;
const APPEAL_RATE_LIMIT_WINDOW_MS = 10 * 60_000;

function appealRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anonymous');
  const now = Date.now();
  const windowStart = now - APPEAL_RATE_LIMIT_WINDOW_MS;
  const timestamps = (appealRateLimitBuckets.get(key) || []).filter((ts) => ts > windowStart);

  if (timestamps.length >= APPEAL_RATE_LIMIT_MAX) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + APPEAL_RATE_LIMIT_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: 'Appeal submission rate limit exceeded. Please wait before submitting another request.',
      retryAfterSeconds: retryAfterSec,
    });
  }

  timestamps.push(now);
  appealRateLimitBuckets.set(key, timestamps);
  return next();
}

// Deterministic direct conversation ID
function getDeterministicDirectConvId(userA: string, userB: string): string {
  const sorted = [userA || '', userB || ''].sort().join(':');
  let h1 = 0x811c9dc5, h2 = 0x811c9dc5, h3 = 0x811c9dc5, h4 = 0x811c9dc5;
  for (let i = 0; i < sorted.length; i++) {
    const code = sorted.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 2246822507) >>> 0;
    h3 = Math.imul(h3 ^ ((code << 3) + i), 3266489909) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 5) + i), 1597334677) >>> 0;
  }
  h1 = (Math.imul(h1 ^ (h3 >>> 15), 2246822507) ^ h4) >>> 0;
  h2 = (Math.imul(h2 ^ (h4 >>> 13), 3266489909) ^ h1) >>> 0;
  h3 = (Math.imul(h3 ^ (h1 >>> 16), 1597334677) ^ h2) >>> 0;
  h4 = (Math.imul(h4 ^ (h2 >>> 11), 2654435761) ^ h3) >>> 0;

  const hex1 = h1.toString(16).padStart(8, '0');
  const hex2 = (h2 & 0xffff).toString(16).padStart(4, '0');
  const hex3 = '4' + ((h2 >>> 16) & 0x0fff).toString(16).padStart(3, '0');
  const hex4 = (0x8 | ((h3 >>> 28) & 0x3)).toString(16) + (h3 & 0x0fff).toString(16).padStart(3, '0');
  const hex5 = h4.toString(16).padStart(8, '0') + ((h3 >>> 12) & 0xffff).toString(16).padStart(4, '0');

  return `${hex1}-${hex2}-${hex3}-${hex4}-${hex5}`.toLowerCase();
}

function getProfileCachedOrDb(userId: string) {
  if (!userId) return null;
  const fromDb = getProfileById(userId);
  if (fromDb) {
    serverProfilesStore.set(userId, fromDb);
    return fromDb;
  }
  return serverProfilesStore.get(userId) || null;
}

function ensureProfileRecord(userId: string, meta?: any) {
  if (!userId) return null;
  const existing = getProfileById(userId);
  const incomingNonDefaultBubble =
    meta?.bubble_style && meta.bubble_style !== 'default' && isValidBubbleId(meta.bubble_style)
      ? meta.bubble_style
      : undefined;
  if (existing) {
    if (
      meta &&
      (meta.display_name ||
        meta.username ||
        meta.avatar_url ||
        meta.phone_number !== undefined ||
        incomingNonDefaultBubble)
    ) {
      const updated = upsertProfile({
        id: userId,
        username: meta.username || existing.username,
        display_name: meta.display_name || existing.display_name,
        avatar_url: meta.avatar_url !== undefined ? meta.avatar_url : existing.avatar_url,
        bio: meta.bio ?? existing.bio,
        country: meta.country ?? existing.country,
        gender: meta.gender ?? existing.gender,
        email: meta.email,
        ...(incomingNonDefaultBubble ? { bubble_style: incomingNonDefaultBubble } : {}),
        ...(meta.phone_number !== undefined ? { phone_number: meta.phone_number } : {}),
      });
      serverProfilesStore.set(userId, updated);
      return updated;
    }
    return existing;
  }
  const baseUname = (meta?.username || `user_${userId.slice(0, 8)}`)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '') || `user_${userId.slice(0, 6)}`;
  let candidate = baseUname;
  let suffix = 1;
  while (getProfileByUsername(candidate)) {
    candidate = `${baseUname}_${suffix++}`;
  }
  const created = upsertProfile({
    id: userId,
    username: candidate,
    display_name: meta?.display_name || meta?.full_name || candidate,
    avatar_url: meta?.avatar_url || null,
    bio: meta?.bio || 'Hey there! I am using LiveConnect.',
    country: meta?.country || 'India',
    gender: meta?.gender || null,
    email: meta?.email || null,
    phone_number: meta?.phone_number || null,
    ...(typeof meta?.is_private === 'boolean' ? { is_private: meta.is_private } : {}),
    ...(incomingNonDefaultBubble ? { bubble_style: incomingNonDefaultBubble } : {}),
    is_online: true,
  });
  serverProfilesStore.set(userId, created);
  registeredUsernames.set(created.username.toLowerCase(), userId);
  return created;
}

function resolveUserId(idOrUsername: string): string {
  if (!idOrUsername) return '';
  if (getProfileById(idOrUsername) || serverProfilesStore.has(idOrUsername)) return idOrUsername;
  const byUname = getProfileByUsername(idOrUsername);
  if (byUname) return byUname.id;
  return idOrUsername;
}

function isBlocked(userA: string, userB: string): boolean {
  if (!userA || !userB || userA === userB) return false;
  const row = db
    .prepare(
      'SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1'
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

// Reusable middleware: rejects action with 403 if either user has blocked the other
function requireNotBlocked(getTargetUserId: (req: express.Request) => string | undefined | null) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const actorId = (req as any).authUserId || req.body?.userId || req.body?.sender_id || req.body?.caller_id;
    const targetId = getTargetUserId(req);
    if (actorId && targetId && isBlocked(String(actorId), String(targetId))) {
      return res.status(403).json({ error: 'Action unavailable because a user block exists' });
    }
    return next();
  };
}

function getFriendPair(u1: string, u2: string): [string, string] {
  return u1 < u2 ? [u1, u2] : [u2, u1];
}

function getFriendDocId(u1: string, u2: string): string {
  const [a, b] = getFriendPair(u1, u2);
  return `${a}_${b}`;
}

function isFriend(userA: string, userB: string): boolean {
  if (!userA || !userB || userA === userB) return false;
  const [a, b] = getFriendPair(userA, userB);
  const row = db
    .prepare('SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? LIMIT 1')
    .get(a, b);
  return Boolean(row);
}

function hasPendingFriendRequest(requesterId: string, targetId: string): boolean {
  if (!requesterId || !targetId || requesterId === targetId) return false;
  const row = db
    .prepare("SELECT 1 FROM friend_requests WHERE requester_id = ? AND target_id = ? AND status = 'pending' LIMIT 1")
    .get(requesterId, targetId);
  return Boolean(row);
}

function isFollowing(_followerId: string, _followingId: string): boolean {
  return false;
}

function isMutualFollow(userA: string, userB: string): boolean {
  if (!userA || !userB || userA === userB) return false;
  return !isBlocked(userA, userB) && isFriend(userA, userB);
}

function isTargetUserHidden(userId?: string | null): boolean {
  if (!userId) return false;
  const row = db.prepare('SELECT status FROM users WHERE id = ? LIMIT 1').get(userId) as { status?: string } | undefined;
  return isAccountHiddenStatus(row?.status);
}

function getFollowCounts(_userId: string) {
  return {
    followersCount: 0,
    followingCount: 0,
  };
}

function addNotification(
  userId: string,
  actorId: string,
  type: string,
  title: string,
  message: string,
  referenceId?: string,
  actorMeta?: any,
  actorFbToken?: string
) {
  if (!userId || !actorId || userId === actorId) return;
  if (isBlocked(userId, actorId)) return;

  const tenSecAgo = new Date(Date.now() - 10000).toISOString();
  const dup = db
    .prepare(
      'SELECT * FROM notifications WHERE user_id = ? AND actor_id = ? AND type = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(userId, actorId, type, tenSecAgo) as any;

  const nowIso = new Date().toISOString();
  const actorObj = actorMeta || getProfileCachedOrDb(actorId) || { id: actorId, display_name: 'User', username: 'user' };

  if (dup) {
    db.prepare('UPDATE notifications SET title = ?, message = ?, created_at = ? WHERE id = ?').run(
      title,
      message,
      nowIso,
      dup.id
    );
    return {
      ...dup,
      title,
      message,
      created_at: nowIso,
      is_read: Boolean(dup.is_read),
      actor: actorObj,
    };
  }

  const id = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  db.prepare(`
    INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    userId,
    actorId,
    type,
    title,
    message,
    referenceId || actorId || null,
    JSON.stringify(actorObj),
    nowIso
  );

  // Mirror notification to Firestore when actor's Firebase token is available
  const cleanActorId = String(actorId || '').trim();
  const effectiveActorToken =
    (actorFbToken && actorFbToken.split('.').length === 3 ? actorFbToken : undefined) ||
    (cleanActorId && cleanActorId !== 'system' ? getCachedUserFirebaseToken(cleanActorId)?.idToken : undefined);

  if (effectiveActorToken && /^[a-zA-Z0-9_-]{1,128}$/.test(cleanActorId) && /^[a-zA-Z0-9_-]{1,128}$/.test(userId)) {
    const cleanTitle = String(title || 'Notification').trim().slice(0, 160) || 'Notification';
    const cleanMessage = String(message || 'New activity').trim().slice(0, 1000) || 'New activity';
    const fsNotifPayload: Record<string, any> = {
      id,
      userId,
      actorId: cleanActorId,
      type,
      title: cleanTitle,
      message: cleanMessage,
      isRead: false,
      ...((referenceId || actorId) ? { referenceId: String(referenceId || actorId).slice(0, 128) } : {}),
      ...(actorObj?.display_name ? { actorDisplayName: String(actorObj.display_name).slice(0, 80) } : {}),
      ...(actorObj?.username ? { actorUsername: String(actorObj.username).slice(0, 32) } : {}),
      ...(actorObj?.avatar_url ? { actorAvatarUrl: String(actorObj.avatar_url).slice(0, 1024) } : {}),
    };
    void fsRestSetOrPatchDoc(effectiveActorToken, `users/${userId}/notifications/${id}`, fsNotifPayload, {
      serverTimestampKeys: ['createdAt'],
      createOnly: true,
    }).catch(() => false);
  }

  return {
    id,
    user_id: userId,
    actor_id: actorId,
    type,
    title,
    message,
    reference_id: referenceId || actorId || null,
    is_read: false,
    created_at: nowIso,
    actor: actorObj,
  };
}

const VALID_CONV_MUTE_DURATIONS = new Set(['1h', '8h', '1w', 'always', 'off']);
const MAX_PINNED_CONVERSATIONS = 3;
const OFFICIAL_CHAT_ID = '__liveconnect_official__';
const VALID_DISAPPEARING_SECONDS = new Set([0, 86400, 604800, 7776000]);
const VALID_CHAT_THEMES = new Set<string>(CHAT_THEME_IDS);

function formatDisappearingLabel(seconds: number): string {
  if (seconds === 86400) return '24 hours';
  if (seconds === 604800) return '7 days';
  if (seconds === 7776000) return '90 days';
  return 'Off';
}

function extractCloudinaryPublicIdFromRow(row: any): { publicId: string | null; resourceType: 'image' | 'video' | 'raw' } {
  let cPublicId: string | null = row?.cloudinary_public_id || null;
  const mediaType = String(row?.media_type || '');
  const content = String(row?.content || '');
  const resourceType: 'image' | 'video' | 'raw' =
    mediaType === 'video' || content.startsWith('[VIDEO:')
      ? 'video'
      : mediaType === 'voice' || content.startsWith('[VOICE:')
      ? 'raw'
      : 'image';

  if (!cPublicId && row?.b2_file_id) {
    const rawB2 = String(row.b2_file_id).trim();
    if (rawB2.startsWith('b2:') || rawB2.includes('/')) {
      const b2Key = extractB2KeyFromRef(rawB2);
      if (b2Key) cPublicId = `b2:${b2Key}`;
    }
  }
  if (!cPublicId && content.includes('/api/b2/file/')) {
    const b2Key = extractB2KeyFromRef(content);
    if (b2Key) cPublicId = `b2:${b2Key}`;
  }
  if (!cPublicId && content.includes('cloudinary.com')) {
    const parts = content.split('/upload/');
    if (parts[1]) {
      const fileWithExt = parts[1].replace(/^v\d+\//, '').split(/[?:\]]/)[0];
      const dotIdx = fileWithExt.lastIndexOf('.');
      cPublicId = dotIdx > 0 ? fileWithExt.substring(0, dotIdx) : fileWithExt;
    }
  }
  return { publicId: cPublicId, resourceType };
}

function extractLocalFileIdsFromMessageRow(row: any): string[] {
  const ids = new Set<string>();
  const addSafe = (rawId: string | null | undefined) => {
    if (!rawId) return;
    const clean = path.basename(String(rawId).split('?')[0].trim());
    if (clean && /^[A-Za-z0-9_.-]+$/.test(clean)) {
      ids.add(clean);
    }
  };

  if (row?.b2_file_id) addSafe(row.b2_file_id);
  const content = String(row?.content || '');
  const mediaMatches = content.match(/\/api\/(?:media|b2)\/file\/([A-Za-z0-9_.-]+)/g);
  if (mediaMatches) {
    for (const m of mediaMatches) {
      const seg = m.split('/file/')[1];
      addSafe(seg);
    }
  }
  return Array.from(ids);
}

function hardDeleteMessageRows(rows: any[]) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const nowIso = new Date().toISOString();

  for (const row of rows) {
    if (!row?.id) continue;
    try {
      const { publicId, resourceType } = extractCloudinaryPublicIdFromRow(row);
      if (publicId) {
        deleteAssetFromCloudinary(publicId, resourceType).catch(() => {});
      }
      const localIds = extractLocalFileIdsFromMessageRow(row);
      for (const fid of localIds) {
        const candidates = [path.join(UPLOADS_DIR, fid), path.join(process.cwd(), 'uploads', fid)];
        for (const fp of candidates) {
          try {
            if (fs.existsSync(fp)) fs.unlinkSync(fp);
          } catch {}
        }
        try {
          db.prepare('DELETE FROM media_files WHERE id = ?').run(fid);
        } catch {}
      }
      db.prepare('INSERT OR IGNORE INTO deleted_messages (message_id, deleted_at) VALUES (?, ?)').run(row.id, nowIso);
      db.prepare('DELETE FROM message_reads WHERE message_id = ?').run(row.id);
      db.prepare('DELETE FROM messages WHERE id = ?').run(row.id);
      db.prepare('UPDATE conversations SET pinned_message_id = NULL WHERE id = ? AND pinned_message_id = ?').run(
        row.conversation_id,
        row.id
      );
    } catch {}
  }
}

function purgeExpiredMessages() {
  try {
    const nowIso = new Date().toISOString();
    const expiredRows = db
      .prepare(
        "SELECT * FROM messages WHERE expires_at IS NOT NULL AND expires_at != '' AND expires_at <= ? LIMIT 250"
      )
      .all(nowIso) as any[];
    if (expiredRows.length > 0) {
      hardDeleteMessageRows(expiredRows);
    }
  } catch (err: any) {
    console.warn('[Disappearing Messages Cleanup Notice]:', err?.message || err);
  }
}

const DEFAULT_CLOUD_MEDIA_RETENTION_DAYS = 0;
const cleanedCloudMessageIds = new Set<string>();

function getCloudMediaRetentionDays(): number {
  const raw = (readEnvSetting('CLOUD_MEDIA_RETENTION_DAYS') || '').trim();
  if (!raw) return DEFAULT_CLOUD_MEDIA_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_CLOUD_MEDIA_RETENTION_DAYS;
  return Math.floor(parsed);
}

/**
 * Frees Cloudinary + server disk copies for chat media older than CLOUD_MEDIA_RETENTION_DAYS
 * (default 0 = disabled; set > 0 in env to enable) while keeping the message records intact.
 * Never deletes profile pictures or family icons.
 */
function purgeExpiredCloudMedia() {
  const retentionDays = getCloudMediaRetentionDays();
  if (retentionDays <= 0) return;

  try {
    const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const rows = db
      .prepare(
        `SELECT id, media_type, content, cloudinary_public_id, b2_file_id
         FROM messages
         WHERE created_at <= ?
           AND (
             (cloudinary_public_id IS NOT NULL AND cloudinary_public_id != '')
             OR (b2_file_id IS NOT NULL AND b2_file_id != '')
             OR content LIKE '%res.cloudinary.com%'
             OR content LIKE '%/api/media/file/%'
             OR content LIKE '%/api/b2/file/%'
           )
         LIMIT 100`
      )
      .all(cutoffIso) as any[];

    let cleanedCount = 0;
    for (const row of rows) {
      if (!row?.id || cleanedCloudMessageIds.has(row.id)) continue;
      cleanedCloudMessageIds.add(row.id);

      const { publicId, resourceType } = extractCloudinaryPublicIdFromRow(row);
      if (publicId) {
        deleteAssetFromCloudinary(publicId, resourceType).catch(() => {});
      }

      const localIds = extractLocalFileIdsFromMessageRow(row);
      for (const fid of localIds) {
        const candidates = [path.join(UPLOADS_DIR, fid), path.join(process.cwd(), 'uploads', fid)];
        for (const fp of candidates) {
          try {
            if (fs.existsSync(fp)) fs.unlinkSync(fp);
          } catch {}
        }
        try {
          db.prepare('DELETE FROM media_files WHERE id = ?').run(fid);
        } catch {}
      }

      if (row.cloudinary_public_id || row.b2_file_id) {
        try {
          db.prepare('UPDATE messages SET cloudinary_public_id = NULL, b2_file_id = NULL WHERE id = ?').run(row.id);
        } catch {}
      }
      cleanedCount += 1;
    }

    // Bound memory growth of the dedup set
    if (cleanedCloudMessageIds.size > 5000) {
      cleanedCloudMessageIds.clear();
    }

    if (cleanedCount > 0) {
      console.log(`[Cloud Media Retention] Cleaned cloud copies for ${cleanedCount} message(s) older than ${retentionDays} days.`);
    }
  } catch (err: any) {
    console.warn('[Cloud Media Retention Notice]:', err?.message || err);
  }
}

function stripMessageContentForSearch(content: string): string {
  const raw = String(content || '');
  if (!raw || raw.startsWith('[CALL_LOG:') || raw.startsWith('[STICKER:') || raw.startsWith('[VOICE:')) {
    return '';
  }
  if (raw.startsWith('[IMAGE:') && raw.endsWith(']')) {
    const inside = raw.slice(7, -1);
    if (inside.startsWith('data:image')) {
      const b64 = inside.indexOf(';base64,');
      const colon = b64 !== -1 ? inside.indexOf(':', b64) : -1;
      return colon !== -1 ? inside.slice(colon + 1).trim() : '';
    }
    if (inside.startsWith('http://') || inside.startsWith('https://')) {
      const slash = inside.indexOf('/', 8);
      const colon = slash !== -1 ? inside.indexOf(':', slash) : -1;
      return colon !== -1 ? inside.slice(colon + 1).trim() : '';
    }
    const colon = inside.indexOf(':');
    return colon !== -1 ? inside.slice(colon + 1).trim() : '';
  }
  if (raw.startsWith('[VIDEO:') && raw.endsWith(']')) {
    const inside = raw.slice(7, -1);
    if (inside.startsWith('data:video')) {
      const b64 = inside.indexOf(';base64,');
      const colon = b64 !== -1 ? inside.indexOf(':', b64) : -1;
      return colon !== -1 ? inside.slice(colon + 1).trim() : '';
    }
    if (inside.startsWith('http://') || inside.startsWith('https://')) {
      const slash = inside.indexOf('/', 8);
      const colon = slash !== -1 ? inside.indexOf(':', slash) : -1;
      return colon !== -1 ? inside.slice(colon + 1).trim() : '';
    }
    const colon = inside.indexOf(':');
    return colon !== -1 ? inside.slice(colon + 1).trim() : '';
  }
  if ((raw.startsWith('[FILE:') || raw.startsWith('[DOC:')) && raw.endsWith(']')) {
    const inside = raw.slice(raw.indexOf(':') + 1, -1);
    const parts = inside.split(':');
    return parts.length > 2 ? parts.slice(2).join(':').trim() : '';
  }
  let text = raw;
  if (text.startsWith('[REPLY:')) {
    const closing = text.indexOf(']');
    if (closing !== -1) text = text.substring(closing + 1).trim();
  }
  return text;
}

function parseMediaBracket(raw: string, prefix: '[IMAGE:' | '[VIDEO:'): { url: string; caption: string } | null {
  if (!raw.startsWith(prefix) || !raw.endsWith(']')) return null;
  const inside = raw.slice(prefix.length, -1);
  if (inside.startsWith('data:')) {
    const b64 = inside.indexOf(';base64,');
    const colon = b64 !== -1 ? inside.indexOf(':', b64) : -1;
    return colon !== -1
      ? { url: inside.slice(0, colon), caption: inside.slice(colon + 1) }
      : { url: inside, caption: '' };
  }
  if (inside.startsWith('http://') || inside.startsWith('https://')) {
    const slash = inside.indexOf('/', 8);
    const colon = slash !== -1 ? inside.indexOf(':', slash) : -1;
    return colon !== -1
      ? { url: inside.slice(0, colon), caption: inside.slice(colon + 1) }
      : { url: inside, caption: '' };
  }
  const colon = inside.indexOf(':');
  return colon !== -1
    ? { url: inside.slice(0, colon), caption: inside.slice(colon + 1) }
    : { url: inside, caption: '' };
}

function parseDocBracket(raw: string): { url: string; fileName: string } | null {
  if (!(raw.startsWith('[FILE:') || raw.startsWith('[DOC:')) || !raw.endsWith(']')) return null;
  const inside = raw.slice(raw.indexOf(':') + 1, -1);
  if (inside.startsWith('http://') || inside.startsWith('https://')) {
    const slash = inside.indexOf('/', 8);
    const colon = slash !== -1 ? inside.indexOf(':', slash) : -1;
    if (colon !== -1) {
      return { url: inside.slice(0, colon), fileName: inside.slice(colon + 1) || 'Document' };
    }
    return { url: inside, fileName: 'Document' };
  }
  const colon = inside.indexOf(':');
  if (colon !== -1) {
    return { url: inside.slice(0, colon), fileName: inside.slice(colon + 1) || 'Document' };
  }
  return { url: inside, fileName: 'Document' };
}

function isDocUrl(urlStr: string): boolean {
  const pathPart = urlStr.split(/[?#]/)[0].toLowerCase();
  return /\.(pdf|docx?|xlsx?|pptx?|txt|csv|rtf|odt|zip|rar|7z)$/.test(pathPart);
}

function verifyCandidateConversationIds(
  allIds: string[],
  authUserId: string,
  otherUserId?: string
): { allowedIds: string[]; unauthorized: boolean } {
  if (allIds.length === 0) return { allowedIds: [], unauthorized: true };
  const placeholders = allIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT conversation_id, user_id FROM conversation_members WHERE conversation_id IN (${placeholders})`)
    .all(...allIds) as Array<{ conversation_id: string; user_id: string }>;

  const membersByConv = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!membersByConv.has(r.conversation_id)) {
      membersByConv.set(r.conversation_id, new Set());
    }
    membersByConv.get(r.conversation_id)!.add(r.user_id);
  }

  const allowedIds: string[] = [];
  for (const cid of allIds) {
    const mSet = membersByConv.get(cid);
    if (mSet && mSet.size > 0) {
      if (mSet.has(authUserId)) {
        allowedIds.push(cid);
      }
    } else if (otherUserId && typeof otherUserId === 'string') {
      const mem = ensureConversationMemberForAction(cid, authUserId, otherUserId);
      if (mem) allowedIds.push(cid);
    }
  }

  return { allowedIds, unauthorized: allowedIds.length === 0 };
}

function computeConvMuteValues(duration: string): { isMutedAlways: number; mutedUntil: string | null } {
  if (duration === 'always') return { isMutedAlways: 1, mutedUntil: null };
  if (duration === '1h') return { isMutedAlways: 0, mutedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
  if (duration === '8h') return { isMutedAlways: 0, mutedUntil: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() };
  if (duration === '1w') return { isMutedAlways: 0, mutedUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() };
  return { isMutedAlways: 0, mutedUntil: null };
}

function getConvMemberMuteState(
  convId: string,
  userId: string
): { isMutedAlways: boolean; mutedUntil: string | null; isMuted: boolean } {
  if (!convId || !userId) return { isMutedAlways: false, mutedUntil: null, isMuted: false };
  const row = db
    .prepare('SELECT is_muted_always, muted_until FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
    .get(convId, userId) as { is_muted_always?: number; muted_until?: string | null } | undefined;
  if (!row) return { isMutedAlways: false, mutedUntil: null, isMuted: false };

  const isMutedAlways = Boolean(row.is_muted_always);
  let mutedUntil = row.muted_until || null;
  if (mutedUntil) {
    const expMs = new Date(mutedUntil).getTime();
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
      mutedUntil = null;
      db.prepare('UPDATE conversation_members SET muted_until = NULL WHERE conversation_id = ? AND user_id = ?').run(
        convId,
        userId
      );
    }
  }
  return {
    isMutedAlways,
    mutedUntil,
    isMuted: isMutedAlways || Boolean(mutedUntil),
  };
}

function getClearedAtWatermark(convId: string): string {
  const nowIso = new Date().toISOString();
  const latestRow = db
    .prepare('SELECT MAX(created_at) as max_ts FROM messages WHERE conversation_id = ?')
    .get(convId) as { max_ts?: string | null } | undefined;
  const maxTs = latestRow?.max_ts;
  if (maxTs && new Date(maxTs).getTime() > new Date(nowIso).getTime()) {
    return maxTs;
  }
  return nowIso;
}

function ensureConversationMemberForAction(
  convId: string,
  authUserId: string,
  otherUserId?: string
): { conversation_id: string; user_id: string; is_pinned?: number; pinned_at?: string | null; muted_until?: string | null; is_muted_always?: number; cleared_at?: string | null; theme_id?: string | null } | null {
  if (!convId || !authUserId || convId === OFFICIAL_CHAT_ID) return null;
  let memberRow = db
    .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
    .get(convId, authUserId) as any;
  if (memberRow) return memberRow;

  // Support Firebase-created deterministic direct conversations that don't yet have a local SQLite row
  if (otherUserId && typeof otherUserId === 'string') {
    const canonical = getDeterministicDirectConvId(authUserId, otherUserId);
    if (canonical === convId && !isBlocked(authUserId, otherUserId) && !isTargetUserHidden(otherUserId)) {
      const nowIso = new Date().toISOString();
      db.prepare('INSERT OR IGNORE INTO conversations (id, type, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
        convId,
        'direct',
        nowIso,
        nowIso
      );
      db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
        convId,
        authUserId,
        'member',
        nowIso
      );
      if (otherUserId !== authUserId) {
        db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
          convId,
          otherUserId,
          'member',
          nowIso
        );
      }
      memberRow = db
        .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
        .get(convId, authUserId) as any;
      return memberRow || null;
    }
  }
  return null;
}

function countUserPinnedConversations(userId: string, excludeConvId?: string): number {
  const sql = excludeConvId
    ? `SELECT COUNT(*) as cnt FROM conversation_members cm
       LEFT JOIN deleted_conversations dc
         ON dc.conversation_id = cm.conversation_id AND dc.user_id IN (?, '*')
       WHERE cm.user_id = ? AND cm.is_pinned = 1 AND cm.conversation_id != ? AND dc.conversation_id IS NULL`
    : `SELECT COUNT(*) as cnt FROM conversation_members cm
       LEFT JOIN deleted_conversations dc
         ON dc.conversation_id = cm.conversation_id AND dc.user_id IN (?, '*')
       WHERE cm.user_id = ? AND cm.is_pinned = 1 AND dc.conversation_id IS NULL`;
  const row = (
    excludeConvId
      ? db.prepare(sql).get(userId, userId, excludeConvId)
      : db.prepare(sql).get(userId, userId)
  ) as { cnt?: number } | undefined;
  return Number(row?.cnt || 0);
}

// Format DB conversation row + members + last message
function buildConversationObject(convId: string, requestingUserId?: string) {
  const convRow = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!convRow) return null;

  const memberRows = db
    .prepare(
      'SELECT user_id, role, joined_at, is_pinned, pinned_at, muted_until, is_muted_always, cleared_at, theme_id FROM conversation_members WHERE conversation_id = ?'
    )
    .all(convId) as {
    user_id: string;
    role: string;
    joined_at: string;
    is_pinned?: number;
    pinned_at?: string | null;
    muted_until?: string | null;
    is_muted_always?: number;
    cleared_at?: string | null;
    theme_id?: string | null;
  }[];

  const memberIds = memberRows.map((m) => m.user_id);
  const memberRoles: Record<string, 'admin' | 'member'> = {};
  const membersMeta: Record<string, any> = {};

  for (const m of memberRows) {
    memberRoles[m.user_id] = m.role === 'admin' || m.user_id === convRow.owner_id ? 'admin' : 'member';
    const prof = getProfileCachedOrDb(m.user_id);
    if (prof) {
      membersMeta[m.user_id] = prof;
    }
  }

  const isGroup =
    convRow.type === 'group' ||
    Boolean(convRow.name) ||
    memberIds.length > 2;
  if (isGroup) return null;

  const reqMember = requestingUserId ? memberRows.find((m) => m.user_id === requestingUserId) : undefined;
  const clearedAt = reqMember?.cleared_at || null;
  const muteState = requestingUserId
    ? getConvMemberMuteState(convId, requestingUserId)
    : { isMutedAlways: false, mutedUntil: null, isMuted: false };
  const nowIso = new Date().toISOString();

  const msgRow = clearedAt
    ? (db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.conversation_id = ? AND dm.message_id IS NULL AND m.created_at > ?
             AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
           ORDER BY m.created_at DESC LIMIT 1`
        )
        .get(convId, clearedAt, nowIso) as any)
    : (db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.conversation_id = ? AND dm.message_id IS NULL
             AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
           ORDER BY m.created_at DESC LIMIT 1`
        )
        .get(convId, nowIso) as any);

  const lastMessage = msgRow ? formatMessageRow(msgRow) : null;

  let pinnedMessage: any = null;
  if (convRow.pinned_message_id) {
    const pinnedRow = db
      .prepare(
        `SELECT m.* FROM messages m
         LEFT JOIN deleted_messages dm ON m.id = dm.message_id
         WHERE m.id = ? AND m.conversation_id = ? AND dm.message_id IS NULL
           AND COALESCE(m.media_type, '') != 'system'
           AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
         LIMIT 1`
      )
      .get(convRow.pinned_message_id, convId, nowIso) as any;
    if (pinnedRow && (!clearedAt || new Date(pinnedRow.created_at).getTime() > new Date(clearedAt).getTime())) {
      pinnedMessage = formatMessageRow(pinnedRow);
    }
  }

  let unreadCount = 0;
  if (requestingUserId) {
    const unreadRow = clearedAt
      ? (db
          .prepare(
            `SELECT COUNT(*) as cnt FROM messages m
             LEFT JOIN deleted_messages dm ON m.id = dm.message_id
             LEFT JOIN message_reads mr ON m.id = mr.message_id AND mr.user_id = ?
             WHERE m.conversation_id = ? AND dm.message_id IS NULL
               AND m.created_at > ?
               AND COALESCE(m.media_type, '') != 'system'
               AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
               AND m.sender_id != ? AND m.is_read = 0 AND mr.message_id IS NULL`
          )
          .get(requestingUserId, convId, clearedAt, nowIso, requestingUserId) as { cnt: number })
      : (db
          .prepare(
            `SELECT COUNT(*) as cnt FROM messages m
             LEFT JOIN deleted_messages dm ON m.id = dm.message_id
             LEFT JOIN message_reads mr ON m.id = mr.message_id AND mr.user_id = ?
             WHERE m.conversation_id = ? AND dm.message_id IS NULL
               AND COALESCE(m.media_type, '') != 'system'
               AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
               AND m.sender_id != ? AND m.is_read = 0 AND mr.message_id IS NULL`
          )
          .get(requestingUserId, convId, nowIso, requestingUserId) as { cnt: number });
    unreadCount = Number(unreadRow?.cnt || 0);
  }

  const effectiveUpdatedAt = lastMessage?.created_at
    ? new Date(lastMessage.created_at).getTime() > new Date(convRow.updated_at || 0).getTime()
      ? lastMessage.created_at
      : convRow.updated_at
    : convRow.updated_at;

  let otherProfile: any = undefined;
  if (requestingUserId) {
    const otherId = memberIds.find((id) => id !== requestingUserId) || requestingUserId;
    otherProfile = membersMeta[otherId] ||
      getProfileCachedOrDb(otherId) || {
        id: otherId,
        username: 'user',
        display_name: 'User',
        avatar_url: null,
        bio: null,
        is_online: false,
        last_seen: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
  }

  const rawConvTheme = convRow.theme_id ? String(convRow.theme_id).trim() : '';
  const rawMemberTheme = reqMember?.theme_id ? String(reqMember.theme_id).trim() : '';
  const safeThemeId =
    rawConvTheme && rawConvTheme !== 'default' && isValidChatThemeId(rawConvTheme)
      ? rawConvTheme
      : rawMemberTheme && rawMemberTheme !== 'default' && isValidChatThemeId(rawMemberTheme)
      ? rawMemberTheme
      : 'default';

  return {
    id: convRow.id,
    type: 'direct' as const,
    pinned_message_id: convRow.pinned_message_id || null,
    pinned_message: pinnedMessage,
    disappearing_seconds: Number(convRow.disappearing_seconds || 0),
    theme_id: safeThemeId,
    member_ids: memberIds,
    members_meta: membersMeta,
    created_at: convRow.created_at,
    updated_at: effectiveUpdatedAt,
    other_member: otherProfile,
    last_message: lastMessage,
    unread_count: unreadCount,
    is_pinned: Boolean(reqMember?.is_pinned),
    pinned_at: reqMember?.pinned_at || null,
    muted_until: muteState.mutedUntil,
    is_muted_always: muteState.isMutedAlways,
    is_muted: muteState.isMuted,
    cleared_at: clearedAt,
  };
}

function formatMessageRow(row: any) {
  if (!row) return null;
  let reactions: Record<string, string[]> | undefined = undefined;
  if (row.reactions_json) {
    try {
      reactions = JSON.parse(row.reactions_json);
    } catch {
      reactions = undefined;
    }
  }
  let mentions: string[] | undefined = undefined;
  if (row.mentions_json) {
    try {
      mentions = JSON.parse(row.mentions_json);
    } catch {
      mentions = undefined;
    }
  }

  const sender = row.media_type === 'system' ? undefined : getProfileCachedOrDb(row.sender_id) || undefined;

  const readRows = db
    .prepare('SELECT message_id, user_id, read_at FROM message_reads WHERE message_id = ?')
    .all(row.id) as { message_id: string; user_id: string; read_at: string }[];

  return {
    id: row.id,
    conversation_id: row.conversation_id,
    sender_id: row.sender_id,
    content: row.content,
    reply_to_message_id: row.reply_to_message_id || null,
    reactions,
    mentions,
    media_type: row.media_type || undefined,
    cloudinary_public_id: row.cloudinary_public_id || undefined,
    b2_file_id: row.b2_file_id || undefined,
    b2_file_name: row.b2_file_name || undefined,
    bubble_style:
      row.bubble_style && isValidBubbleId(row.bubble_style) ? row.bubble_style : null,
    expires_at: row.expires_at || null,
    is_read: Boolean(row.is_read) || readRows.length > 0,
    reads: readRows.map((r) => ({
      id: `${r.message_id}_${r.user_id}`,
      message_id: r.message_id,
      user_id: r.user_id,
      read_at: r.read_at,
    })),
    sender,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ====================================================================
// ACCOUNT DELETION ENDPOINT
// ====================================================================
app.post('/api/account/delete', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const headerFbToken = String(req.headers['x-firebase-token'] || '').trim();
    const headerSessToken = String(req.headers['x-session-token'] || '').trim();

    let targetId: string | null = (req as any).authUserId || null;
    if (!targetId && token) {
      targetId = await verifyAuthToken(token);
    }
    if (!targetId && headerFbToken) {
      targetId = await verifyAuthToken(headerFbToken);
    }
    if (!targetId && headerSessToken) {
      targetId = await verifyAuthToken(headerSessToken);
    }

    if (!targetId) {
      return res.status(401).json({ error: 'Authentication required to delete your account.' });
    }

    const fbToken =
      (req as any).firebaseAuthToken ||
      headerFbToken ||
      (token && token.split('.').length === 3 ? token : null);
    const existingUserRow = findUserById(targetId);
    const existingProfRow = db
      .prepare('SELECT username, phone_hash FROM profiles WHERE id = ? LIMIT 1')
      .get(targetId) as { username?: string | null; phone_hash?: string | null } | undefined;

    serverProfilesStore.delete(targetId);
    for (const [uname, uId] of registeredUsernames.entries()) {
      if (uId === targetId) registeredUsernames.delete(uname);
    }

    const deletedNow = new Date().toISOString();
    db.exec('BEGIN');
    try {
      deleteAccountCompletely(targetId);
      recordDeletedAccountTombstone({
        userId: targetId,
        email: existingUserRow?.email || null,
        deletedBy: targetId,
        reason: 'self_delete',
        deletedAt: deletedNow,
      });
      db.exec('COMMIT');
    } catch (txErr) {
      try { db.exec('ROLLBACK'); } catch {}
      throw txErr;
    }
    invalidateTokenCachesForUser(targetId);

    // Mirror cleanup + permanent tombstone to Firestore using the caller's Firebase ID token
    const effectiveFbToken = fbToken || getCachedUserFirebaseToken(targetId);
    if (effectiveFbToken) {
      await Promise.allSettled([
        fsRestSetOrPatchDoc(effectiveFbToken, `deleted_accounts/${targetId}`, {
          userId: targetId,
          deletedBy: targetId,
          reason: 'self_delete',
          deletedAt: deletedNow,
        }),
        fsRestDeleteDoc(effectiveFbToken, `public_profiles/${targetId}`),
        fsRestDeleteDoc(effectiveFbToken, `users/${targetId}/private/info`),
        fsRestDeleteDoc(effectiveFbToken, `users/${targetId}/security/two_step`),
        fsRestDeleteDoc(effectiveFbToken, `users/${targetId}/security/credentials`),
        existingProfRow?.username
          ? fsRestDeleteDoc(effectiveFbToken, `usernames/${existingProfRow.username.toLowerCase()}`)
          : Promise.resolve(false),
        existingProfRow?.phone_hash
          ? fsRestDeleteDoc(effectiveFbToken, `phone_claims/${String(existingProfRow.phone_hash)}`)
          : Promise.resolve(false),
      ]);
    }

    return res.json({
      success: true,
      message: 'Account and all associated user data deleted permanently.',
    });
  } catch (error: any) {
    console.error('[Account Deletion Error]:', error);
    return res.status(500).json({ error: error?.message || 'Failed to delete account' });
  }
});

// ====================================================================
// AUTHENTICATION & USERNAME ENDPOINTS (SQLite Backed)
// ====================================================================

// 1. Check username availability
app.post('/api/auth/check-username', (req, res) => {
  try {
    const { username, excludeUserId } = req.body || {};
    if (!username) {
      return res.status(400).json({ available: false, message: 'Username is required' });
    }

    const clean = String(username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (clean.length < 3) {
      return res.json({
        available: false,
        message: 'Username must be at least 3 characters (letters, numbers, underscores only).',
      });
    }

    const existing = getProfileByUsername(clean);
    if (existing && (!excludeUserId || existing.id !== excludeUserId)) {
      registeredUsernames.set(clean, existing.id);
      return res.json({
        available: false,
        message: `@${clean} is already taken. Please choose another.`,
      });
    }

    return res.json({
      available: true,
      message: `@${clean} is available!`,
    });
  } catch (error: any) {
    return res.status(500).json({ available: false, message: error.message });
  }
});

// 2. Suggest unique username
app.post('/api/auth/suggest-username', (req, res) => {
  try {
    const { baseHint } = req.body || {};
    const cleanBase = String(baseHint || 'user')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '')
      .substring(0, 10);
    const base = cleanBase.length >= 3 ? cleanBase : 'user';

    for (let i = 0; i < 15; i++) {
      const randomSuffix = Math.floor(100 + Math.random() * 9000);
      const candidate = `${base}_${randomSuffix}`;
      if (!getProfileByUsername(candidate) && !registeredUsernames.has(candidate)) {
        return res.json({ username: candidate });
      }
    }

    return res.json({ username: `${base}_${Date.now().toString().slice(-4)}` });
  } catch {
    return res.json({ username: `user_${Math.floor(1000 + Math.random() * 9000)}` });
  }
});

// Legacy /api/auth/claim-username and /api/auth/create-account removed (unused by web and Android clients).

// 4a. Public Signup Verification Status (OTP vs Automatic Verification Link Fallback)
app.get('/api/auth/signup/verification-status', (req, res) => {
  try {
    const limit = getDailySmtpOtpLimit();
    const usage = getDailySmtpOtpUsage();
    const smtpConfigured = isSmtpConfigured();
    const limitReached = usage.exhausted || usage.count >= limit;
    const mode = limitReached ? 'verification_link' : 'otp';
    const rawEmail = typeof req.query?.email === 'string' ? req.query.email.trim().toLowerCase() : '';
    const linkModeToken = limitReached ? createSignedLinkFallbackToken(rawEmail || '*') : undefined;
    return res.json({
      mode,
      ...(linkModeToken ? { linkModeToken } : {}),
      smtpConfigured,
      limitReached,
      dailyUsed: usage.count,
      dailyLimit: limit,
      remaining: Math.max(0, limit - usage.count),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to check signup verification mode' });
  }
});

// 4b. Send 6-Digit Signup OTP (Auto-switches to verification_link at daily limit or SMTP quota failure)
app.post('/api/auth/signup/send-otp', async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const clientIp = getClientIp(req);
    const deviceId = getRequestDeviceId(req);

    const permanentBlock = findPermanentBanByIdentifier({ email: cleanEmail, deviceId });
    if (permanentBlock) {
      return res.status(403).json({
        error: `Account creation is permanently blocked because this ${permanentBlock.type} is associated with a permanently disabled account.`,
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    if (findUserByEmail(cleanEmail)) {
      return res.status(409).json({
        error: 'An account already exists with this email. Please log in or use Continue with Google.',
        code: 'EMAIL_ALREADY_EXISTS',
      });
    }

    if (!checkSlidingRateLimit(otpIpSendMap, `otp-ip:${clientIp}`, 25, 60 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many verification requests from this network. Please try again later.' });
    }

    const limit = getDailySmtpOtpLimit();
    const usage = getDailySmtpOtpUsage();
    const limitReached = usage.exhausted || usage.count >= limit;
    const now = Date.now();

    if (limitReached) {
      return res.json({
        success: true,
        mode: 'verification_link',
        linkModeToken: createSignedLinkFallbackToken(cleanEmail),
        reason: 'daily_limit_reached',
        dailyUsed: usage.count,
        dailyLimit: limit,
      });
    }

    // Keep the same OTP valid for 10 minutes until used or expired — never send a duplicate OTP email while active
    const existingOtp = db
      .prepare(
        'SELECT id, expires_at FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ? AND verified = 0 AND attempts < 5 ORDER BY created_at DESC LIMIT 1'
      )
      .get(cleanEmail, 'signup') as { id: string; expires_at: string } | undefined;

    if (existingOtp) {
      const expiresMs = new Date(existingOtp.expires_at).getTime();
      if (Number.isFinite(expiresMs) && expiresMs > now) {
        const remainingSeconds = Math.max(1, Math.ceil((expiresMs - now) / 1000));
        return res.json({
          success: true,
          mode: 'otp',
          alreadyActive: true,
          cooldownSeconds: remainingSeconds,
          remainingSeconds,
          expiresInMinutes: 10,
          dailyUsed: usage.count,
          dailyLimit: limit,
        });
      }
    }

    if (!isSmtpConfigured()) {
      return res.status(503).json({
        error: 'Email OTP service is not configured on the server yet (missing SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM). Please configure SMTP environment variables or use Continue with Google.',
        code: 'SMTP_NOT_CONFIGURED',
      });
    }

    const emailRecord = otpEmailSendMap.get(cleanEmail) || { lastSentAt: 0, timestamps: [] };
    const elapsedSec = Math.floor((now - emailRecord.lastSentAt) / 1000);
    if (emailRecord.lastSentAt && elapsedSec < 60) {
      const waitSec = 60 - elapsedSec;
      return res.status(429).json({
        error: `Please wait ${waitSec}s before requesting another code.`,
        retryAfterSeconds: waitSec,
      });
    }
    const recentEmailSends = emailRecord.timestamps.filter((t) => now - t < 60 * 60 * 1000);
    if (recentEmailSends.length >= 10) {
      return res.status(429).json({ error: 'Hourly OTP limit reached for this email. Please try again later.' });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashOtpCode(cleanEmail, code);
    const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();
    const nowIso = new Date(now).toISOString();

    const mailRes = await sendOtpEmailWithStatus(cleanEmail, code);
    if (!mailRes.ok) {
      if (mailRes.quotaExceeded || isDailySmtpOtpExhausted()) {
        const updatedUsage = getDailySmtpOtpUsage();
        return res.json({
          success: true,
          mode: 'verification_link',
          linkModeToken: createSignedLinkFallbackToken(cleanEmail),
          reason: 'daily_limit_reached',
          dailyUsed: updatedUsage.count,
          dailyLimit: limit,
        });
      }
      return res.status(502).json({
        error: 'Failed to send verification OTP email. Please check SMTP credentials or try again.',
      });
    }

    db.prepare('DELETE FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ?').run(cleanEmail, 'signup');
    db.prepare(
      'INSERT INTO user_otps (id, email, otp_code, type, verified, attempts, expires_at, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)'
    ).run(generateUUID(), cleanEmail, codeHash, 'signup', expiresAt, nowIso);

    recentEmailSends.push(now);
    otpEmailSendMap.set(cleanEmail, { lastSentAt: now, timestamps: recentEmailSends });
    const updatedUsage = getDailySmtpOtpUsage();

    return res.json({
      success: true,
      mode: 'otp',
      alreadyActive: false,
      cooldownSeconds: 600,
      remainingSeconds: 600,
      expiresInMinutes: 10,
      dailyUsed: updatedUsage.count,
      dailyLimit: limit,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to send verification code.' });
  }
});

// 4c. Verify 6-Digit Signup OTP (New Account Only)
app.post('/api/auth/signup/verify-otp', (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const cleanCode = String(req.body?.otpCode || '').trim();
    if (!cleanEmail || !/^\d{6}$/.test(cleanCode)) {
      return res.status(400).json({ error: 'Please enter a valid 6-digit verification code.' });
    }

    const clientIp = getClientIp(req);
    if (!checkSlidingRateLimit(authRateMap, `verify-otp:${clientIp}`, 30, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many verification attempts. Please try again later.' });
    }

    const row = db
      .prepare('SELECT * FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ? ORDER BY created_at DESC LIMIT 1')
      .get(cleanEmail, 'signup') as any;

    if (!row) {
      return res.status(400).json({ error: 'No verification code found. Please click Send OTP first.' });
    }
    if (row.verified) {
      return res.status(400).json({ error: 'This code was already used. Please request a new code if needed.' });
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'This verification code has expired. Please request a new one.' });
    }
    const currentAttempts = Number(row.attempts || 0);
    if (currentAttempts >= 5) {
      return res.status(429).json({ error: 'Too many incorrect attempts. Please request a new 6-digit code.' });
    }

    const submittedHash = hashOtpCode(cleanEmail, cleanCode);
    const matches = timingSafeEqualStr(String(row.otp_code), submittedHash);
    if (!matches) {
      const nextAttempts = currentAttempts + 1;
      db.prepare('UPDATE user_otps SET attempts = ? WHERE id = ?').run(nextAttempts, row.id);
      const remaining = Math.max(0, 5 - nextAttempts);
      return res.status(400).json({
        error: remaining > 0
          ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect attempts. Please request a new 6-digit code.',
      });
    }

    db.prepare('UPDATE user_otps SET verified = 1 WHERE id = ?').run(row.id);
    const otpToken = createSignedOtpProofToken(cleanEmail);

    return res.json({
      success: true,
      verified: true,
      otpToken,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to verify code.' });
  }
});

// 4d. Precheck Signup Fields Before Firebase User Creation
app.post('/api/auth/signup/precheck', (req, res) => {
  try {
    const {
      email,
      stage,
      verificationMode,
      otpToken,
      linkModeToken,
      username,
      displayName,
      bio,
      gender,
      country,
      phoneNumber,
      countryDialCode,
      age,
      ageConfirmed,
    } = req.body || {};

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const isDetailsStage = stage === 'details';
    const isLinkFallbackMode = verificationMode === 'link';
    if (!isDetailsStage) {
      if (isLinkFallbackMode) {
        const linkFallbackAllowed =
          verifySignedLinkFallbackToken(String(linkModeToken || ''), cleanEmail) ||
          isDailySmtpOtpExhausted();
        if (!linkFallbackAllowed) {
          return res.status(400).json({ error: 'Verification link mode is only available when the daily OTP limit is reached.' });
        }
      } else if (!verifySignedOtpProofToken(String(otpToken || ''), cleanEmail)) {
        return res.status(400).json({ error: 'Please verify your email with the 6-digit OTP first.' });
      }
    }

    const deviceId = getRequestDeviceId(req);
    const cleanUsername = String(username || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3 || cleanUsername.length > 32) {
      return res.status(400).json({ error: 'Username must be 3-32 characters (letters, numbers, underscores).' });
    }
    if (!String(displayName || '').trim()) {
      return res.status(400).json({ error: 'Display Name is required.' });
    }
    if (!gender) {
      return res.status(400).json({ error: 'Gender is required.' });
    }
    if (!country) {
      return res.status(400).json({ error: 'Country is required.' });
    }

    const parsedAge = Number(age);
    if (!Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return res.status(400).json({ error: 'Please enter a valid age.' });
    }
    if (parsedAge < 18) {
      return res.status(400).json({ error: 'LiveConnect is only for people aged 18 and above' });
    }
    if (ageConfirmed !== true) {
      return res.status(400).json({ error: 'Please confirm that you are 18 or older.' });
    }

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const permanentBlock = findPermanentBanByIdentifier({
      email: cleanEmail,
      phone: e164Phone,
      deviceId,
    });
    if (permanentBlock) {
      return res.status(403).json({
        error: `Account creation is permanently blocked because this ${permanentBlock.type} is associated with a permanently disabled account.`,
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    if (findUserByEmail(cleanEmail)) {
      return res.status(409).json({
        error: 'An account already exists with this email. Please log in or use Continue with Google.',
      });
    }

    const blockedText = findMatchedBannedWords(`${displayName || ''} ${cleanUsername} ${bio || ''}`).filter(
      (w) => w.action === 'block'
    );
    if (blockedText.length > 0) {
      return res.status(400).json({ error: 'Your profile fields contain a restricted word.' });
    }

    if (getProfileByUsername(cleanUsername)) {
      return res.status(409).json({ error: `@${cleanUsername} is already taken. Please choose another.` });
    }

    const phoneHash = computePhoneHash(e164Phone);
    const phoneClaimKey = computePhoneClaimKey(e164Phone);
    if (findOtherUserByPhone(phoneHash, e164Phone, '')) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    return res.json({
      success: true,
      verificationMode: isLinkFallbackMode ? 'link' : 'otp',
      phoneNumber: e164Phone,
      phoneHash: phoneClaimKey,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to validate signup details.' });
  }
});

// 4e. Complete Email + (OTP or Verification Link Fallback) + Password Signup in SQLite
app.post('/api/auth/signup/complete', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const claims = token ? await verifyFirebaseClaims(token) : null;
    if (!claims?.uid) {
      return res.status(401).json({ error: 'Valid Firebase authentication token required.' });
    }

    const {
      email,
      password,
      verificationMode,
      otpToken,
      linkModeToken,
      username,
      displayName,
      country,
      bio,
      gender,
      avatarUrl,
      phoneNumber,
      countryDialCode,
      age,
      ageConfirmed,
    } = req.body || {};

    const cleanEmail = String(claims.email || email || '').trim().toLowerCase();
    const hasValidOtp = Boolean(cleanEmail && verifySignedOtpProofToken(String(otpToken || ''), cleanEmail));
    const hasValidLinkMode =
      verificationMode === 'link' &&
      Boolean(
        cleanEmail &&
          (verifySignedLinkFallbackToken(String(linkModeToken || ''), cleanEmail) ||
            isDailySmtpOtpExhausted())
      );

    if (!hasValidOtp && !hasValidLinkMode) {
      return res.status(400).json({ error: 'Valid verified 6-digit email OTP proof or link fallback authorization is required.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanUsername = String(username || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters.' });
    }
    const parsedAge = Number(age);
    if (!Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 18 || parsedAge > 120) {
      return res.status(400).json({ error: 'LiveConnect is only for people aged 18 and above' });
    }
    if (ageConfirmed !== true) {
      return res.status(400).json({ error: 'Please confirm that you are 18 or older.' });
    }

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const deviceId = getRequestDeviceId(req);
    const permanentBlock = findPermanentBanByIdentifier({ email: cleanEmail, phone: e164Phone, deviceId });
    if (permanentBlock) {
      return res.status(403).json({
        error: `Account creation is permanently blocked because this ${permanentBlock.type} is associated with a permanently disabled account.`,
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    const taken = getProfileByUsername(cleanUsername);
    if (taken && taken.id !== claims.uid) {
      return res.status(409).json({ error: `@${cleanUsername} is already taken. Please choose another.` });
    }

    const phoneHash = computePhoneHash(e164Phone);
    const phoneClaimKey = computePhoneClaimKey(e164Phone);
    const existingPhoneOwner = findOtherUserByPhone(phoneHash, e164Phone, claims.uid);
    if (existingPhoneOwner) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    const nowIso = new Date().toISOString();
    const isSuperAdminEmail = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(claims.emailVerified);
    const assignedRole = isSuperAdminEmail ? 'admin' : 'user';
    const assignedAdminRole = isSuperAdminEmail ? 'super_admin' : 'none';
    const cleanDisplayName = String(displayName || cleanUsername).trim().slice(0, 80);
    const ipGeo = lookupIpGeo(req);

    const isEmailConfirmedNow = hasValidOtp ? 1 : claims.emailVerified ? 1 : 0;
    const verificationMethodValue = hasValidOtp
      ? 'otp'
      : claims.emailVerified
        ? 'email_link_verified'
        : 'email_link';

    let resolvedAvatarUrl: string | null =
      typeof avatarUrl === 'string' && avatarUrl.trim() ? avatarUrl.trim() : null;
    if (resolvedAvatarUrl && resolvedAvatarUrl.startsWith('data:image/')) {
      try {
        const match = resolvedAvatarUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          const imgMime = match[1].toLowerCase();
          const imgBuf = Buffer.from(match[2], 'base64');
          const sizeCheck = validateCloudinaryFileSize(imgBuf.length, 'profile');
          if (!sizeCheck.valid) {
            return res.status(400).json({ error: sizeCheck.error });
          }
          const uploaded = await uploadBufferToCloudinary({
            buffer: imgBuf,
            category: 'profile',
            userId: claims.uid,
            mimeType: imgMime,
            fileName: `signup_avatar_${Date.now()}.jpg`,
          });
          if (uploaded) {
            recordMediaAssetOwner({
              keys: [uploaded.cloudinary_public_id, uploaded.b2_file_id],
              ownerUserId: claims.uid,
              provider: uploaded.provider || 'cloudinary',
              category: 'profile',
              resourceType: uploaded.resource_type || 'image',
              url: uploaded.url || null,
            });
          }
          resolvedAvatarUrl = uploaded?.url || null;
        } else {
          resolvedAvatarUrl = null;
        }
      } catch (uploadErr: any) {
        console.warn('[signup/complete] Avatar upload notice:', uploadErr?.message || uploadErr);
        resolvedAvatarUrl = null;
      }
    }

    const meta = {
      display_name: cleanDisplayName,
      full_name: cleanDisplayName,
      username: cleanUsername,
      avatar_url: resolvedAvatarUrl,
      country: country || ipGeo?.country || 'India',
      gender: gender || null,
      provider: 'password',
      verification_method: verificationMethodValue,
    };

    const existingUser = findUserById(claims.uid);
    if (!existingUser) {
      db.prepare(`
        INSERT INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, last_active_at, last_device_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        claims.uid,
        cleanEmail,
        hashPassword(String(password)),
        isEmailConfirmedNow,
        JSON.stringify(meta),
        assignedRole,
        assignedAdminRole,
        nowIso,
        deviceId,
        nowIso,
        nowIso
      );
      recordActivityEvent({ eventType: 'user_signup', userId: claims.uid });
    } else {
      const preservedConfirmed = existingUser.email_confirmed ? 1 : isEmailConfirmedNow;
      db.prepare(`
        UPDATE users SET password_hash = ?, email_confirmed = ?, user_metadata = ?, last_device_id = COALESCE(?, last_device_id), updated_at = ?
        WHERE id = ?
      `).run(hashPassword(String(password)), preservedConfirmed, JSON.stringify(meta), deviceId, nowIso, claims.uid);
    }

    let profile;
    try {
      profile = upsertProfile({
        id: claims.uid,
        username: cleanUsername,
        display_name: cleanDisplayName,
        country: country || ipGeo?.country || 'India',
        bio: bio || 'Hey there! I am using LiveConnect.',
        gender: gender || null,
        avatar_url: resolvedAvatarUrl,
        email: cleanEmail,
        phone_number: e164Phone,
        phone_hash: phoneHash,
        age: parsedAge,
        city: ipGeo?.city || null,
        region: ipGeo?.region || null,
        location_source: ipGeo?.city || ipGeo?.region ? 'ip' : null,
        use_my_location: 1,
        is_online: true,
      });
    } catch (dbErr: any) {
      if (String(dbErr?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'This phone number or username is already registered with another LiveConnect account.',
        });
      }
      throw dbErr;
    }

    serverProfilesStore.set(claims.uid, profile);
    registeredUsernames.set(cleanUsername, claims.uid);
    db.prepare('DELETE FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ?').run(cleanEmail, 'signup');

    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const refreshedSessionToken = refreshSessionTokenForUserProfile(
      (req as any).currentSessionToken || headerSessTok || null,
      claims.uid
    );

    return res.json({
      success: true,
      profile,
      requiresEmailVerification: isEmailConfirmedNow === 0,
      phoneNumber: e164Phone,
      phoneHash: phoneClaimKey,
      age: parsedAge,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to complete signup.' });
  }
});

// 4f. Confirm Email Link Verification (Syncs Firebase email_verified === true to SQLite)
app.post('/api/auth/signup/confirm-email-link', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const claims = token ? await verifyFirebaseClaims(token) : null;
    if (!claims?.uid) {
      return res.status(401).json({ error: 'Valid Firebase authentication token required.' });
    }
    if (!claims.emailVerified) {
      return res.status(400).json({
        error: 'Your email verification link has not been confirmed yet. Please open your inbox and click the link first.',
        code: 'EMAIL_NOT_VERIFIED_YET',
      });
    }

    markUserEmailLinkConfirmed(claims.uid);
    invalidateTokenCachesForUser(claims.uid);
    return res.json({ success: true, emailVerified: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to confirm email verification.' });
  }
});

// Security OTP helpers & shared login session issuer (supports 2-step verification + device tracking)
async function sendOtpCodeForPurpose(
  email: string,
  purpose: string,
  title: string,
  subtitle: string
): Promise<{
  ok: boolean;
  unavailableReason?: 'smtp_unconfigured' | 'quota_exceeded' | 'cooldown' | 'send_failed';
  retryAfterSeconds?: number;
  alreadyActive?: boolean;
  remainingSeconds?: number;
}> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { ok: false, unavailableReason: 'send_failed' };
  }
  const now = Date.now();
  const existingOtp = db
    .prepare(
      'SELECT id, expires_at FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ? AND verified = 0 AND attempts < 5 ORDER BY created_at DESC LIMIT 1'
    )
    .get(cleanEmail, purpose) as { id: string; expires_at: string } | undefined;

  if (existingOtp) {
    const expiresMs = new Date(existingOtp.expires_at).getTime();
    if (Number.isFinite(expiresMs) && expiresMs > now) {
      return {
        ok: true,
        alreadyActive: true,
        remainingSeconds: Math.max(1, Math.ceil((expiresMs - now) / 1000)),
      };
    }
  }

  if (!isSmtpConfigured()) {
    return { ok: false, unavailableReason: 'smtp_unconfigured' };
  }
  if (isDailySmtpOtpExhausted()) {
    return { ok: false, unavailableReason: 'quota_exceeded' };
  }

  const rateKey = `${purpose}:${cleanEmail}`;
  const emailRecord = otpEmailSendMap.get(rateKey) || { lastSentAt: 0, timestamps: [] };
  const elapsedSec = Math.floor((now - emailRecord.lastSentAt) / 1000);
  if (emailRecord.lastSentAt && elapsedSec < 60) {
    return {
      ok: false,
      unavailableReason: 'cooldown',
      retryAfterSeconds: 60 - elapsedSec,
    };
  }

  const fromAddr = getFromAddress('LiveConnect Auth', readEnvSetting);
  if (!fromAddr) {
    return { ok: false, unavailableReason: 'smtp_unconfigured' };
  }

  const code = crypto.randomInt(100000, 1000000).toString();
  const codeHash = hashOtpCode(cleanEmail, code);
  const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();
  const nowIso = new Date(now).toISOString();

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #09090b; margin: 0; padding: 24px;">
  <div style="max-width: 460px; margin: 0 auto; background: #18181b; border-radius: 16px; padding: 32px 24px; border: 1px solid #27272a; text-align: center;">
    <h2 style="color: #38bdf8; margin-top: 0; margin-bottom: 8px; font-size: 24px; font-weight: 800;">LiveConnect</h2>
    <h3 style="color: #ffffff; margin: 0 0 10px 0; font-size: 17px;">${title}</h3>
    <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5; margin: 0 0 24px 0;">${subtitle}</p>
    <div style="background-color: #09090b; border: 1.5px solid #0284c7; border-radius: 12px; padding: 18px 20px; margin-bottom: 24px;">
      <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 34px; font-weight: 800; letter-spacing: 10px; color: #f4f4f5; display: block;">
        ${code}
      </span>
    </div>
    <p style="color: #71717a; font-size: 12px; line-height: 1.5; margin: 0;">This code expires in <strong style="color: #d4d4d8;">10 minutes</strong> and can only be used once.</p>
  </div>
</body>
</html>`;

  try {
    const transporter = createStandardTransporter();
    await transporter.sendMail({
      from: fromAddr,
      to: cleanEmail,
      subject: `${code} - LiveConnect ${title}`,
      html,
    });
    incrementDailySmtpOtpUsage();
  } catch (err: any) {
    const quotaExceeded = isSmtpQuotaOrLimitError(err);
    if (quotaExceeded) markDailySmtpOtpExhausted();
    return {
      ok: false,
      unavailableReason: quotaExceeded ? 'quota_exceeded' : 'send_failed',
    };
  }

  db.prepare('DELETE FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ?').run(cleanEmail, purpose);
  db.prepare(
    'INSERT INTO user_otps (id, email, otp_code, type, verified, attempts, expires_at, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)'
  ).run(generateUUID(), cleanEmail, codeHash, purpose, expiresAt, nowIso);

  const recent = emailRecord.timestamps.filter((t) => now - t < 60 * 60 * 1000);
  recent.push(now);
  otpEmailSendMap.set(rateKey, { lastSentAt: now, timestamps: recent });

  return { ok: true, alreadyActive: false, remainingSeconds: 600 };
}

function verifyOtpCodeForPurpose(
  email: string,
  purpose: string,
  code: string
): { ok: boolean; error?: string; status?: number } {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanCode = String(code || '').trim();
  if (!cleanEmail || !/^\d{6}$/.test(cleanCode)) {
    return { ok: false, status: 400, error: 'Please enter a valid 6-digit verification code.' };
  }
  const row = db
    .prepare('SELECT * FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ? ORDER BY created_at DESC LIMIT 1')
    .get(cleanEmail, purpose) as any;

  if (!row) {
    return { ok: false, status: 400, error: 'No verification code found. Please request a new code.' };
  }
  if (row.verified) {
    return { ok: false, status: 400, error: 'This code was already used. Please request a new one.' };
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false, status: 400, error: 'This verification code has expired. Please request a new one.' };
  }
  const attempts = Number(row.attempts || 0);
  if (attempts >= 5) {
    return { ok: false, status: 429, error: 'Too many incorrect attempts. Please request a new code.' };
  }
  const expectedHash = hashOtpCode(cleanEmail, cleanCode);
  if (!timingSafeEqualStr(String(row.otp_code), expectedHash)) {
    const nextAttempts = attempts + 1;
    db.prepare('UPDATE user_otps SET attempts = ? WHERE id = ?').run(nextAttempts, row.id);
    const remaining = Math.max(0, 5 - nextAttempts);
    return {
      ok: false,
      status: 400,
      error:
        remaining > 0
          ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect attempts. Please request a new code.',
    };
  }
  db.prepare('UPDATE user_otps SET verified = 1 WHERE id = ?').run(row.id);
  return { ok: true };
}

function maskChallengeEmailHint(email?: string | null): string | null {
  const clean = String(email || '').trim();
  const at = clean.indexOf('@');
  if (at <= 0) return clean || null;
  const local = clean.slice(0, at);
  const dom = clean.slice(at);
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(1, local.length - 2)))}${dom}`;
}

async function issueLoginSessionPayload(
  req: express.Request,
  userRowInput: DbUserRow,
  options?: {
    skipTwoStep?: boolean;
    isNewSignup?: boolean;
    suppressNewDeviceAlert?: boolean;
    extraFields?: Record<string, any>;
  }
): Promise<{ status: number; body: any }> {
  let userRow = userRowInput;
  if (userRow.status === 'deactivated') {
    db.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      userRow.id
    );
    userRow = findUserById(userRow.id) || userRow;
  }

  if (!options?.skipTwoStep) {
    const secRow = db
      .prepare('SELECT two_step_enabled, two_step_method FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userRow.id) as { two_step_enabled?: number; two_step_method?: string | null } | undefined;

    if (secRow?.two_step_enabled) {
      const method = (secRow.two_step_method || 'email') as TwoStepMethod;
      const challengeToken = signTwoStepChallengeToken(
        userRow.id,
        method,
        10 * 60 * 1000,
        readEnvSetting
      );
      let otpSent = false;
      let otpUnavailableReason: string | null = null;
      let emailMode: 'otp' | 'verification_link' | undefined;
      let linkSent = false;
      let linkAlreadyActive = false;
      let linkChallengeId: string | null = null;
      let cooldownSeconds: number | undefined;

      if (method === 'email' && userRow.email) {
        let shouldFallbackToLink = !isSmtpConfigured() || isDailySmtpOtpExhausted();

        if (!shouldFallbackToLink) {
          const otpRes = await sendOtpCodeForPurpose(
            userRow.email,
            'two_step',
            '2-Step Verification Code',
            'Enter this 6-digit verification code to complete signing in to LiveConnect.'
          );
          if (otpRes.ok) {
            otpSent = true;
            emailMode = 'otp';
          } else if (
            otpRes.unavailableReason === 'quota_exceeded' ||
            otpRes.unavailableReason === 'smtp_unconfigured'
          ) {
            shouldFallbackToLink = true;
          } else if (otpRes.unavailableReason === 'cooldown') {
            emailMode = 'otp';
            otpUnavailableReason = `Please wait ${otpRes.retryAfterSeconds || 60}s before requesting another code, or use a backup code.`;
          } else {
            emailMode = 'otp';
            otpUnavailableReason = 'Email codes are unavailable right now. Use a backup code to sign in.';
          }
        }

        if (shouldFallbackToLink) {
          emailMode = 'verification_link';
          const linkRes = await dispatchEmailLinkChallenge({
            req,
            userId: userRow.id,
            email: userRow.email,
            purpose: 'login_two_step',
            landingPath: '/api/auth/two-step/link-landing',
            readEnv: readEnvSetting,
            firebaseWebApiKey: getFirebaseWebApiKey() || '',
          });
          if (linkRes.ok && linkRes.challengeId) {
            linkSent = true;
            linkAlreadyActive = Boolean(linkRes.alreadyActive);
            linkChallengeId = linkRes.challengeId;
            cooldownSeconds = linkRes.cooldownSeconds || 60;
            otpUnavailableReason = null;
          } else {
            linkSent = false;
            linkChallengeId = null;
            otpUnavailableReason =
              linkRes.message || 'Email verification is unavailable right now. Use a backup code to sign in.';
          }
        }
      }

      return {
        status: 200,
        body: {
          success: false,
          two_step_required: true,
          method,
          challengeToken,
          emailHint: maskChallengeEmailHint(userRow.email),
          unusedBackupCodesCount: getUnusedBackupCodesCount(userRow.id),
          otpSent,
          emailMode,
          linkSent,
          linkAlreadyActive,
          linkChallengeId,
          cooldownSeconds,
          otpUnavailableReason,
        },
      };
    }
  }

  const deviceId = getRequestDeviceId(req);
  const deviceInfo = parseDeviceInfoFromRequest(req);
  const { isNewDevice } = hasUserSeenDeviceBefore(userRow.id, deviceId, userRow.last_device_id);

  const session = createSessionForUser(userRow.id, 30, 'full', deviceId, {
    deviceName: deviceInfo.deviceName,
    platform: deviceInfo.platform,
    userAgent: deviceInfo.userAgent,
    ip: deviceInfo.ip,
    city: deviceInfo.city,
  });

  if (!options?.isNewSignup && !options?.suppressNewDeviceAlert && isNewDevice) {
    recordSecurityAlert({
      userId: userRow.id,
      userEmail: userRow.email,
      type: 'new_device_login',
      title: 'New device login',
      detail: `Your account was signed into from ${deviceInfo.deviceName} (${deviceId?.slice(0, 12) || 'device'}).`,
      deviceLabel: deviceInfo.deviceName,
      city: deviceInfo.city,
      readEnv: readEnvSetting,
    });
  }

  const profile = getProfileById(userRow.id);
  if (profile) {
    upsertProfile({
      id: userRow.id,
      username: profile.username,
      display_name: profile.display_name,
      is_online: true,
    });
    serverProfilesStore.set(userRow.id, { ...profile, is_online: true, status: userRow.status });
  }

  return {
    status: 200,
    body: {
      success: true,
      session,
      user: formatAuthUser(userRow),
      profile: profile ? { ...profile, is_online: true, status: userRow.status } : null,
      needsOnboarding: !profile,
      restoredNoticePending: Boolean(userRow.restored_notice_pending),
      ...(options?.extraFields || {}),
    },
  };
}

// 5. Email or Username / Password Login (Verifies via Firebase Auth REST + SQLite fallback)
app.post('/api/auth/login-with-username', async (req, res) => {
  try {
    const rawIdentifier = String(req.body?.identifier || req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    if (!rawIdentifier || !password) {
      return res.status(400).json({ error: 'Email or username and password are required.' });
    }

    const clientIp = getClientIp(req);
    if (!checkSlidingRateLimit(authRateMap, `login:${clientIp}`, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes and try again.' });
    }

    const deviceId = getRequestDeviceId(req);
    const isEmail = rawIdentifier.includes('@');
    let userRow: DbUserRow | undefined;

    if (isEmail) {
      userRow = findUserByEmail(rawIdentifier.toLowerCase());
    } else {
      const cleanUsername = rawIdentifier.replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (cleanUsername.length >= 3) {
        const prof = getProfileByUsername(cleanUsername);
        if (prof?.id) {
          userRow = findUserById(prof.id);
        }
      }
    }

    const firebaseApiKey = getFirebaseWebApiKey();
    let verifiedViaFirebase = false;
    let firebaseUserNotFound = false;
    let fbLoginIdToken: string | null = null;
    let fbLoginUid: string | null = null;

    if (!userRow && isEmail && firebaseApiKey) {
      try {
        const cleanEmailLogin = rawIdentifier.trim().toLowerCase();
        const fbRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(firebaseApiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: cleanEmailLogin,
              password,
              returnSecureToken: true,
            }),
          }
        );
        if (fbRes.ok) {
          const fbJson = (await fbRes.json().catch(() => null)) as { idToken?: string; localId?: string } | null;
          if (fbJson?.idToken && fbJson?.localId) {
            const claims = await verifyFirebaseClaims(fbJson.idToken);
            if (claims) {
              userRow = ensureFirebaseUserRowSynced(claims);
              if (userRow) {
                verifiedViaFirebase = true;
                fbLoginIdToken = fbJson.idToken;
                fbLoginUid = fbJson.localId;
                db.prepare(
                  'UPDATE users SET password_hash = ?, email_confirmed = CASE WHEN ? = 1 THEN 1 ELSE email_confirmed END, updated_at = ? WHERE id = ?'
                ).run(
                  hashPassword(password),
                  claims.emailVerified ? 1 : 0,
                  new Date().toISOString(),
                  userRow.id
                );
                await hydrateFirebaseProfileFromFirestore(fbJson.idToken, userRow.id, fbJson.localId).catch(() => null);
              }
            }
          }
        } else {
          const errJson = (await fbRes.json().catch(() => null)) as { error?: { message?: string } } | null;
          const fbMsg = errJson?.error?.message || '';
          if (fbMsg.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
            return res.status(429).json({ error: 'Too many failed login attempts. Please try again later or reset your password.' });
          }
          if (fbMsg.includes('USER_DISABLED')) {
            return res.status(403).json({ error: 'This account has been disabled.' });
          }
        }
      } catch {}
    }

    if (!userRow) {
      return res.status(401).json({ error: 'Invalid email/username or password.' });
    }

    if (!verifiedViaFirebase && firebaseApiKey) {
      try {
        const fbRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(firebaseApiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: userRow.email,
              password,
              returnSecureToken: true,
            }),
          }
        );
        if (fbRes.ok) {
          verifiedViaFirebase = true;
          const fbJson = (await fbRes.json().catch(() => null)) as { idToken?: string; localId?: string } | null;
          if (fbJson?.idToken && fbJson?.localId) {
            fbLoginIdToken = fbJson.idToken;
            fbLoginUid = fbJson.localId;
          }
          db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
            hashPassword(password),
            new Date().toISOString(),
            userRow.id
          );
          if (fbLoginIdToken && fbLoginUid) {
            await hydrateFirebaseProfileFromFirestore(fbLoginIdToken, userRow.id, fbLoginUid).catch(() => null);
          }
        } else {
          const errJson = (await fbRes.json().catch(() => null)) as { error?: { message?: string } } | null;
          const fbMsg = errJson?.error?.message || '';
          if (fbMsg.includes('EMAIL_NOT_FOUND')) {
            firebaseUserNotFound = true;
          } else if (fbMsg.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
            return res.status(429).json({ error: 'Too many failed login attempts. Please try again later or reset your password.' });
          } else if (fbMsg.includes('USER_DISABLED')) {
            return res.status(403).json({ error: 'This account has been disabled.' });
          } else if (userRow.password_hash && verifyPassword(password, userRow.password_hash)) {
            // Allow local password verification for Google-only users who set a LiveConnect password in Settings
            firebaseUserNotFound = true;
          } else {
            return res.status(401).json({
              error: 'Invalid email/username or password. If you signed up with Google, use Continue with Google or Forgot Password.',
            });
          }
        }
      } catch {
        firebaseUserNotFound = true;
      }
    } else if (!verifiedViaFirebase) {
      firebaseUserNotFound = true;
    }

    if (!verifiedViaFirebase) {
      if (!firebaseUserNotFound || !userRow.password_hash || !verifyPassword(password, userRow.password_hash)) {
        return res.status(401).json({
          error: 'Invalid email/username or password. If you signed up with Google, use Continue with Google or Forgot Password.',
        });
      }
    }

    userRow = (await resolveLiveUserRow(userRow.id, syncProfileCacheAfterModeration)) || userRow;
    if (userRow.status === 'suspended' || userRow.status === 'disabled') {
      revokeAllSessionsForUser(userRow.id);
      const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deviceId);
      const latestBan = db
        .prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(userRow.id) as any;

      return res.status(403).json({
        error:
          userRow.status === 'disabled'
            ? 'Your account has been permanently disabled.'
            : 'Your account has been suspended.',
        banned: true,
        accountStatus: userRow.status,
        banReason: userRow.ban_reason || latestBan?.reason || 'Community Guidelines violation',
        ruleBroken: userRow.rule_broken || latestBan?.rule_broken || 'community_guidelines',
        ruleLabel: formatRuleLabel(userRow.rule_broken || latestBan?.rule_broken),
        banUntil: userRow.ban_until || userRow.banned_until || null,
        bannedUntil: userRow.ban_until || userRow.banned_until || null,
        scheduledDeletionAt: userRow.scheduled_deletion_at || null,
        strikeCount: Number(userRow.strike_count || 0),
        appealSession,
        user: formatAuthUser(userRow),
      });
    }

    if (fbLoginIdToken && fbLoginUid) {
      cacheUserFirebaseToken(userRow.id, fbLoginIdToken, fbLoginUid);
      await Promise.all([
        restoreTwoStepFromFirestoreIfMissing(req, userRow.id, fbLoginIdToken, fbLoginUid, readEnvSetting),
        restoreCredentialsFromFirestoreIfMissing(req, userRow.id, fbLoginIdToken, fbLoginUid, readEnvSetting),
      ]);
    } else {
      const hdrFbTok = typeof req.headers['x-firebase-token'] === 'string' ? req.headers['x-firebase-token'].trim() : '';
      if (hdrFbTok) {
        const hdrClaims = await verifyFirebaseClaims(hdrFbTok);
        const matchesUser = Boolean(
          hdrClaims?.uid &&
            (hdrClaims.uid === userRow.id ||
              (hdrClaims.emailVerified &&
                hdrClaims.email &&
                userRow.email &&
                hdrClaims.email.trim().toLowerCase() === userRow.email.trim().toLowerCase()))
        );
        if (matchesUser && hdrClaims?.uid) {
          cacheUserFirebaseToken(userRow.id, hdrFbTok, hdrClaims.uid);
          await Promise.all([
            restoreTwoStepFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
            restoreCredentialsFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
          ]);
        }
      }
      const hdrSessTok = typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
      if (hdrSessTok.startsWith('lcs1.')) {
        const parsedTok = verifySignedSessionToken(hdrSessTok);
        if (parsedTok && parsedTok.uid === userRow.id && !isSessionTokenRevoked(hdrSessTok, userRow.id, parsedTok.iat * 1000)) {
          if (parsedTok.ts) restoreUserSecurityFromSnapshotBlob(userRow.id, parsedTok.ts);
          if (parsedTok.cr) restoreUserCredentialsFromSnapshotBlob(userRow.id, parsedTok.cr);
        }
      }
    }

    const issued = await issueLoginSessionPayload(req, userRow, {
      extraFields: {
        email: userRow.email,
        isFirebaseAccount: verifiedViaFirebase,
      },
    });
    return res.status(issued.status).json(issued.body);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to sign in.' });
  }
});

// 5b. Forgot Password (Sends Firebase Password Reset Link via Email or Username without Enumeration)
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const rawIdentifier = String(req.body?.identifier || req.body?.email || '').trim();
    if (!rawIdentifier) {
      return res.status(400).json({ error: 'Please enter your email or username.' });
    }

    const clientIp = getClientIp(req);
    if (!checkSlidingRateLimit(authRateMap, `forgot:${clientIp}`, 10, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many password reset requests. Please try again later.' });
    }

    let targetEmail = '';
    if (rawIdentifier.includes('@')) {
      targetEmail = rawIdentifier.toLowerCase();
    } else {
      const cleanUsername = rawIdentifier.replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (cleanUsername.length >= 3) {
        const prof = getProfileByUsername(cleanUsername);
        if (prof?.id) {
          const userRow = findUserById(prof.id);
          if (userRow?.email) targetEmail = userRow.email;
        }
      }
    }

    const firebaseApiKey = getFirebaseWebApiKey();
    if (targetEmail && firebaseApiKey) {
      await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(firebaseApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestType: 'PASSWORD_RESET',
            email: targetEmail,
          }),
        }
      ).catch(() => null);
    }

    return res.json({
      success: true,
      message: 'If an account matches that email or username, a password reset link has been sent to the registered email.',
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to send password reset link.' });
  }
});

// 5c. Legacy Email/Password Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const clientIp = getClientIp(req);
    if (!checkSlidingRateLimit(authRateMap, `login:${clientIp}`, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const deviceId = getRequestDeviceId(req);
    let userRow = findUserByEmail(cleanEmail);
    if (!userRow) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    if (!userRow.password_hash || !verifyPassword(String(password), userRow.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    userRow = (await resolveLiveUserRow(userRow.id, syncProfileCacheAfterModeration)) || userRow;

    if (userRow.status === 'suspended' || userRow.status === 'disabled') {
      // Ensure active sessions are revoked and issue an appeal-only token for the Suspension/Appeal screen
      revokeAllSessionsForUser(userRow.id);
      const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deviceId);
      const latestBan = db
        .prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(userRow.id) as any;

      return res.status(403).json({
        error:
          userRow.status === 'disabled'
            ? 'Your account has been permanently disabled.'
            : 'Your account has been suspended.',
        banned: true,
        accountStatus: userRow.status,
        banReason: userRow.ban_reason || latestBan?.reason || 'Community Guidelines violation',
        ruleBroken: userRow.rule_broken || latestBan?.rule_broken || 'community_guidelines',
        ruleLabel: formatRuleLabel(userRow.rule_broken || latestBan?.rule_broken),
        banUntil: userRow.ban_until || userRow.banned_until || null,
        bannedUntil: userRow.ban_until || userRow.banned_until || null,
        scheduledDeletionAt: userRow.scheduled_deletion_at || null,
        strikeCount: Number(userRow.strike_count || 0),
        appealSession,
        user: formatAuthUser(userRow),
      });
    }

    const hdrFbTok = typeof req.headers['x-firebase-token'] === 'string' ? req.headers['x-firebase-token'].trim() : '';
    if (hdrFbTok) {
      const hdrClaims = await verifyFirebaseClaims(hdrFbTok);
      const matchesUser = Boolean(
        hdrClaims?.uid &&
          (hdrClaims.uid === userRow.id ||
            (hdrClaims.emailVerified &&
              hdrClaims.email &&
              userRow.email &&
              hdrClaims.email.trim().toLowerCase() === userRow.email.trim().toLowerCase()))
      );
      if (matchesUser && hdrClaims?.uid) {
        cacheUserFirebaseToken(userRow.id, hdrFbTok, hdrClaims.uid);
        await Promise.all([
          restoreTwoStepFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
          restoreCredentialsFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
        ]);
      }
    }
    const hdrSessTok = typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    if (hdrSessTok.startsWith('lcs1.')) {
      const parsedTok = verifySignedSessionToken(hdrSessTok);
      if (parsedTok && parsedTok.uid === userRow.id && !isSessionTokenRevoked(hdrSessTok, userRow.id, parsedTok.iat * 1000)) {
        if (parsedTok.ts) restoreUserSecurityFromSnapshotBlob(userRow.id, parsedTok.ts);
        if (parsedTok.cr) restoreUserCredentialsFromSnapshotBlob(userRow.id, parsedTok.cr);
      }
    }

    const issued = await issueLoginSessionPayload(req, userRow);
    return res.status(issued.status).json(issued.body);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to sign in' });
  }
});

// 6. Google OAuth Login (verifies GIS ID Token or Google Access Token)
app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential, accessToken } = req.body || {};
    if (!credential && !accessToken) {
      return res.status(400).json({ error: 'Google credential or accessToken is required' });
    }

    let googleProfile: { email?: string; emailVerified?: boolean; name?: string; picture?: string; sub?: string } | null = null;

    if (credential) {
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
      );
      if (!verifyRes.ok) {
        return res.status(401).json({ error: 'Invalid Google credential token.' });
      }
      const info: any = await verifyRes.json();
      const configuredClientId = (process.env.VITE_GOOGLE_CLIENT_ID || '').trim();
      if (configuredClientId && info.aud && info.aud !== configuredClientId) {
        return res.status(401).json({ error: 'Google token audience mismatch.' });
      }
      googleProfile = {
        email: info.email,
        emailVerified: info.email_verified === true || info.email_verified === 'true',
        name: info.name,
        picture: info.picture,
        sub: info.sub,
      };
    } else if (accessToken) {
      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!userRes.ok) {
        return res.status(401).json({ error: 'Invalid Google access token.' });
      }
      const info: any = await userRes.json();
      googleProfile = {
        email: info.email,
        emailVerified: info.email_verified === true || info.email_verified === 'true',
        name: info.name,
        picture: info.picture,
        sub: info.sub,
      };
    }

    if (!googleProfile?.email) {
      return res.status(400).json({ error: 'Google account did not return an email address.' });
    }

    const cleanEmail = googleProfile.email.trim().toLowerCase();
    const googleEmailVerified = Boolean(googleProfile.emailVerified);
    if (cleanEmail === SUPER_ADMIN_EMAIL && !googleEmailVerified) {
      return res.status(403).json({ error: 'Google email must be verified to sign in with this account.' });
    }
    const deviceId = getRequestDeviceId(req);
    let userRow = findUserByEmail(cleanEmail);
    const nowIso = new Date().toISOString();
    const isNewGoogleUser = !userRow;

    if (!userRow) {
      const permanentBlock = findPermanentBanByIdentifier({ email: cleanEmail, deviceId });
      if (permanentBlock) {
        return res.status(403).json({
          error: `Account creation is permanently blocked because this ${permanentBlock.type} is associated with a permanently disabled account.`,
          code: 'PERMANENT_BAN_BLOCK',
        });
      }

      const userId = generateUUID();
      const meta = {
        full_name: googleProfile.name || cleanEmail.split('@')[0],
        name: googleProfile.name || cleanEmail.split('@')[0],
        avatar_url: googleProfile.picture || null,
        picture: googleProfile.picture || null,
        provider: 'google',
        google_sub: googleProfile.sub,
      };
      const isVerifiedSuperAdmin = cleanEmail === SUPER_ADMIN_EMAIL && googleEmailVerified;
      const assignedRole = isVerifiedSuperAdmin ? 'admin' : 'user';
      const assignedAdminRole = isVerifiedSuperAdmin ? 'super_admin' : 'none';
      db.prepare(`
        INSERT INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, last_active_at, last_device_id, created_at, updated_at)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        cleanEmail,
        googleEmailVerified ? 1 : 0,
        JSON.stringify(meta),
        assignedRole,
        assignedAdminRole,
        nowIso,
        deviceId,
        nowIso,
        nowIso
      );
      recordActivityEvent({ eventType: 'user_signup', userId });
      userRow = findUserById(userId)!;
    } else {
      userRow = (await resolveLiveUserRow(userRow.id, syncProfileCacheAfterModeration)) || userRow;
      if (userRow.status === 'suspended' || userRow.status === 'disabled') {
        revokeAllSessionsForUser(userRow.id);
        const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deviceId);
        return res.status(403).json({
          error:
            userRow.status === 'disabled'
              ? 'Your account has been permanently disabled.'
              : 'Your account has been suspended.',
          banned: true,
          accountStatus: userRow.status,
          banReason: userRow.ban_reason || 'Community Guidelines violation',
          ruleBroken: userRow.rule_broken || 'community_guidelines',
          ruleLabel: formatRuleLabel(userRow.rule_broken),
          banUntil: userRow.ban_until || userRow.banned_until || null,
          bannedUntil: userRow.ban_until || userRow.banned_until || null,
          scheduledDeletionAt: userRow.scheduled_deletion_at || null,
          strikeCount: Number(userRow.strike_count || 0),
          appealSession,
          user: formatAuthUser(userRow),
        });
      }

      if (userRow.status === 'deactivated') {
        db.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(nowIso, userRow.id);
      }

      let existingMeta: any = {};
      try { existingMeta = userRow.user_metadata ? JSON.parse(userRow.user_metadata) : {}; } catch {}
      const updatedMeta = {
        ...existingMeta,
        full_name: googleProfile.name || existingMeta.full_name,
        avatar_url: existingMeta.avatar_url || googleProfile.picture || null,
        provider: 'google',
      };
      db.prepare(
        'UPDATE users SET user_metadata = ?, email_confirmed = CASE WHEN ? = 1 THEN 1 ELSE email_confirmed END, last_device_id = COALESCE(?, last_device_id), updated_at = ? WHERE id = ?'
      ).run(
        JSON.stringify(updatedMeta),
        googleEmailVerified ? 1 : 0,
        deviceId,
        nowIso,
        userRow.id
      );
      userRow = findUserById(userRow.id)!;
    }

    const hdrFbTok = typeof req.headers['x-firebase-token'] === 'string' ? req.headers['x-firebase-token'].trim() : '';
    if (hdrFbTok) {
      const hdrClaims = await verifyFirebaseClaims(hdrFbTok);
      const matchesUser = Boolean(
        hdrClaims?.uid &&
          (hdrClaims.uid === userRow.id ||
            (hdrClaims.emailVerified &&
              hdrClaims.email &&
              userRow.email &&
              hdrClaims.email.trim().toLowerCase() === userRow.email.trim().toLowerCase()))
      );
      if (matchesUser && hdrClaims?.uid) {
        cacheUserFirebaseToken(userRow.id, hdrFbTok, hdrClaims.uid);
        await Promise.all([
          restoreTwoStepFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
          restoreCredentialsFromFirestoreIfMissing(req, userRow.id, hdrFbTok, hdrClaims.uid, readEnvSetting),
        ]);
      }
    }
    const hdrSessTok = typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    if (hdrSessTok.startsWith('lcs1.')) {
      const parsedTok = verifySignedSessionToken(hdrSessTok);
      if (parsedTok && parsedTok.uid === userRow.id && !isSessionTokenRevoked(hdrSessTok, userRow.id, parsedTok.iat * 1000)) {
        if (parsedTok.ts) restoreUserSecurityFromSnapshotBlob(userRow.id, parsedTok.ts);
        if (parsedTok.cr) restoreUserCredentialsFromSnapshotBlob(userRow.id, parsedTok.cr);
      }
    }

    if (!userRow.email_confirmed && googleEmailVerified) {
      try {
        db.prepare('UPDATE users SET email_confirmed = 1 WHERE id = ?').run(userRow.id);
        userRow = { ...userRow, email_confirmed: 1 };
      } catch {}
    }

    const issued = await issueLoginSessionPayload(req, userRow, {
      // Google sign-in/signup does not require email verification or 2-step verification
      skipTwoStep: true,
      isNewSignup: isNewGoogleUser,
    });
    return res.status(issued.status).json(issued.body);
  } catch (err: any) {
    console.error('[Google Auth Error]:', err);
    return res.status(500).json({ error: err.message || 'Google sign-in failed' });
  }
});

// 7. Get Current Session (verifies live status on DB, not just token validity)
app.get('/api/auth/session', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.json({ session: null, user: null, profile: null });
    }

    const authInfo = getUserBySessionToken(token, {
      ...parseDeviceInfoFromRequest(req),
      deviceId: getRequestDeviceId(req),
    });
    if (!authInfo) {
      return res.json({ session: null, user: null, profile: null });
    }

    const liveRow = (await resolveLiveUserRow(authInfo.user.id, syncProfileCacheAfterModeration)) || authInfo.userRow;
    const isBannedOrSuspended = liveRow.status === 'suspended' || liveRow.status === 'disabled';

    if (isBannedOrSuspended) {
      return res.json({
        session: authInfo.session,
        user: formatAuthUser(liveRow),
        profile: null,
        banned: true,
        accountStatus: liveRow.status,
        banReason: liveRow.ban_reason || null,
        ruleBroken: liveRow.rule_broken || null,
        ruleLabel: formatRuleLabel(liveRow.rule_broken),
        bannedUntil: liveRow.ban_until || liveRow.banned_until || null,
        banUntil: liveRow.ban_until || liveRow.banned_until || null,
        scheduledDeletionAt: liveRow.scheduled_deletion_at || null,
        strikeCount: Number(liveRow.strike_count || 0),
      });
    }

    if (authInfo.session.token_scope === 'appeal_only') {
      // Suspension was lifted! Upgrade to full session cleanly
      deleteSessionToken(token);
      const deviceInfo = parseDeviceInfoFromRequest(req);
      const upgraded = createSessionForUser(liveRow.id, 30, 'full', getRequestDeviceId(req), {
        deviceName: deviceInfo.deviceName,
        platform: deviceInfo.platform,
        userAgent: deviceInfo.userAgent,
        ip: deviceInfo.ip,
        city: deviceInfo.city,
      });
      const profile = getProfileById(liveRow.id);
      return res.json({
        session: upgraded,
        user: formatAuthUser(liveRow),
        profile,
        needsOnboarding: !profile,
        banned: false,
        bannedUntil: null,
        restoredNoticePending: Boolean(liveRow.restored_notice_pending),
      });
    }

    const profile = getProfileById(liveRow.id);
    if (profile) {
      serverProfilesStore.set(profile.id, profile);
    }

    return res.json({
      session: authInfo.session,
      user: formatAuthUser(liveRow),
      profile,
      needsOnboarding: !profile,
      banned: false,
      bannedUntil: null,
      restoredNoticePending: Boolean(liveRow.restored_notice_pending),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Session lookup failed' });
  }
});

// 8. Logout
app.post('/api/auth/logout', (req, res) => {
  try {
    const token = extractBearerToken(req);
    const headerSessionToken =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';

    const tokensToDelete = [token, headerSessionToken].filter(Boolean);
    for (const tok of tokensToDelete) {
      const authInfo = getUserBySessionToken(tok);
      if (authInfo?.user?.id) {
        db.prepare('UPDATE profiles SET is_online = 0, last_seen = ? WHERE id = ?').run(
          new Date().toISOString(),
          authInfo.user.id
        );
      }
      deleteSessionToken(tok);
    }
    return res.json({ success: true });
  } catch {
    return res.json({ success: true });
  }
});

// 9. Complete Onboarding (Create profile for newly signed-in user with required phone & 18+ age)
app.post('/api/auth/complete-onboarding', requireAuth, async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const targetUserId = String((req as any).authUserId || '').trim();
    if (!targetUserId) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const {
      username,
      displayName,
      country,
      bio,
      gender,
      avatarUrl,
      phoneNumber,
      countryDialCode,
      age,
      ageConfirmed,
    } = req.body || {};

    // Ensure Firebase Auth users have a synchronized SQLite user row
    if (token && !findUserById(targetUserId)) {
      const claims = await verifyFirebaseClaims(token);
      if (claims) ensureFirebaseUserRowSynced(claims);
    }

    const cleanUsername = String(username || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters.' });
    }

    const parsedAge = Number(age);
    if (!Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return res.status(400).json({ error: 'Please enter a valid age.' });
    }
    if (parsedAge < 18) {
      return res.status(400).json({ error: 'LiveConnect is only for people aged 18 and above' });
    }
    if (ageConfirmed !== true) {
      return res.status(400).json({ error: 'Please confirm that you are 18 or older.' });
    }

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const permanentPhoneBan = findPermanentBanByIdentifier({ phone: e164Phone });
    if (permanentPhoneBan) {
      return res.status(403).json({
        error: 'This phone number is associated with a permanently disabled account.',
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    const blockedInUsername = findMatchedBannedWords(cleanUsername).filter((w) => w.action === 'block');
    const blockedInDisplayName = findMatchedBannedWords(String(displayName || '')).filter((w) => w.action === 'block');
    if (blockedInUsername.length > 0 || blockedInDisplayName.length > 0) {
      return res.status(400).json({ error: 'Username or display name contains a restricted word.' });
    }

    const taken = getProfileByUsername(cleanUsername);
    if (taken && taken.id !== targetUserId) {
      return res.status(400).json({ error: `@${cleanUsername} is already taken. Please choose another.` });
    }

    const userRow = findUserById(targetUserId);
    const phoneHash = computePhoneHash(e164Phone);
    const phoneClaimKey = computePhoneClaimKey(e164Phone);
    const existingPhoneOwner = findOtherUserByPhone(phoneHash, e164Phone, targetUserId);
    if (existingPhoneOwner) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    const ipGeo = lookupIpGeo(req);

    let profile;
    try {
      profile = upsertProfile({
        id: targetUserId,
        username: cleanUsername,
        display_name: (displayName || cleanUsername).trim(),
        country: country || ipGeo?.country || 'India',
        bio: bio || 'Hey there! I am using LiveConnect.',
        gender: gender || null,
        avatar_url: avatarUrl || null,
        email: userRow?.email || null,
        phone_number: e164Phone,
        phone_hash: phoneHash,
        age: parsedAge,
        city: ipGeo?.city || null,
        region: ipGeo?.region || null,
        location_source: ipGeo?.city || ipGeo?.region ? 'ip' : null,
        use_my_location: 1,
        is_online: true,
      });
    } catch (dbErr: any) {
      if (String(dbErr?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'This phone number is already registered with another LiveConnect account.',
          code: 'PHONE_ALREADY_IN_USE',
        });
      }
      throw dbErr;
    }

    if (userRow) {
      let existingMeta: any = {};
      try { existingMeta = userRow.user_metadata ? JSON.parse(userRow.user_metadata) : {}; } catch {}
      db.prepare('UPDATE users SET user_metadata = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify({
          ...existingMeta,
          username: cleanUsername,
          display_name: profile.display_name,
          avatar_url: profile.avatar_url,
          country: profile.country,
          gender: profile.gender,
        }),
        new Date().toISOString(),
        targetUserId
      );
    }

    serverProfilesStore.set(targetUserId, profile);
    registeredUsernames.set(cleanUsername, targetUserId);

    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const candidateTok =
      (req as any).currentSessionToken ||
      headerSessTok ||
      (token && token.startsWith('lcs1.') ? token : null);
    const refreshedSessionToken = refreshSessionTokenForUserProfile(candidateTok, targetUserId, {
      createIfMissing: Boolean(!candidateTok || !candidateTok.startsWith('lcs1.')),
      deviceId: getRequestDeviceId(req),
      meta: parseDeviceInfoFromRequest(req),
    });

    return res.json({
      success: true,
      profile,
      phoneNumber: e164Phone,
      phoneHash: phoneClaimKey,
      age: parsedAge,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to save onboarding profile' });
  }
});

// 10. Update Profile
app.post('/api/auth/update-profile', requireAuth, async (req, res) => {
  try {
    const token = extractBearerToken(req);
    const targetUserId = String((req as any).authUserId || '').trim();
    if (!targetUserId) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { updates } = req.body || {};

    if (token && !findUserById(targetUserId)) {
      const claims = await verifyFirebaseClaims(token);
      if (claims) ensureFirebaseUserRowSynced(claims);
    }

    const existing = getProfileById(targetUserId);
    const nextUsername = updates?.username
      ? String(updates.username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '')
      : existing?.username || '';

    if (nextUsername && nextUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters.' });
    }

    if (nextUsername) {
      const blockedUsername = findMatchedBannedWords(nextUsername).filter((w) => w.action === 'block');
      if (blockedUsername.length > 0) {
        return res.status(400).json({ error: 'This username contains a restricted word.' });
      }
      const taken = getProfileByUsername(nextUsername);
      if (taken && taken.id !== targetUserId) {
        return res.status(400).json({ error: `@${nextUsername} is already taken.` });
      }
    }
    if (updates?.display_name) {
      const blockedDisplay = findMatchedBannedWords(String(updates.display_name)).filter((w) => w.action === 'block');
      if (blockedDisplay.length > 0) {
        return res.status(400).json({ error: 'Display name contains a restricted word.' });
      }
    }

    const profile = upsertProfile({
      id: targetUserId,
      username: nextUsername || `user_${targetUserId.slice(0, 6)}`,
      display_name: updates?.display_name ?? existing?.display_name ?? 'User',
      avatar_url: updates?.avatar_url !== undefined ? updates.avatar_url : existing?.avatar_url,
      bio: updates?.bio !== undefined ? updates.bio : existing?.bio,
      gender: updates?.gender !== undefined ? updates.gender : existing?.gender,
      country: updates?.country !== undefined ? updates.country : existing?.country,
      is_private: true,
      find_friends_enabled:
        updates?.find_friends_enabled !== undefined ? Boolean(updates.find_friends_enabled) : undefined,
      use_my_location:
        updates?.use_my_location !== undefined ? Boolean(updates.use_my_location) : undefined,
      cloudinary_public_id:
        updates?.cloudinary_public_id !== undefined
          ? updates.cloudinary_public_id
          : existing?.cloudinary_public_id,
      b2_file_id: updates?.b2_file_id !== undefined ? updates.b2_file_id : existing?.b2_file_id,
      b2_file_name: updates?.b2_file_name !== undefined ? updates.b2_file_name : existing?.b2_file_name,
    });

    serverProfilesStore.set(targetUserId, profile);

    // Server-side safety net: delete replaced/removed Cloudinary profile photo
    if (
      updates?.avatar_url !== undefined &&
      (existing?.avatar_url !== profile.avatar_url || existing?.cloudinary_public_id !== profile.cloudinary_public_id)
    ) {
      const oldAvatarMeta = extractCloudinaryPublicIdFromRow({
        media_type: 'image',
        cloudinary_public_id: existing?.cloudinary_public_id || null,
        b2_file_id: existing?.b2_file_id || null,
        content: existing?.avatar_url || '',
      });
      if (oldAvatarMeta.publicId && oldAvatarMeta.publicId !== profile.cloudinary_public_id) {
        deleteAssetFromCloudinary(oldAvatarMeta.publicId, 'image').catch(() => {});
      }
    }

    const nextLower = profile.username.toLowerCase();
    if (existing?.username && existing.username.toLowerCase() !== nextLower) {
      registeredUsernames.delete(existing.username.toLowerCase());
    }
    for (const [uname, uid] of registeredUsernames.entries()) {
      if (uid === targetUserId && uname !== nextLower) {
        registeredUsernames.delete(uname);
      }
    }
    registeredUsernames.set(nextLower, targetUserId);

    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const candidateTok =
      (req as any).currentSessionToken ||
      headerSessTok ||
      (token && token.startsWith('lcs1.') ? token : null);
    const refreshedSessionToken = refreshSessionTokenForUserProfile(candidateTok, targetUserId, {
      deviceId: getRequestDeviceId(req),
      meta: parseDeviceInfoFromRequest(req),
    });

    const fbToken = resolveEffectiveFbToken(req, targetUserId);
    if (fbToken) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `public_profiles/${targetUserId}`,
        {
          username: profile.username,
          displayName: profile.display_name,
          avatarUrl: profile.avatar_url || null,
          bio: profile.bio || null,
          gender: profile.gender || null,
          country: profile.country || null,
          ...(profile.bubble_style ? { bubbleStyle: profile.bubble_style } : {}),
        },
        {
          updateMask: ['username', 'displayName', 'avatarUrl', 'bio', 'gender', 'country', ...(profile.bubble_style ? ['bubbleStyle'] : [])],
          serverTimestampKeys: ['updatedAt'],
        }
      ).catch(() => {});
    }

    return res.json({
      success: true,
      profile,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to update profile' });
  }
});

// 10b. Self Profile Meta, Required Profile Gate & Privacy/Location Settings
app.get('/api/profile/self', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    let raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;

    if (!raw || !raw.phone_number || !raw.age || Number(raw.age) < 18) {
      const fbToken = (req as any).firebaseAuthToken as string | null;
      const fbUid = (req as any).firebaseUid as string | null;
      await hydrateFirebaseProfileFromFirestore(fbToken, userId, fbUid || userId, headerSessTok || null).catch(
        () => null
      );
      raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
    }

    const hasPhoneNumber = Boolean(raw?.phone_number && String(raw.phone_number).trim().length >= 7);
    const hasValidAge = Boolean(raw?.age !== null && raw?.age !== undefined && Number(raw.age) >= 18);
    const profileCompleted = Boolean(raw && hasPhoneNumber && hasValidAge);

    return res.json({
      profile: formatProfile(raw),
      selfMeta: {
        hasProfileRow: Boolean(raw),
        profileCompleted,
        hasPhoneNumber,
        phoneNumber: raw?.phone_number || null,
        phoneHash: raw?.phone_number ? computePhoneClaimKey(raw.phone_number) : null,
        maskedPhone: maskPhoneNumber(raw?.phone_number),
        age: raw?.age ?? null,
        isPrivate: Boolean(raw?.is_private),
        findFriendsEnabled: raw ? Boolean(raw.find_friends_enabled ?? 1) : true,
        useMyLocation: raw ? Boolean(raw.use_my_location ?? 1) : true,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load profile status' });
  }
});

app.post('/api/profile/prepare-phone', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { phoneNumber, countryDialCode } = req.body || {};

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const permanentPhoneBan = findPermanentBanByIdentifier({ phone: e164Phone });
    if (permanentPhoneBan && permanentPhoneBan.user_id !== userId) {
      return res.status(403).json({
        error: 'This phone number is associated with a permanently disabled account.',
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    const phoneHash = computePhoneHash(e164Phone);
    const existingPhoneOwner = findOtherUserByPhone(phoneHash, e164Phone, userId);
    if (existingPhoneOwner) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    return res.json({
      success: true,
      phoneNumber: e164Phone,
      phoneHash: computePhoneClaimKey(e164Phone),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to validate phone number' });
  }
});

app.post('/api/profile/complete-required', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const userRow = (req as any).authUserRow as DbUserRow | undefined;
    const {
      phoneNumber,
      countryDialCode,
      age,
      ageConfirmed,
      displayName,
      username,
      avatarUrl,
      gender,
      country,
      isPrivate,
    } = req.body || {};

    const parsedAge = Number(age);
    if (!Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return res.status(400).json({ error: 'Please enter a valid age.' });
    }
    if (parsedAge < 18) {
      return res.status(400).json({ error: 'LiveConnect is only for people aged 18 and above' });
    }
    if (ageConfirmed !== true) {
      return res.status(400).json({ error: 'Please confirm that you are 18 or older.' });
    }

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const permanentPhoneBan = findPermanentBanByIdentifier({ phone: e164Phone });
    if (permanentPhoneBan && permanentPhoneBan.user_id !== userId) {
      return res.status(403).json({
        error: 'This phone number is associated with a permanently disabled account.',
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    const phoneHash = computePhoneHash(e164Phone);
    const phoneClaimKey = computePhoneClaimKey(e164Phone);
    const existingPhoneOwner = findOtherUserByPhone(phoneHash, e164Phone, userId);
    if (existingPhoneOwner) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    const raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;
    const previousPhoneHash = raw?.phone_number ? computePhoneClaimKey(raw.phone_number) : null;
    const ipGeo = !raw?.city && !raw?.region ? lookupIpGeo(req) : null;

    const fallbackUsername =
      raw?.username ||
      (String(username || userRow?.email?.split('@')[0] || `user_${userId.slice(0, 8)}`)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '') || `user_${userId.slice(0, 6)}`);

    let safeUsername = fallbackUsername;
    if (!raw) {
      let suffix = 1;
      while (getProfileByUsername(safeUsername)) {
        safeUsername = `${fallbackUsername}_${suffix++}`;
      }
    }

    let updated;
    try {
      updated = upsertProfile({
        id: userId,
        username: safeUsername,
        display_name: (displayName ? String(displayName).trim() : null) || raw?.display_name || safeUsername,
        avatar_url: avatarUrl !== undefined ? avatarUrl : raw?.avatar_url ?? null,
        gender: gender !== undefined ? gender : raw?.gender ?? null,
        country: (country ? String(country).trim() : null) || raw?.country || ipGeo?.country || 'India',
        email: raw?.email ?? userRow?.email ?? null,
        phone_number: e164Phone,
        phone_hash: phoneHash,
        age: parsedAge,
        is_private: true,
        city: raw?.city ?? ipGeo?.city ?? null,
        region: raw?.region ?? ipGeo?.region ?? null,
        location_source: raw?.location_source ?? (ipGeo?.city || ipGeo?.region ? 'ip' : null),
        use_my_location: raw?.use_my_location ?? 1,
      });
    } catch (dbErr: any) {
      if (String(dbErr?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'This phone number is already registered with another LiveConnect account.',
          code: 'PHONE_ALREADY_IN_USE',
        });
      }
      throw dbErr;
    }

    serverProfilesStore.set(userId, updated);
    if (updated.username) registeredUsernames.set(updated.username.toLowerCase(), userId);

    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const refreshedSessionToken = refreshSessionTokenForUserProfile(
      (req as any).currentSessionToken || headerSessTok || null,
      userId
    );

    return res.json({
      success: true,
      profile: updated,
      phoneNumber: e164Phone,
      phoneHash: phoneClaimKey,
      previousPhoneHash,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
      selfMeta: {
        hasProfileRow: true,
        profileCompleted: true,
        hasPhoneNumber: true,
        phoneNumber: e164Phone,
        phoneHash: phoneClaimKey,
        maskedPhone: maskPhoneNumber(e164Phone),
        age: parsedAge,
        isPrivate: Boolean(updated.is_private),
        findFriendsEnabled: raw ? Boolean(raw.find_friends_enabled ?? 1) : true,
        useMyLocation: raw ? Boolean(raw.use_my_location ?? 1) : true,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to complete profile' });
  }
});

app.post('/api/profile/update-private', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const userRow = (req as any).authUserRow as DbUserRow | undefined;
    const { phoneNumber, countryDialCode, age } = req.body || {};

    const parsedAge = Number(age);
    if (!Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return res.status(400).json({ error: 'Please enter a valid age.' });
    }
    if (parsedAge < 18) {
      return res.status(400).json({ error: 'LiveConnect is only for people aged 18 and above' });
    }

    const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
    if (!e164Phone) {
      return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
    }

    const permanentPhoneBan = findPermanentBanByIdentifier({ phone: e164Phone });
    if (permanentPhoneBan && permanentPhoneBan.user_id !== userId) {
      return res.status(403).json({
        error: 'This phone number is associated with a permanently disabled account.',
        code: 'PERMANENT_BAN_BLOCK',
      });
    }

    const phoneHash = computePhoneHash(e164Phone);
    const phoneClaimKey = computePhoneClaimKey(e164Phone);
    const existingPhoneOwner = findOtherUserByPhone(phoneHash, e164Phone, userId);
    if (existingPhoneOwner) {
      return res.status(409).json({
        error: 'This phone number is already registered with another LiveConnect account.',
        code: 'PHONE_ALREADY_IN_USE',
      });
    }

    const raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;
    const previousPhoneHash = raw?.phone_number ? computePhoneClaimKey(raw.phone_number) : null;

    const fallbackUsername =
      raw?.username ||
      (String(userRow?.email?.split('@')[0] || `user_${userId.slice(0, 8)}`)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '') || `user_${userId.slice(0, 6)}`);

    let safeUsername = fallbackUsername;
    if (!raw) {
      let suffix = 1;
      while (getProfileByUsername(safeUsername)) {
        safeUsername = `${fallbackUsername}_${suffix++}`;
      }
    }

    let updated;
    try {
      updated = upsertProfile({
        id: userId,
        username: safeUsername,
        display_name: raw?.display_name || safeUsername,
        email: raw?.email ?? userRow?.email ?? null,
        phone_number: e164Phone,
        phone_hash: phoneHash,
        age: parsedAge,
      });
    } catch (dbErr: any) {
      if (String(dbErr?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'This phone number is already registered with another LiveConnect account.',
          code: 'PHONE_ALREADY_IN_USE',
        });
      }
      throw dbErr;
    }

    serverProfilesStore.set(userId, updated);

    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    const refreshedSessionToken = refreshSessionTokenForUserProfile(
      (req as any).currentSessionToken || headerSessTok || null,
      userId
    );

    return res.json({
      success: true,
      profile: updated,
      phoneNumber: e164Phone,
      phoneHash: phoneClaimKey,
      previousPhoneHash,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
      selfMeta: {
        hasProfileRow: true,
        profileCompleted: true,
        hasPhoneNumber: true,
        phoneNumber: e164Phone,
        phoneHash: phoneClaimKey,
        maskedPhone: maskPhoneNumber(e164Phone),
        age: parsedAge,
        isPrivate: Boolean(updated.is_private),
        findFriendsEnabled: raw ? Boolean(raw.find_friends_enabled ?? 1) : true,
        useMyLocation: raw ? Boolean(raw.use_my_location ?? 1) : true,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update phone and age details' });
  }
});

app.post('/api/profile/settings', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const headerSessTok =
      typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
    let raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;

    if (!raw) {
      const fbToken = (req as any).firebaseAuthToken as string | null;
      const fbUid = (req as any).firebaseUid as string | null;
      await hydrateFirebaseProfileFromFirestore(fbToken, userId, fbUid || userId, headerSessTok || null).catch(
        () => null
      );
      raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
    }

    if (!raw) {
      const authRow = (req as any).authUserRow;
      let parsedMeta: any = {};
      try {
        if (authRow?.raw_user_meta_data) parsedMeta = JSON.parse(authRow.raw_user_meta_data);
      } catch {}
      ensureProfileRecord(userId, {
        username: parsedMeta?.username || `user_${userId.slice(0, 8)}`,
        display_name: parsedMeta?.display_name || parsedMeta?.full_name || authRow?.email?.split('@')[0] || 'User',
        email: authRow?.email || null,
        avatar_url: parsedMeta?.avatar_url || null,
        is_private: true,
      });
      raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
    }

    if (!raw) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    const { findFriendsEnabled, useMyLocation } = req.body || {};
    const nextPrivate = true;
    const nextFindFriends =
      findFriendsEnabled !== undefined ? Boolean(findFriendsEnabled) : Boolean(raw.find_friends_enabled ?? 1);
    const nextUseLocation =
      useMyLocation !== undefined ? Boolean(useMyLocation) : Boolean(raw.use_my_location ?? 1);

    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE profiles SET
         is_private = ?,
         find_friends_enabled = ?,
         use_my_location = ?,
         city = CASE WHEN ? = 0 THEN NULL ELSE city END,
         region = CASE WHEN ? = 0 THEN NULL ELSE region END,
         location_source = CASE WHEN ? = 0 THEN NULL ELSE location_source END,
         updated_at = ?
       WHERE id = ?`
    ).run(
      nextPrivate ? 1 : 0,
      nextFindFriends ? 1 : 0,
      nextUseLocation ? 1 : 0,
      nextUseLocation ? 1 : 0,
      nextUseLocation ? 1 : 0,
      nextUseLocation ? 1 : 0,
      nowIso,
      userId
    );

    const updatedProfile = getProfileById(userId);
    if (updatedProfile) serverProfilesStore.set(userId, updatedProfile);

    const refreshedSessionToken = refreshSessionTokenForUserProfile(
      (req as any).currentSessionToken || headerSessTok || null,
      userId
    );

    return res.json({
      success: true,
      profile: updatedProfile,
      isPrivate: nextPrivate,
      findFriendsEnabled: nextFindFriends,
      useMyLocation: nextUseLocation,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update profile settings' });
  }
});

app.post('/api/location/ip-sync', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;
    if (!raw || Number(raw.use_my_location ?? 1) === 0) {
      return res.json({ success: true, skipped: true });
    }
    if (raw.location_source === 'gps' && raw.city) {
      return res.json({ success: true, skipped: true });
    }

    const ipGeo = lookupIpGeo(req);
    if (!ipGeo) {
      return res.json({ success: true, matched: false });
    }

    db.prepare(
      `UPDATE profiles SET
         city = COALESCE(?, city),
         region = COALESCE(?, region),
         country = COALESCE(NULLIF(country, ''), ?),
         location_source = CASE WHEN location_source = 'gps' THEN 'gps' ELSE 'ip' END,
         updated_at = ?
       WHERE id = ?`
    ).run(ipGeo.city, ipGeo.region, ipGeo.country, new Date().toISOString(), userId);

    const updatedIpProf = getProfileById(userId);
    if (updatedIpProf) {
      serverProfilesStore.set(userId, updatedIpProf);
      const fbToken = resolveEffectiveFbToken(req, userId);
      if (fbToken && updatedIpProf.country) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `public_profiles/${userId}`,
          { country: updatedIpProf.country },
          { updateMask: ['country'], serverTimestampKeys: ['updatedAt'] }
        ).catch(() => {});
      }
    }

    return res.json({ success: true, matched: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to sync approximate location' });
  }
});

app.post('/api/location/gps', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { lat, lng } = req.body || {};
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      return res.status(400).json({ error: 'Valid coordinates are required' });
    }

    const raw = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
      | DbProfileRow
      | undefined;
    if (!raw) return res.status(404).json({ error: 'Profile not found' });
    if (Number(raw.use_my_location ?? 1) === 0) {
      return res.json({ success: true, skipped: true });
    }

    // Resolve nearest city strictly offline and immediately discard raw lat/lng
    const nearest = lookupNearestCityOffline(parsedLat, parsedLng);
    if (!nearest) {
      return res.json({ success: true, matched: false });
    }

    db.prepare(
      `UPDATE profiles SET
         city = ?,
         region = COALESCE(?, region),
         country = COALESCE(NULLIF(country, ''), ?),
         location_source = 'gps',
         updated_at = ?
       WHERE id = ?`
    ).run(nearest.city, nearest.region, nearest.country, new Date().toISOString(), userId);

    const updatedGpsProf = getProfileById(userId);
    if (updatedGpsProf) {
      serverProfilesStore.set(userId, updatedGpsProf);
      const fbToken = resolveEffectiveFbToken(req, userId);
      if (fbToken && updatedGpsProf.country) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `public_profiles/${userId}`,
          { country: updatedGpsProf.country },
          { updateMask: ['country'], serverTimestampKeys: ['updatedAt'] }
        ).catch(() => {});
      }
    }

    return res.json({ success: true, matched: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update city location' });
  }
});

// 11. Reset Password (Request OTP + Verify Reset)
const resetPasswordRateBuckets = new Map<string, number[]>();
const RESET_PASSWORD_RATE_MAX = 5;
const RESET_PASSWORD_RATE_WINDOW_MS = 15 * 60_000;
const GENERIC_RESET_RESPONSE_MSG =
  'If an account exists with this email, a reset code has been sent.';

function checkResetPasswordRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RESET_PASSWORD_RATE_WINDOW_MS;
  const recent = (resetPasswordRateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RESET_PASSWORD_RATE_MAX) {
    const oldest = recent[0] || now;
    resetPasswordRateBuckets.set(key, recent);
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((oldest + RESET_PASSWORD_RATE_WINDOW_MS - now) / 1000)),
    };
  }
  recent.push(now);
  resetPasswordRateBuckets.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const cleanEmail = String(email).trim().toLowerCase();

    const clientIp = getClientIp(req) || 'anonymous';
    const ipLimit = checkResetPasswordRateLimit(`ip:${clientIp}`);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      return res.status(429).json({
        error: 'Too many password reset requests. Please try again later.',
        retryAfterSeconds: ipLimit.retryAfterSec,
      });
    }
    const emailLimit = checkResetPasswordRateLimit(`email:${cleanEmail}`);
    if (!emailLimit.allowed) {
      res.setHeader('Retry-After', String(emailLimit.retryAfterSec));
      return res.status(429).json({
        error: 'Too many password reset requests. Please try again later.',
        retryAfterSeconds: emailLimit.retryAfterSec,
      });
    }

    const userRow = findUserByEmail(cleanEmail);
    if (!userRow) {
      return res.json({ success: true, message: GENERIC_RESET_RESPONSE_MSG });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashOtpCode(cleanEmail, code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const nowIso = new Date().toISOString();

    db.prepare('DELETE FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ?').run(cleanEmail, 'reset');
    db.prepare(
      'INSERT INTO user_otps (id, email, otp_code, type, verified, attempts, expires_at, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)'
    ).run(generateUUID(), cleanEmail, codeHash, 'reset', expiresAt, nowIso);

    await sendOtpEmail(cleanEmail, code).catch(() => false);
    return res.json({ success: true, message: GENERIC_RESET_RESPONSE_MSG });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to send reset code' });
  }
});

app.post('/api/auth/verify-reset-password', (req, res) => {
  try {
    const { email, otpCode, newPassword } = req.body || {};
    if (!email || !otpCode || !newPassword) {
      return res.status(400).json({ error: 'Email, verification code, and new password are required.' });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanCode = String(otpCode).trim();
    const otpRow = db
      .prepare(
        'SELECT * FROM user_otps WHERE LOWER(email) = LOWER(?) AND type = ? ORDER BY created_at DESC LIMIT 1'
      )
      .get(cleanEmail, 'reset') as any;

    if (!otpRow) {
      return res.status(400).json({ error: 'No reset code found. Please request a new one.' });
    }
    if (otpRow.verified) {
      return res.status(400).json({ error: 'This code was already used.' });
    }
    if (new Date(otpRow.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'This code has expired. Please request a new one.' });
    }
    if (Number(otpRow.attempts || 0) >= 5) {
      return res.status(429).json({ error: 'Too many incorrect attempts. Please request a new code.' });
    }
    if (!timingSafeEqualStr(String(otpRow.otp_code).trim(), hashOtpCode(cleanEmail, cleanCode))) {
      db.prepare('UPDATE user_otps SET attempts = attempts + 1 WHERE id = ?').run(otpRow.id);
      return res.status(400).json({ error: 'Incorrect verification code.' });
    }

    const targetUser = findUserByEmail(cleanEmail);
    db.prepare('UPDATE user_otps SET verified = 1 WHERE id = ?').run(otpRow.id);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE LOWER(email) = LOWER(?)').run(
      hashPassword(String(newPassword)),
      new Date().toISOString(),
      cleanEmail
    );
    if (targetUser?.id) {
      revokeAllSessionsForUser(targetUser.id);
    }

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to reset password' });
  }
});

// 12. Update Password (authenticated)
app.post('/api/auth/update-password', requireAuth, (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    if (!authUserId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(String(newPassword)),
      new Date().toISOString(),
      authUserId
    );
    revokeAllSessionsForUser(authUserId);

    return res.json({ success: true, sessionsRevoked: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to update password' });
  }
});

// 14. Send OTP & Verify OTP (Hardened — no OTP returned in JSON)
app.post('/api/auth/send-otp', async (req, res) => {
  try {
    const { email, type = 'signup' } = req.body || {};
    if (!email) return res.status(400).json({ error: 'email is required' });

    const cleanEmail = String(email).trim().toLowerCase();
    if (!isSmtpConfigured()) {
      return res.status(503).json({
        error: 'Email OTP delivery is not configured on the server.',
        code: 'SMTP_NOT_CONFIGURED',
      });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashOtpCode(cleanEmail, code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare('DELETE FROM user_otps WHERE LOWER(email) = LOWER(?)').run(cleanEmail);
    db.prepare(
      'INSERT INTO user_otps (id, email, otp_code, type, verified, attempts, expires_at, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)'
    ).run(generateUUID(), cleanEmail, codeHash, type, expiresAt, new Date().toISOString());

    const emailSent = await sendOtpEmail(cleanEmail, code).catch(() => false);
    if (!emailSent) {
      return res.status(502).json({ error: 'Failed to send verification email.' });
    }
    return res.json({ success: true, emailSent: true, dbSaved: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to send OTP email' });
  }
});

app.post('/api/auth/verify-otp', async (req, res) => {
  try {
    const { email, otpCode } = req.body || {};
    if (!email || !otpCode) {
      return res.status(400).json({ error: 'email and otpCode are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanCode = String(otpCode).trim();
    const deviceId = getRequestDeviceId(req);

    const row = db
      .prepare('SELECT * FROM user_otps WHERE LOWER(email) = LOWER(?) ORDER BY created_at DESC LIMIT 1')
      .get(cleanEmail) as any;

    if (!row) {
      return res.status(400).json({ error: 'Verification code not found. Please request a new code.' });
    }
    if (row.verified) {
      return res.status(400).json({ error: 'This code was already used. Please request a new code.' });
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'This code has expired. Please request a new code.' });
    }
    if (Number(row.attempts || 0) >= 5) {
      return res.status(429).json({ error: 'Too many incorrect attempts. Please request a new code.' });
    }
    if (!timingSafeEqualStr(String(row.otp_code).trim(), hashOtpCode(cleanEmail, cleanCode))) {
      db.prepare('UPDATE user_otps SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      return res.status(400).json({ error: 'Incorrect code. Please check and try again.' });
    }

    db.prepare('UPDATE user_otps SET verified = 1 WHERE id = ?').run(row.id);

    let userRow = findUserByEmail(cleanEmail);
    let session = null;
    let user = null;
    let profile = null;
    if (userRow) {
      userRow = (await resolveLiveUserRow(userRow.id, syncProfileCacheAfterModeration)) || userRow;
      if (userRow.status === 'suspended' || userRow.status === 'disabled') {
        revokeAllSessionsForUser(userRow.id);
        const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deviceId);
        return res.status(403).json({
          error:
            userRow.status === 'disabled'
              ? 'Your account has been permanently disabled.'
              : 'Your account has been suspended.',
          banned: true,
          accountStatus: userRow.status,
          banReason: userRow.ban_reason || 'Community Guidelines violation',
          ruleBroken: userRow.rule_broken || 'community_guidelines',
          ruleLabel: formatRuleLabel(userRow.rule_broken),
          banUntil: userRow.ban_until || userRow.banned_until || null,
          bannedUntil: userRow.ban_until || userRow.banned_until || null,
          scheduledDeletionAt: userRow.scheduled_deletion_at || null,
          strikeCount: Number(userRow.strike_count || 0),
          appealSession,
          user: formatAuthUser(userRow),
        });
      }
      db.prepare(
        "UPDATE users SET email_confirmed = 1, status = CASE WHEN status = 'deactivated' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), userRow.id);
      userRow = findUserById(userRow.id)!;
      session = createSessionForUser(userRow.id, 30, 'full', deviceId);
      user = formatAuthUser(userRow);
      profile = getProfileById(userRow.id);
    }

    return res.json({ success: true, verified: true, session, user, profile });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to verify OTP' });
  }
});

// Check Ban Status Endpoint (checks live status from SQLite, not only token)
app.get('/api/auth/check-ban-status', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Not authenticated' });

    const uid = (req as any).authUserId || (await verifyAuthToken(token));
    if (!uid) return res.status(401).json({ error: 'Not authenticated' });

    const fbToken = (req as any).firebaseAuthToken as string | null;
    if (isAccountDeleted(uid)) {
      return res.status(403).json({
        error: 'This account has been permanently deleted.',
        code: 'ACCOUNT_DELETED',
      });
    }
    if (fbToken) {
      const fsUid = (req as any).firebaseUid || uid;
      const deletedDoc = await fsRestGetDoc(fbToken, `deleted_accounts/${fsUid}`).catch(() => null);
      if (deletedDoc) {
        recordDeletedAccountTombstone({
          userId: uid,
          deletedBy: String((deletedDoc as any).deletedBy || uid),
          reason: (deletedDoc as any).reason || 'Account permanently deleted',
          deletedAt: (deletedDoc as any).deletedAt || new Date().toISOString(),
        });
        try {
          deleteAccountCompletely(uid, false);
        } catch {}
        return res.status(403).json({
          error: 'This account has been permanently deleted.',
          code: 'ACCOUNT_DELETED',
        });
      }
      const headerSessTok =
        typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
      await hydrateFirebaseProfileFromFirestore(
        fbToken,
        uid,
        fsUid,
        headerSessTok || null
      ).catch(() => null);
    }

    const liveRow = await resolveLiveUserRow(uid, syncProfileCacheAfterModeration);
    if (!liveRow) return res.status(401).json({ error: 'Not authenticated' });

    const isBanned = liveRow.status === 'suspended' || liveRow.status === 'disabled';
    const maintenanceMode = getAppSetting('maintenance_mode', 'false') === 'true';
    const maintenanceMessage = getAppSetting(
      'maintenance_message',
      'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
    );
    const adminRole = resolveEffectiveAdminRole(liveRow);
    const unreadWarnings = db
      .prepare('SELECT id, reason, rule_broken, created_at FROM user_warnings WHERE user_id = ? AND acknowledged = 0 ORDER BY created_at DESC LIMIT 20')
      .all(uid);

    let isGoogleAuthToken = false;
    if (fbToken) {
      const fbClaims = await verifyFirebaseClaims(fbToken).catch(() => null);
      isGoogleAuthToken = fbClaims?.signInProvider === 'google.com';
    }
    if (isGoogleAuthToken && !liveRow.email_confirmed) {
      try {
        db.prepare('UPDATE users SET email_confirmed = 1 WHERE id = ?').run(liveRow.id);
        liveRow.email_confirmed = 1;
      } catch {}
    }

    const requiresEmailVerification = Boolean(
      !isGoogleAuthToken && !liveRow.email_confirmed && getUserVerificationMethod(liveRow) === 'email_link'
    );

    return res.json({
      banned: isBanned,
      accountStatus: liveRow.status,
      banReason: liveRow.ban_reason || null,
      ruleBroken: liveRow.rule_broken || null,
      ruleLabel: formatRuleLabel(liveRow.rule_broken),
      bannedUntil: liveRow.ban_until || liveRow.banned_until || null,
      banUntil: liveRow.ban_until || liveRow.banned_until || null,
      restrictedUntil: liveRow.restricted_until || null,
      scheduledDeletionAt: liveRow.scheduled_deletion_at || null,
      strikeCount: Number(liveRow.strike_count || 0),
      restoredNoticePending: Boolean(liveRow.restored_notice_pending),
      forceLoggedOut: Boolean((req as any).forceLoggedOut),
      maintenanceMode,
      maintenanceMessage,
      isAdminStaff: adminRole !== 'none',
      isVerified: Boolean(liveRow.is_verified),
      requiresEmailVerification,
      pendingVerificationEmail: requiresEmailVerification ? liveRow.email : null,
      unreadWarnings,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to check ban status' });
  }
});

// ====================================================================
// ACCOUNT STATUS, EXPORT, DEACTIVATION, TEMPLATES & APPEAL ENDPOINTS
// ====================================================================

// Get current user's full Account Status, strike ladder, history & permissions
app.get('/api/account/status', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const liveRow = await resolveLiveUserRow(userId, syncProfileCacheAfterModeration);
    if (!liveRow) return res.status(404).json({ error: 'Account not found' });

    const profile = getProfileById(userId);
    let historyRows = db
      .prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(userId) as any[];
    let appealRows = db
      .prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 10')
      .all(userId) as any[];

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && (historyRows.length === 0 || appealRows.length === 0)) {
      const [fsBans, fsAppeals, fsWarnings] = await Promise.all([
        historyRows.length === 0 ? fsRestRunStructuredQuery(fbToken, 'bans', 'userId', userId, 30).catch(() => []) : Promise.resolve([]),
        appealRows.length === 0 ? fsRestRunStructuredQuery(fbToken, 'appeals', 'userId', userId, 10).catch(() => []) : Promise.resolve([]),
        fsRestRunStructuredQuery(fbToken, 'user_warnings', 'userId', userId, 30).catch(() => []),
      ]);
      for (const b of fsBans) {
        const d = b.data || {};
        db.prepare(`
          INSERT OR IGNORE INTO bans (
            id, user_id, admin_id, action_type, status_applied, reason, rule_broken,
            severity, strike_number, duration_days, ban_until, scheduled_deletion_at, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
        `).run(
          b.id,
          userId,
          String(d.adminId || 'system'),
          String(d.actionType || 'warn'),
          String(d.statusApplied || 'active'),
          String(d.reason || 'Policy notice'),
          String(d.ruleBroken || 'community_guidelines'),
          String(d.statusApplied === 'disabled' ? 'permanent' : d.statusApplied === 'suspended' ? 'suspension' : 'warning'),
          Number(d.strikeNumber || 0),
          d.banUntil || null,
          d.isActive ? 1 : 0,
          String(d.createdAt || new Date().toISOString())
        );
      }
      for (const a of fsAppeals) {
        const d = a.data || {};
        const nowStr = new Date().toISOString();
        db.prepare(`
          INSERT OR IGNORE INTO appeals (
            id, user_id, ban_id, reason, verification_doc_url, verification_doc_name,
            status, admin_note, decision_due_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
        `).run(
          a.id,
          userId,
          d.banId || null,
          String(d.reason || ''),
          d.verificationDocUrl || null,
          String(d.status || 'pending'),
          d.adminNote || null,
          d.decisionDueAt || null,
          String(d.createdAt || nowStr),
          String(d.updatedAt || d.createdAt || nowStr)
        );
      }
      for (const w of fsWarnings) {
        const d = w.data || {};
        db.prepare(
          'INSERT OR IGNORE INTO user_warnings (id, user_id, admin_id, reason, rule_broken, acknowledged, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(
          w.id,
          userId,
          String(d.adminId || 'system'),
          String(d.reason || ''),
          d.ruleBroken || null,
          d.acknowledged ? 1 : 0,
          String(d.createdAt || new Date().toISOString())
        );
      }
      if (fsBans.length > 0) {
        historyRows = db.prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(userId) as any[];
      }
      if (fsAppeals.length > 0) {
        appealRows = db.prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 10').all(userId) as any[];
      }
    }

    const status = (liveRow.status || 'active') as AccountStatus;
    const permissions = {
      canLogin: status === 'active' || status === 'restricted',
      canSendMessages: status === 'active',
      canStartCalls: status === 'active',
      canFollowUsers: status === 'active',
      profileVisibleToOthers: status === 'active' || status === 'restricted',
      appearsInSearch: status === 'active' || status === 'restricted',
      canSubmitAppeal: status === 'suspended' || status === 'disabled' || status === 'restricted',
      canDownloadData: true,
    };

    return res.json({
      account: {
        id: liveRow.id,
        email: liveRow.email,
        status,
        strike_count: Number(liveRow.strike_count || 0),
        ban_reason: liveRow.ban_reason || null,
        rule_broken: liveRow.rule_broken || null,
        rule_label: formatRuleLabel(liveRow.rule_broken),
        ban_until: liveRow.ban_until || liveRow.banned_until || null,
        restricted_until: liveRow.restricted_until || null,
        scheduled_deletion_at: liveRow.scheduled_deletion_at || null,
        restored_at: liveRow.restored_at || null,
        restored_notice_pending: Boolean(liveRow.restored_notice_pending),
        role: liveRow.role || 'user',
      },
      profile,
      history: historyRows.map((r) => ({ ...r, action: r.action_type || r.action, is_active: Boolean(r.is_active) })),
      appeals: appealRows,
      permissions,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to fetch account status' });
  }
});

// Clear restored celebration banner after user clicks "Continue"
app.post('/api/account/acknowledge-restored', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    db.prepare('UPDATE users SET restored_notice_pending = 0, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      userId
    );
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to acknowledge restore notice' });
  }
});

// Self-deactivation (user chooses to deactivate account temporarily)
app.post('/api/account/deactivate', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const fbClaims = (req as any).fbClaims as FirebaseJwtClaims | null;
    if (!findUserById(userId) && fbClaims) {
      ensureFirebaseUserRowSynced(fbClaims);
    }
    const nowIso = new Date().toISOString();
    const result = db
      .prepare("UPDATE users SET status = 'deactivated', force_logout_after = ?, updated_at = ? WHERE id = ?")
      .run(nowIso, nowIso, userId);

    if (!result.changes) {
      return res.status(404).json({ error: 'Account record not found for deactivation.' });
    }

    db.prepare('UPDATE profiles SET is_online = 0, last_seen = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      userId
    );
    revokeAllSessionsForUser(userId);
    try {
      writeAuditLog({
        adminId: userId,
        targetUserId: userId,
        action: 'deactivate',
        reason: String(req.body?.reason || 'User voluntarily deactivated their account.'),
      });
    } catch (auditErr) {
      console.warn('[Deactivate Audit Log Warning]:', auditErr);
    }
    syncProfileCacheAfterModeration(userId, 'deactivated');
    return res.json({ success: true, status: 'deactivated' });
  } catch (err: any) {
    console.error('[Account Deactivation Error]:', err);
    return res.status(500).json({ error: err?.message || 'Failed to deactivate account' });
  }
});

// Download-your-data JSON export (explicitly permitted even when suspended or disabled)
app.get('/api/account/export-data', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const userRow = findUserById(userId);
    if (!userRow) return res.status(404).json({ error: 'User not found' });

    const profile = getProfileById(userId);
    const messages = db
      .prepare('SELECT id, conversation_id, sender_id, content, created_at FROM messages WHERE sender_id = ? ORDER BY created_at DESC LIMIT 500')
      .all(userId);
    const calls = db
      .prepare('SELECT id, caller_id, callee_id, call_type, status, started_at, ended_at FROM calls WHERE caller_id = ? OR callee_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(userId, userId);
    const bans = db.prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC').all(userId);
    const appeals = db.prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC').all(userId);

    const exportPayload = {
      exportedAt: new Date().toISOString(),
      account: formatAuthUser(userRow),
      profile,
      messagesSentCount: messages.length,
      messages,
      calls,
      moderationHistory: bans,
      appeals,
    };

    const safeUsername = profile?.username || 'user';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="liveconnect-export-${safeUsername}.json"`);
    return res.send(JSON.stringify(exportPayload, null, 2));
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to export user data' });
  }
});

// Notification & Email Template preview endpoint (for Screen 5 template inspection & testing)
app.get('/api/account/templates', requireAuth, (req, res) => {
  const userId = (req as any).authUserId as string;
  const userRow = findUserById(userId);
  const profile = getProfileById(userId);
  const displayName = profile?.display_name || userRow?.email?.split('@')[0] || 'Alex Morgan';
  const username = profile?.username || 'alex_morgan';
  const email = userRow?.email || 'user@example.com';

  const templates = {
    warning: buildModerationTemplate({
      kind: 'warning',
      displayName,
      username,
      email,
      reason: 'Repeated unsolicited messages flagged by safety filters.',
      ruleBroken: 'spam',
      strikeCount: 1,
    }),
    restricted: buildModerationTemplate({
      kind: 'restricted',
      displayName,
      username,
      email,
      reason: 'Abusive language in direct messages (2nd strike).',
      ruleBroken: 'harassment',
      strikeCount: 2,
      banUntil: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString(),
    }),
    suspend: buildModerationTemplate({
      kind: 'suspend',
      displayName,
      username,
      email,
      reason: userRow?.ban_reason || 'Continued violations after prior warnings (3rd strike).',
      ruleBroken: userRow?.rule_broken || 'harassment',
      strikeCount: Math.max(3, Number(userRow?.strike_count || 3)),
      banUntil: userRow?.ban_until || new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    }),
    permanent_ban: buildModerationTemplate({
      kind: 'permanent_ban',
      displayName,
      username,
      email,
      reason: userRow?.ban_reason || 'Severe safety policy violation.',
      ruleBroken: userRow?.rule_broken || 'scam',
      strikeCount: Math.max(4, Number(userRow?.strike_count || 4)),
      scheduledDeletionAt: userRow?.scheduled_deletion_at || new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    }),
    restore: buildModerationTemplate({
      kind: 'restore',
      displayName,
      username,
      email,
      reason: 'Your appeal was approved and your account access has been restored.',
      ruleBroken: 'account_restored',
      strikeCount: Math.max(0, Number(userRow?.strike_count || 0)),
    }),
  };

  return res.json({ templates });
});

// Appeal Verification Document Upload (ID / Selfie upload -> Cloudinary primary -> Backblaze B2 fallback)
app.post('/api/appeals/upload', requireAuth, appealRateLimiter, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { base64Data, mimeType, fileName } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      return res.status(400).json({ error: 'Verification image data is required' });
    }
    const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const buf = Buffer.from(cleanBase64, 'base64');
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: 'Verification document must be between 1 byte and 5 MB' });
    }

    const cleanMime = String(mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase();
    const ext = cleanMime.includes('png') ? 'png' : cleanMime.includes('webp') ? 'webp' : cleanMime.includes('pdf') ? 'pdf' : 'jpg';
    const fileId = `appeal_${userId.slice(0, 8)}_${Date.now()}.${ext}`;

    const cloudRes = await uploadBufferToCloudinary({
      buffer: buf,
      category: 'appeal-doc',
      userId,
      mimeType: cleanMime,
      fileName: fileName || fileId,
    });

    if (cloudRes.provider === 'local' || cloudRes.url.startsWith('/api/media/file/')) {
      const localName = cloudRes.url.split('/').pop() || fileId;
      mediaFilesStore.set(localName, {
        id: localName,
        buffer: buf,
        mimeType: cleanMime,
        fileName: fileName || localName,
        size: buf.length,
        createdAt: new Date().toISOString(),
      });
    }
    recordMediaAssetOwner({
      keys: [
        cloudRes.cloudinary_public_id,
        cloudRes.b2_file_id,
        cloudRes.url.startsWith('/api/media/file/') ? cloudRes.url.split('/').pop() : null,
      ],
      ownerUserId: userId,
      provider: cloudRes.provider || 'cloudinary',
      category: 'appeal-doc',
      resourceType: cloudRes.resource_type || 'image',
      url: cloudRes.url || null,
    });

    return res.json({
      success: true,
      url: cloudRes.url,
      provider: cloudRes.provider || 'cloudinary',
      cloudinaryPublicId: cloudRes.cloudinary_public_id,
      b2FileId: cloudRes.b2_file_id || null,
      fileName: fileName || fileId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to upload verification document' });
  }
});

// Submit Appeal (Rate-limited, creates Pending appeal with 48h SLA)
app.post('/api/appeals', requireAuth, appealRateLimiter, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { reason, verificationDocUrl, verificationDocName } = req.body || {};

    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 10) {
      return res.status(400).json({ error: 'Please explain your appeal in at least 10 characters.' });
    }

    const existingPending = db
      .prepare("SELECT id FROM appeals WHERE user_id = ? AND status = 'pending' LIMIT 1")
      .get(userId);
    if (existingPending) {
      return res.status(409).json({
        error: 'You already have a pending appeal under review. Please wait for a decision.',
      });
    }

    const activeBan = db
      .prepare('SELECT id FROM bans WHERE user_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1')
      .get(userId) as { id?: string } | undefined;

    const nowIso = new Date().toISOString();
    const decisionDueAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
    const appealId = generateId();

    db.prepare(`
      INSERT INTO appeals (
        id, user_id, ban_id, reason, verification_doc_url, verification_doc_name,
        status, decision_due_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(
      appealId,
      userId,
      activeBan?.id || null,
      cleanReason.slice(0, 2000),
      verificationDocUrl || null,
      verificationDocName || null,
      decisionDueAt,
      nowIso,
      nowIso
    );

    writeAuditLog({
      adminId: userId,
      targetUserId: userId,
      action: 'appeal_submitted',
      reason: cleanReason.slice(0, 300),
      details: { appealId, hasDoc: Boolean(verificationDocUrl) },
    });

    const userRow = findUserById(userId);
    const prof = getProfileById(userId);
    if (userRow?.email) {
      const tpl = buildModerationTemplate({
        kind: 'appeal_update',
        displayName: prof?.display_name || userRow.email.split('@')[0],
        username: prof?.username || 'user',
        email: userRow.email,
        reason: 'We received your review request. Our Trust & Safety team will review it within 48 hours.',
        ruleBroken: userRow.rule_broken || 'community_guidelines',
        strikeCount: Number(userRow.strike_count || 0),
      });
      void sendModerationEmail(userRow.email, tpl);
    }

    const appeal = db.prepare('SELECT * FROM appeals WHERE id = ?').get(appealId);

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      await fsRestSetOrPatchDoc(
        fbToken,
        `appeals/${appealId}`,
        {
          id: appealId,
          userId,
          ...(activeBan?.id ? { banId: activeBan.id } : {}),
          reason: cleanReason.slice(0, 2000),
          ...(verificationDocUrl ? { verificationDocUrl: String(verificationDocUrl).slice(0, 1024) } : {}),
          status: 'pending',
          decisionDueAt,
        },
        { timestampKeys: ['decisionDueAt'], serverTimestampKeys: ['createdAt', 'updatedAt'] }
      ).catch(() => false);
    }

    return res.status(201).json({ success: true, appeal });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to submit appeal' });
  }
});

// Per-boot hydration guards so each user/conversation pulls from Firestore once per deploy/restart
// even if SQLite already received 1+ new rows before older records were loaded.
const bootHydratedAppeals = new Set<string>();
const bootHydratedOfficialChat = new Set<string>();
const bootHydratedOfficialMessages = { done: false };
const bootHydratedSupportTickets = new Set<string>();
const bootHydratedNotifications = new Set<string>();
const bootHydratedCalls = new Set<string>();
const bootHydratedConvMessages = new Set<string>();

// Get Current User's Appeals
app.get('/api/appeals/me', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    let rows = db
      .prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(userId) as any[];

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && (rows.length === 0 || !bootHydratedAppeals.has(userId))) {
      bootHydratedAppeals.add(userId);
      const fsAppeals = await fsRestRunStructuredQuery(fbToken, 'appeals', 'userId', userId, 20).catch(() => []);
      for (const a of fsAppeals) {
        const d = a.data || {};
        const nowStr = new Date().toISOString();
        db.prepare(`
          INSERT OR IGNORE INTO appeals (
            id, user_id, ban_id, reason, verification_doc_url, verification_doc_name,
            status, admin_note, decision_due_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
        `).run(
          a.id,
          userId,
          d.banId || null,
          String(d.reason || ''),
          d.verificationDocUrl || null,
          String(d.status || 'pending'),
          d.adminNote || null,
          d.decisionDueAt || null,
          String(d.createdAt || nowStr),
          String(d.updatedAt || d.createdAt || nowStr)
        );
      }
      if (fsAppeals.length > 0) {
        rows = db.prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').all(userId) as any[];
      }
    }

    return res.json({ appeals: rows });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to fetch appeals' });
  }
});

// ====================================================================
// DEDICATED ADMIN PANEL ROUTER (/api/admin/*) & APP SAFETY ENDPOINTS
// ====================================================================
app.use(
  '/api/admin',
  createAdminRouter({
    extractBearerToken,
    verifyAuthToken,
    verifyFirebaseClaims,
    onStatusUpdated: syncProfileCacheAfterModeration,
    invalidateTokenCachesForUser,
    refreshProfileCache,
  })
);

const VALID_USER_REPORT_CATEGORIES = new Set([
  'spam',
  'harassment',
  'hate_speech',
  'nudity_sexual',
  'impersonation',
  'scam_fraud',
  'violence_threats',
  'child_safety',
  'underage',
  'privacy_violation',
  'abusive_calls',
  'other',
]);

const VALID_USER_REPORT_SOURCES = new Set(['profile', 'chat', 'search', 'call', 'family_chat', 'family_profile']);

let lastAppConfigHydrateAt = 0;
let inFlightAppConfigHydrate: Promise<void> | null = null;
const APP_CONFIG_HYDRATE_TTL_MS = 30_000;

async function hydrateAppConfigFromFirestoreIfNeeded(fbToken?: string | null): Promise<void> {
  if (!fbToken || fbToken.split('.').length !== 3) return;
  if (Date.now() - lastAppConfigHydrateAt < APP_CONFIG_HYDRATE_TTL_MS) return;
  if (inFlightAppConfigHydrate) {
    await inFlightAppConfigHydrate;
    return;
  }

  inFlightAppConfigHydrate = (async () => {
    try {
      const [fsSettings, fsAppUpdate, fsChatThemes, fsBannedWords, fsAnnouncements] = await Promise.all([
        fsRestGetDoc(fbToken, 'app_config/settings').catch(() => null),
        fsRestGetDoc(fbToken, 'app_config/app_update').catch(() => null),
        fsRestGetDoc(fbToken, 'app_config/chat_themes').catch(() => null),
        fsRestListCollection(fbToken, 'banned_words', 250).catch(() => []),
        fsRestListCollection(fbToken, 'announcements', 50).catch(() => []),
      ]);

      const nowIso = new Date().toISOString();
      if (fsSettings) {
        const updatedBy = String(fsSettings.updatedBy || 'firestore_sync');
        if (typeof fsSettings.maintenanceMode === 'boolean') {
          setAppSetting('maintenance_mode', fsSettings.maintenanceMode ? 'true' : 'false', updatedBy);
        }
        if (typeof fsSettings.maintenanceMessage === 'string' && fsSettings.maintenanceMessage.trim()) {
          setAppSetting('maintenance_message', fsSettings.maintenanceMessage.trim().slice(0, 500), updatedBy);
        }
        if (typeof fsSettings.officialChatModeratorsEnabled === 'boolean') {
          setAppSetting(
            'official_chat_moderators_enabled',
            fsSettings.officialChatModeratorsEnabled ? 'true' : 'false',
            updatedBy
          );
        }
        if (Array.isArray(fsSettings.socialMediaHandles) && fsSettings.socialMediaHandles.length > 0) {
          setAppSetting('social_media_handles', JSON.stringify(fsSettings.socialMediaHandles), updatedBy);
        }
        if (fsSettings.warningThreshold !== undefined && Number(fsSettings.warningThreshold) >= 1) {
          setAppSetting('warning_threshold', String(Math.min(20, Math.max(1, Number(fsSettings.warningThreshold)))), updatedBy);
        }
        if (fsSettings.warningAutoAction === 'ban' || fsSettings.warningAutoAction === 'suspend') {
          setAppSetting('warning_auto_action', fsSettings.warningAutoAction, updatedBy);
        }
        if (fsSettings.warningSuspendDays !== undefined && Number(fsSettings.warningSuspendDays) >= 1) {
          setAppSetting('warning_suspend_days', String(Math.min(365, Math.max(1, Number(fsSettings.warningSuspendDays)))), updatedBy);
        }
      }

      if (fsAppUpdate && typeof fsAppUpdate === 'object') {
        const safeUrl = (() => {
          const raw = String(fsAppUpdate.downloadUrl || '').trim();
          if (!raw) return '';
          try {
            const parsed = new URL(raw);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
          } catch {
            return '';
          }
        })();
        setAppSetting(
          'app_update_config',
          JSON.stringify({
            enabled: Boolean(fsAppUpdate.enabled),
            title: String(fsAppUpdate.title || 'New Update Available').trim().slice(0, 100),
            message: String(fsAppUpdate.message || '').trim().slice(0, 600),
            latestVersion: String(fsAppUpdate.latestVersion || '').trim().slice(0, 40),
            forceUpdate: Boolean(fsAppUpdate.forceUpdate),
            downloadUrl: safeUrl,
            buttonText: String(fsAppUpdate.buttonText || 'Update Now').trim().slice(0, 40),
          }),
          String(fsAppUpdate.updatedBy || 'firestore_sync')
        );
      }

      if (fsChatThemes && typeof fsChatThemes === 'object') {
        setAppSetting(
          'chat_themes_config',
          JSON.stringify({
            customThemes: Array.isArray(fsChatThemes.customThemes) ? fsChatThemes.customThemes.slice(0, 30) : [],
            disabledThemeIds: Array.isArray(fsChatThemes.disabledThemeIds)
              ? fsChatThemes.disabledThemeIds.filter((id: unknown) => typeof id === 'string' && id !== 'default')
              : [],
          }),
          String(fsChatThemes.updatedBy || 'firestore_sync')
        );
      }

      if (fsBannedWords.length > 0) {
        const insertWord = db.prepare(
          `INSERT OR IGNORE INTO banned_words (id, word, word_lower, match_mode, action, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const docItem of fsBannedWords) {
          const d = docItem.data || {};
          const word = String(d.word || '').trim();
          const wordLower = String(d.wordLower || word).trim().toLowerCase();
          if (!word || !wordLower) continue;
          const matchMode = d.matchMode === 'exact' ? 'exact' : 'substring';
          const action = d.action === 'flag' || d.action === 'mask' ? d.action : 'block';
          const createdAt = typeof d.createdAt === 'string' && d.createdAt ? d.createdAt : nowIso;
          const updatedAt = typeof d.updatedAt === 'string' && d.updatedAt ? d.updatedAt : createdAt;
          insertWord.run(docItem.id, word, wordLower, matchMode, action, d.createdBy || 'firestore_sync', createdAt, updatedAt);
        }
      }

      if (fsAnnouncements.length > 0) {
        const insertAnn = db.prepare(
          `INSERT OR IGNORE INTO announcements (id, title, message, created_by, created_by_email, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const docItem of fsAnnouncements) {
          const d = docItem.data || {};
          const title = String(d.title || '').trim();
          const message = String(d.message || '').trim();
          if (!title || !message) continue;
          const createdAt = typeof d.createdAt === 'string' && d.createdAt ? d.createdAt : nowIso;
          insertAnn.run(docItem.id, title, message, d.createdBy || 'firestore_sync', d.createdByEmail || null, createdAt);
        }
      }

      lastAppConfigHydrateAt = Date.now();
    } finally {
      inFlightAppConfigHydrate = null;
    }
  })();

  await inFlightAppConfigHydrate;
}

// Public/User App Config (Maintenance mode, banned words, unread warnings, recent announcements, update popup, chat themes)
app.get('/api/app/config', async (req, res) => {
  try {
    const optionalUid = (req as any).authUserId || (await getOptionalAuthUserId(req));
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    await hydrateAppConfigFromFirestoreIfNeeded(fbToken);

    const maintenanceMode = getAppSetting('maintenance_mode', 'false') === 'true';
    const maintenanceMessage = getAppSetting(
      'maintenance_message',
      'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
    );
    const uid = (optionalUid || (req as any).authUserId) as string | undefined;
    const liveRow = ((req as any).authUserRow || (uid ? findUserById(uid) : undefined)) as DbUserRow | undefined;
    const adminRole = liveRow ? resolveEffectiveAdminRole(liveRow) : 'none';

    const words = db
      .prepare('SELECT id, word, match_mode as matchMode, action FROM banned_words ORDER BY word_lower ASC')
      .all();

    let appUpdate = {
      enabled: false,
      title: 'New Update Available',
      message: 'A newer version of LiveConnect is ready with performance improvements and bug fixes.',
      latestVersion: '1.0.0',
      forceUpdate: false,
      downloadUrl: '',
      buttonText: 'Update Now',
    };
    try {
      const rawUpdate = getAppSetting('app_update_config', '');
      if (rawUpdate) {
        const parsed = JSON.parse(rawUpdate);
        if (parsed && typeof parsed === 'object') {
          const safeUrl = (() => {
            const raw = String(parsed.downloadUrl || '').trim();
            if (!raw) return '';
            try {
              const u = new URL(raw);
              return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
            } catch {
              return '';
            }
          })();
          appUpdate = {
            enabled: Boolean(parsed.enabled),
            title: String(parsed.title || appUpdate.title).trim().slice(0, 100),
            message: String(parsed.message || appUpdate.message).trim().slice(0, 600),
            latestVersion: String(parsed.latestVersion || '').trim().slice(0, 40),
            forceUpdate: Boolean(parsed.forceUpdate),
            downloadUrl: safeUrl,
            buttonText: String(parsed.buttonText || appUpdate.buttonText).trim().slice(0, 40),
          };
        }
      }
    } catch {}

    let chatThemes: { customThemes: any[]; disabledThemeIds: string[] } = {
      customThemes: [],
      disabledThemeIds: [],
    };
    try {
      const rawThemes = getAppSetting('chat_themes_config', '');
      if (rawThemes) {
        const parsed = JSON.parse(rawThemes);
        if (parsed && typeof parsed === 'object') {
          chatThemes = {
            customThemes: Array.isArray(parsed.customThemes) ? parsed.customThemes.slice(0, 30) : [],
            disabledThemeIds: Array.isArray(parsed.disabledThemeIds)
              ? parsed.disabledThemeIds.filter((id: unknown) => typeof id === 'string' && id !== 'default')
              : [],
          };
        }
      }
    } catch {}

    let unreadWarnings: any[] = [];
    let recentAnnouncements: any[] = [];
    if (uid) {
      const warnRows = db
        .prepare('SELECT id, reason, rule_broken, created_at FROM user_warnings WHERE user_id = ? AND acknowledged = 0 ORDER BY created_at DESC LIMIT 20')
        .all(uid) as Array<{ id: string; reason: string; rule_broken: string; created_at: string }>;
      const userStrikeCount = Number(liveRow?.strike_count || 0);
      unreadWarnings = warnRows.map((w, idx) => ({
        id: w.id,
        reason: w.reason,
        ruleBroken: w.rule_broken,
        strikeNumber: Math.max(1, userStrikeCount - idx),
        createdAt: w.created_at,
      }));
      recentAnnouncements = db
        .prepare('SELECT id, title, message, created_at as createdAt FROM announcements ORDER BY created_at DESC LIMIT 10')
        .all();
    }

    return res.json({
      maintenanceMode,
      maintenanceMessage,
      isAdminStaff: adminRole !== 'none',
      adminRole,
      forceLoggedOut: Boolean((req as any).forceLoggedOut),
      forceLogout: Boolean((req as any).forceLoggedOut),
      isVerified: Boolean(liveRow?.is_verified),
      unreadWarnings,
      recentAnnouncements,
      unreadAnnouncements: recentAnnouncements,
      officialChatModeratorsEnabled: getAppSetting('official_chat_moderators_enabled', 'false') === 'true',
      socialMediaHandles: getSocialMediaHandles(),
      bannedWords: words,
      appUpdate,
      chatThemes,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load app config' });
  }
});

// Acknowledge unread warnings in-app
app.post('/api/app/warnings/ack', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { warningIds } = req.body || {};
    let idsToSync: string[] = [];
    if (Array.isArray(warningIds) && warningIds.length > 0) {
      const cleanIds = warningIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0).slice(0, 50);
      if (cleanIds.length > 0) {
        const placeholders = cleanIds.map(() => '?').join(',');
        db.prepare(`UPDATE user_warnings SET acknowledged = 1 WHERE user_id = ? AND id IN (${placeholders})`).run(
          userId,
          ...cleanIds
        );
        idsToSync = cleanIds;
      }
    } else {
      const rows = db
        .prepare('SELECT id FROM user_warnings WHERE user_id = ? AND acknowledged = 0')
        .all(userId) as Array<{ id: string }>;
      idsToSync = rows.map((r) => r.id);
      db.prepare('UPDATE user_warnings SET acknowledged = 1 WHERE user_id = ?').run(userId);
    }

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && idsToSync.length > 0) {
      await Promise.all(
        idsToSync.map((wid) =>
          fsRestSetOrPatchDoc(fbToken, `user_warnings/${wid}`, { acknowledged: true }, { updateMask: ['acknowledged'] }).catch(
            () => false
          )
        )
      );
    }

    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to acknowledge warnings' });
  }
});

// Record lightweight activity telemetry from Firebase-mode clients
app.post('/api/app/telemetry', requireAuth, (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { eventType, familyId, callType } = req.body || {};
    const allowed = new Set(['dm_sent', 'family_msg_sent', 'call_created', 'user_active']);
    if (allowed.has(String(eventType))) {
      recordActivityEvent({
        eventType: String(eventType) as any,
        userId,
        familyId: typeof familyId === 'string' ? familyId : null,
        callType: callType === 'video' ? 'video' : callType === 'audio' ? 'audio' : null,
      });
    }
    return res.json({ success: true });
  } catch {
    return res.json({ success: false });
  }
});

// ====================================================================
// OFFICIAL CHAT USER ENDPOINTS (Read-only + per-user hide/clear)
// ====================================================================
app.get('/api/official-chat', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    let stateRow = db
      .prepare('SELECT cleared_at, last_read_at FROM official_chat_user_state WHERE user_id = ? LIMIT 1')
      .get(userId) as { cleared_at?: string | null; last_read_at?: string | null } | undefined;

    let deletedRows = db
      .prepare('SELECT message_id FROM official_chat_user_deleted WHERE user_id = ?')
      .all(userId) as Array<{ message_id: string }>;

    let allRows = db
      .prepare('SELECT * FROM official_messages WHERE is_deleted = 0 ORDER BY created_at ASC LIMIT 300')
      .all() as any[];

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      const needGlobalMsgs = allRows.length === 0 || !bootHydratedOfficialMessages.done;
      const needUserOfficial = !bootHydratedOfficialChat.has(userId);
      if (needGlobalMsgs) bootHydratedOfficialMessages.done = true;
      if (needUserOfficial) bootHydratedOfficialChat.add(userId);
      const [fsMsgs, fsState, fsDeleted] = await Promise.all([
        needGlobalMsgs ? fsRestListAllCollection(fbToken, 'official_messages', 300).catch(() => []) : Promise.resolve([]),
        (!stateRow || needUserOfficial) ? fsRestGetDoc(fbToken, `users/${userId}/official_chat_state/state`).catch(() => null) : Promise.resolve(null),
        (deletedRows.length === 0 || needUserOfficial) ? fsRestListAllCollection(fbToken, `users/${userId}/official_deleted_messages`, 300).catch(() => []) : Promise.resolve([]),
      ]);

      if (fsMsgs.length > 0) {
        const nowStr = new Date().toISOString();
        for (const m of fsMsgs) {
          const d = m.data || {};
          db.prepare(`
            INSERT OR IGNORE INTO official_messages (
              id, text, image_url, sender_id, sender_email, sender_role, delivered_count, is_deleted, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            m.id,
            String(d.text || ''),
            d.imageUrl || null,
            String(d.senderId || 'system'),
            d.senderEmail || null,
            String(d.senderRole || 'super_admin'),
            Number(d.deliveredCount || 0),
            d.isDeleted ? 1 : 0,
            String(d.createdAt || nowStr),
            String(d.updatedAt || d.createdAt || nowStr)
          );
        }
        allRows = db.prepare('SELECT * FROM official_messages WHERE is_deleted = 0 ORDER BY created_at ASC LIMIT 300').all() as any[];
      }

      if (fsState) {
        const nowStr = new Date().toISOString();
        db.prepare(`
          INSERT OR IGNORE INTO official_chat_user_state (user_id, cleared_at, last_read_at, updated_at)
          VALUES (?, ?, ?, ?)
        `).run(userId, fsState.clearedAt || null, fsState.lastReadAt || null, String(fsState.updatedAt || nowStr));
        stateRow = db
          .prepare('SELECT cleared_at, last_read_at FROM official_chat_user_state WHERE user_id = ? LIMIT 1')
          .get(userId) as { cleared_at?: string | null; last_read_at?: string | null } | undefined;
      }

      if (fsDeleted.length > 0) {
        const nowStr = new Date().toISOString();
        for (const dm of fsDeleted) {
          const msgId = String(dm.data?.messageId || dm.id || '');
          if (msgId) {
            db.prepare(
              'INSERT OR IGNORE INTO official_chat_user_deleted (user_id, message_id, deleted_at) VALUES (?, ?, ?)'
            ).run(userId, msgId, String(dm.data?.deletedAt || nowStr));
          }
        }
        deletedRows = db
          .prepare('SELECT message_id FROM official_chat_user_deleted WHERE user_id = ?')
          .all(userId) as Array<{ message_id: string }>;
      }
    }

    const deletedSet = new Set(deletedRows.map((r) => r.message_id));

    const clearedAt = stateRow?.cleared_at || null;
    const lastReadAt = stateRow?.last_read_at || null;
    const clearedMs = clearedAt ? Date.parse(clearedAt) : 0;
    const readMs = Math.max(clearedMs, lastReadAt ? Date.parse(lastReadAt) : 0);

    const visibleMessages = allRows
      .filter((row) => {
        if (deletedSet.has(row.id)) return false;
        if (clearedMs > 0) {
          const msgMs = Date.parse(row.created_at);
          if (!Number.isNaN(msgMs) && msgMs <= clearedMs) return false;
        }
        return true;
      })
      .map((row) => ({
        id: row.id,
        text: row.text || '',
        imageUrl: row.image_url || null,
        senderId: row.sender_id,
        senderRole: row.sender_role || 'super_admin',
        deliveredCount: Number(row.delivered_count || 0),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

    // Pinned Official Account remains permanently visible in Chats even when history is cleared
    const isHidden = false;
    const unreadCount = visibleMessages.filter((m) => {
      const ms = Date.parse(m.createdAt);
      return !Number.isNaN(ms) ? ms > readMs : true;
    }).length;

    return res.json({
      messages: visibleMessages,
      clearedAt,
      lastReadAt,
      unreadCount,
      isHidden,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load Official Chat' });
  }
});

app.post('/api/official-chat/read', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const nowIso = new Date().toISOString();
    const existing = db
      .prepare('SELECT cleared_at FROM official_chat_user_state WHERE user_id = ? LIMIT 1')
      .get(userId) as { cleared_at?: string | null } | undefined;

    db.prepare(`
      INSERT INTO official_chat_user_state (user_id, cleared_at, last_read_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        last_read_at = excluded.last_read_at,
        updated_at = excluded.updated_at
    `).run(userId, existing?.cleared_at || null, nowIso, nowIso);

    db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND type = 'official_chat'").run(userId);

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${userId}/official_chat_state/state`,
        {
          userId,
          ...(existing?.cleared_at ? { clearedAt: existing.cleared_at } : {}),
          lastReadAt: nowIso,
        },
        { timestampKeys: ['clearedAt', 'lastReadAt'], serverTimestampKeys: ['updatedAt'] }
      ).catch(() => false);
    }

    return res.json({ success: true, lastReadAt: nowIso });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to mark Official Chat as read' });
  }
});

app.delete('/api/official-chat/messages/:messageId', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { messageId } = req.params;
    if (!messageId || messageId.length > 128) {
      return res.status(400).json({ error: 'Invalid messageId' });
    }
    const nowIso = new Date().toISOString();
    db.prepare(
      'INSERT OR IGNORE INTO official_chat_user_deleted (user_id, message_id, deleted_at) VALUES (?, ?, ?)'
    ).run(userId, messageId, nowIso);

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(messageId)) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${userId}/official_deleted_messages/${messageId}`,
        { messageId },
        { serverTimestampKeys: ['deletedAt'] }
      ).catch(() => false);
    }

    return res.json({ success: true, messageId });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to hide message' });
  }
});

app.delete('/api/official-chat', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO official_chat_user_state (user_id, cleared_at, last_read_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        cleared_at = excluded.cleared_at,
        last_read_at = excluded.last_read_at,
        updated_at = excluded.updated_at
    `).run(userId, nowIso, nowIso, nowIso);

    db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND type = 'official_chat'").run(userId);

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${userId}/official_chat_state/state`,
        {
          userId,
          clearedAt: nowIso,
          lastReadAt: nowIso,
        },
        { timestampKeys: ['clearedAt', 'lastReadAt'], serverTimestampKeys: ['updatedAt'] }
      ).catch(() => false);
    }

    return res.json({ success: true, clearedAt: nowIso });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to clear Official Chat' });
  }
});

// Server-side text check against banned words
app.post('/api/moderation/check-text', requireAuth, (req, res) => {
  try {
    const { text } = req.body || {};
    const matched = findMatchedBannedWords(typeof text === 'string' ? text : '');
    const blocked = matched.some((w) => w.action === 'block');
    return res.json({
      allowed: !blocked,
      blocked,
      matchedWords: matched.map((w) => ({ word: w.word, action: w.action })),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to check text' });
  }
});

// Support Tickets (User Side - Feature 15)
app.get('/api/support/tickets', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    let tickets = db
      .prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50')
      .all(userId) as any[];

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && (tickets.length === 0 || !bootHydratedSupportTickets.has(userId))) {
      bootHydratedSupportTickets.add(userId);
      const fsTickets = await fsRestRunStructuredQuery(fbToken, 'support_tickets', 'userId', userId, 50).catch(() => []);
      const userRow = (req as any).authUserRow as DbUserRow | undefined;
      const profile = getProfileById(userId);
      const nowStr = new Date().toISOString();
      for (const t of fsTickets) {
        const d = t.data || {};
        db.prepare(`
          INSERT OR IGNORE INTO support_tickets (
            id, user_id, user_email, username, display_name, category, subject, message, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          t.id,
          userId,
          userRow?.email || null,
          profile?.username || null,
          profile?.display_name || null,
          String(d.category || 'general'),
          String(d.subject || 'Support Ticket'),
          String(d.message || ''),
          String(d.status || 'open'),
          String(d.createdAt || nowStr),
          String(d.updatedAt || d.createdAt || nowStr)
        );
        const fsReplies = await fsRestListAllCollection(fbToken, `support_tickets/${t.id}/replies`, 100).catch(() => []);
        for (const rep of fsReplies) {
          const rd = rep.data || {};
          db.prepare(`
            INSERT OR IGNORE INTO support_ticket_replies (id, ticket_id, sender_id, sender_role, sender_name, message, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            rep.id,
            t.id,
            String(rd.senderId || userId),
            String(rd.senderRole || 'user'),
            String(rd.senderName || 'Support'),
            String(rd.message || ''),
            String(rd.createdAt || nowStr)
          );
        }
      }
      if (fsTickets.length > 0) {
        tickets = db
          .prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50')
          .all(userId) as any[];
      }
    }

    const enriched = tickets.map((t) => {
      const replies = (
        db
          .prepare('SELECT * FROM support_ticket_replies WHERE ticket_id = ? ORDER BY created_at ASC')
          .all(t.id) as any[]
      ).map((rep) =>
        rep.sender_role === 'admin'
          ? { ...rep, sender_id: 'support_team', sender_name: 'Support Team' }
          : rep
      );
      return { ...t, replies };
    });

    return res.json({ tickets: enriched });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load support tickets' });
  }
});

app.post('/api/support/tickets', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const userRow = (req as any).authUserRow as DbUserRow | undefined;
    const profile = getProfileById(userId);
    const { category, subject, message } = req.body || {};

    const cleanSubject = typeof subject === 'string' ? subject.trim().slice(0, 140) : '';
    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 3000) : '';
    if (!cleanSubject || !cleanMessage) {
      return res.status(400).json({ error: 'Subject and message are required.' });
    }

    const ticketId = `tkt_${generateUUID().replace(/-/g, '').slice(0, 18)}`;
    const nowIso = new Date().toISOString();
    const cleanCat = typeof category === 'string' && category.trim() ? category.trim().slice(0, 48) : 'general';

    db.prepare(`
      INSERT INTO support_tickets (id, user_id, user_email, username, display_name, category, subject, message, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
    `).run(
      ticketId,
      userId,
      userRow?.email || null,
      profile?.username || null,
      profile?.display_name || null,
      cleanCat,
      cleanSubject,
      cleanMessage,
      nowIso,
      nowIso
    );

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      await fsRestSetOrPatchDoc(
        fbToken,
        `support_tickets/${ticketId}`,
        {
          id: ticketId,
          userId,
          category: cleanCat,
          subject: cleanSubject,
          message: cleanMessage,
          status: 'open',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        { timestampKeys: [] }
      ).catch(() => false);
    }

    const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId);
    return res.json({ success: true, ticket: { ...ticket, replies: [] } });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to create support ticket' });
  }
});

app.post('/api/support/tickets/:ticketId/reply', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const { ticketId } = req.params;
    const { message } = req.body || {};
    const cleanMsg = typeof message === 'string' ? message.trim().slice(0, 2000) : '';
    if (!cleanMsg) return res.status(400).json({ error: 'Reply message cannot be empty.' });

    const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?').get(ticketId, userId) as any;
    if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });

    const profile = getProfileById(userId);
    const nowIso = new Date().toISOString();
    const replyId = `trp_${generateUUID().replace(/-/g, '').slice(0, 18)}`;
    const senderName = profile?.display_name || profile?.username || 'You';

    db.prepare(`
      INSERT INTO support_ticket_replies (id, ticket_id, sender_id, sender_role, sender_name, message, created_at)
      VALUES (?, ?, ?, 'user', ?, ?, ?)
    `).run(replyId, ticketId, userId, senderName, cleanMsg, nowIso);

    db.prepare("UPDATE support_tickets SET status = 'open', updated_at = ? WHERE id = ?").run(nowIso, ticketId);

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken) {
      await Promise.all([
        fsRestSetOrPatchDoc(
          fbToken,
          `support_tickets/${ticketId}/replies/${replyId}`,
          {
            id: replyId,
            ticketId,
            senderId: userId,
            senderRole: 'user',
            senderName,
            message: cleanMsg,
            createdAt: nowIso,
          },
          { timestampKeys: [] }
        ).catch(() => false),
        fsRestSetOrPatchDoc(
          fbToken,
          `support_tickets/${ticketId}`,
          { updatedAt: nowIso },
          { updateMask: ['updatedAt'], timestampKeys: [] }
        ).catch(() => false),
      ]);
    }

    const reply = db.prepare('SELECT * FROM support_ticket_replies WHERE id = ?').get(replyId);
    return res.json({ success: true, reply });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to send reply' });
  }
});

// ====================================================================
// TRUECALLER 1-TAP & PC OTP AUTH ENDPOINTS
// ====================================================================
interface TruecallerVerificationRecord {
  requestId: string;
  status: 'pending' | 'completed' | 'failed';
  profile?: any;
  user?: any;
  session?: any;
  error?: string;
  createdAt: number;
}
const truecallerVerifications = new Map<string, TruecallerVerificationRecord>();
const pcPhoneOtpStore = new Map<string, { code: string; expiresAt: number; attempts: number }>();

setInterval(() => {
  const now = Date.now();
  for (const [reqId, record] of truecallerVerifications.entries()) {
    if (now - record.createdAt > 15 * 60 * 1000) {
      truecallerVerifications.delete(reqId);
    }
  }
}, 5 * 60 * 1000);

const TRUECALLER_APP_KEY = (
  process.env.TRUECALLER_APP_KEY ||
  process.env.VITE_TRUECALLER_APP_KEY ||
  'VVB4Vacf5545a70f7467094bc0747d59a9819'
).trim();

app.post('/api/auth/truecaller/initiate', (req, res) => {
  try {
    const nonce = `tc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    truecallerVerifications.set(nonce, {
      requestId: nonce,
      status: 'pending',
      createdAt: Date.now(),
    });

    const partnerKey = TRUECALLER_APP_KEY;
    const partnerName = encodeURIComponent('Live Connect APP');
    const publicSiteBase = (
      readEnvSetting('APP_URL') ||
      readEnvSetting('RENDER_EXTERNAL_URL') ||
      'https://live-connect-qh01.onrender.com'
    ).replace(/\/+$/, '');
    const privacyUrl = encodeURIComponent(`${publicSiteBase}/privacy`);
    const termsUrl = encodeURIComponent(`${publicSiteBase}/terms`);
    const countryCode = (req.body?.countryCode || req.query?.countryCode || 'IN').toString().toUpperCase();
    const params = `type=btmsheet&requestNonce=${nonce}&partnerKey=${partnerKey}&partnerName=${partnerName}&countryCode=${countryCode}&lang=en&title=login&privacyUrl=${privacyUrl}&termsUrl=${termsUrl}&loginPrefix=continue&loginSuffix=login&ctaPrefix=proceed&ctaColor=%230087FF&ctaTextColor=%23ffffff&btnShape=round&skipOption=useanothermethod&ttl=120000`;
    const deepLink = `truecallersdk://truesdk/web_verify?${params}`;
    const androidIntent = `intent://truesdk/web_verify?${params}#Intent;scheme=truecallersdk;package=com.truecaller;end`;

    return res.json({
      success: true,
      requestId: nonce,
      partnerKey,
      deepLink,
      androidIntent,
      expiresIn: 300,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to initiate Truecaller verification' });
  }
});

async function processTruecallerVerifiedProfile(
  requestId: string,
  rawPhone: string,
  displayName: string,
  avatarUrl?: string,
  country?: string,
  deviceId?: string | null
) {
  try {
    const cleanDigits = rawPhone.replace(/\D/g, '');
    const formattedPhone = cleanDigits.length === 10 ? `+91${cleanDigits}` : `+${cleanDigits}`;
    const userEmail = `tc_${cleanDigits}@liveconnect.app`;

    let userRow = findUserByEmail(userEmail);
    const nowIso = new Date().toISOString();

    const baseUsername =
      (displayName || `user_${cleanDigits.slice(-4)}`)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .slice(0, 15) || `user_${cleanDigits.slice(-4)}`;

    if (!userRow) {
      const permanentBlock = findPermanentBanByIdentifier({
        email: userEmail,
        phone: formattedPhone,
        deviceId: deviceId || null,
      });
      if (permanentBlock) {
        const errMsg = `Account creation is permanently blocked because this ${permanentBlock.type} is associated with a permanently disabled account.`;
        truecallerVerifications.set(requestId, {
          requestId,
          status: 'failed',
          error: errMsg,
          createdAt: Date.now(),
        });
        return { success: false, error: errMsg };
      }

      const userId = generateUUID();
      const meta = {
        display_name: displayName || `User ${cleanDigits.slice(-4)}`,
        username: baseUsername,
        avatar_url: avatarUrl || null,
        phone: formattedPhone,
        verified_by: 'truecaller',
      };
      db.prepare(`
        INSERT INTO users (id, email, password_hash, email_confirmed, phone, user_metadata, last_device_id, created_at, updated_at)
        VALUES (?, ?, NULL, 1, ?, ?, ?, ?, ?)
      `).run(userId, userEmail, formattedPhone, JSON.stringify(meta), deviceId || null, nowIso, nowIso);
      userRow = findUserById(userId)!;
    } else {
      userRow = (await resolveLiveUserRow(userRow.id, syncProfileCacheAfterModeration)) || userRow;
      if (userRow.status === 'suspended' || userRow.status === 'disabled') {
        revokeAllSessionsForUser(userRow.id);
        const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deviceId || null);
        const errMsg =
          userRow.status === 'disabled'
            ? 'Your account has been permanently disabled.'
            : 'Your account has been suspended.';
        truecallerVerifications.set(requestId, {
          requestId,
          status: 'failed',
          error: errMsg,
          createdAt: Date.now(),
        });
        return {
          success: false,
          banned: true,
          accountStatus: userRow.status,
          banReason: userRow.ban_reason || 'Community Guidelines violation',
          ruleBroken: userRow.rule_broken || 'community_guidelines',
          ruleLabel: formatRuleLabel(userRow.rule_broken),
          banUntil: userRow.ban_until || userRow.banned_until || null,
          bannedUntil: userRow.ban_until || userRow.banned_until || null,
          scheduledDeletionAt: userRow.scheduled_deletion_at || null,
          strikeCount: Number(userRow.strike_count || 0),
          appealSession,
          user: formatAuthUser(userRow),
          error: errMsg,
        };
      }
      if (userRow.status === 'deactivated') {
        db.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(nowIso, userRow.id);
        userRow = findUserById(userRow.id)!;
      }
    }

    const userProfile = ensureProfileRecord(userRow.id, {
      username: baseUsername,
      display_name: displayName || `User ${cleanDigits.slice(-4)}`,
      avatar_url: avatarUrl || null,
      phone_number: formattedPhone,
      country: country || 'India',
      bio: 'Verified with Truecaller on LiveConnect.',
      email: userEmail,
    })!;

    const session = createSessionForUser(userRow.id, 30, 'full', deviceId || null);
    const authUser = formatAuthUser(userRow);

    truecallerVerifications.set(requestId, {
      requestId,
      status: 'completed',
      profile: userProfile,
      user: authUser,
      session,
      createdAt: Date.now(),
    });

    return { success: true, profile: userProfile, user: authUser, session };
  } catch (err: any) {
    truecallerVerifications.set(requestId, {
      requestId,
      status: 'failed',
      error: err.message || 'Failed to authenticate Truecaller user',
      createdAt: Date.now(),
    });
    return { success: false, error: err.message };
  }
}

async function handleTruecallerCallback(req: express.Request, res: express.Response) {
  try {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch {}
    }
    const { requestId, accessToken, endpoint } = body || {};

    res.status(200).json({ status: 'ok', received: true });
    if (!requestId || !accessToken) return;

    const profileUrl = endpoint || 'https://profile4-noneu.truecaller.com/v1/default';
    try {
      const tcRes = await fetch(profileUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Cache-Control': 'no-cache',
        },
      });
      if (!tcRes.ok) {
        truecallerVerifications.set(requestId, {
          requestId,
          status: 'failed',
          error: `Truecaller Profile API returned status ${tcRes.status}`,
          createdAt: Date.now(),
        });
        return;
      }
      const tcData: any = await tcRes.json();
      const phone =
        tcData.phoneNumber ||
        (Array.isArray(tcData.phoneNumbers) ? tcData.phoneNumbers[0] : '') ||
        '';
      const firstName = tcData.name?.first || tcData.firstName || '';
      const lastName = tcData.name?.last || tcData.lastName || '';
      const fullName = [firstName, lastName].filter(Boolean).join(' ') || 'Truecaller User';
      const avatar = tcData.avatarUrl || tcData.image || null;
      const country = tcData.address?.countryCode || tcData.countryCode || 'India';

      await processTruecallerVerifiedProfile(requestId, phone, fullName, avatar, country);
    } catch (fetchErr: any) {
      truecallerVerifications.set(requestId, {
        requestId,
        status: 'failed',
        error: fetchErr.message || 'Error communicating with Truecaller Profile API',
        createdAt: Date.now(),
      });
    }
  } catch (err: any) {
    try { res.status(500).json({ error: err.message }); } catch {}
  }
}

app.post('/auth/callback', handleTruecallerCallback);
app.post('/api/auth/truecaller/callback', handleTruecallerCallback);

app.get('/auth/callback', (_req, res) => {
  res.send(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Truecaller Verification - LiveConnect</title>
<style>body{font-family:sans-serif;background:#0a0a0a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}.card{background:#171717;border:1px solid #262626;border-radius:20px;padding:40px 24px;max-width:400px;width:90%}</style>
</head>
<body><div class="card"><h2>Truecaller Verified!</h2><p>Redirecting you back to LiveConnect...</p></div>
<script>setTimeout(function(){window.location.href='/';},1500);</script></body></html>`);
});

app.get('/api/auth/truecaller/status', (req, res) => {
  const requestId = String(req.query.requestId || '').trim();
  if (!requestId) {
    return res.status(400).json({ error: 'requestId query parameter is required' });
  }
  const record = truecallerVerifications.get(requestId);
  if (!record) {
    return res.json({ status: 'pending', notFoundYet: true });
  }
  return res.json({
    status: record.status,
    profile: record.profile || null,
    user: record.user || null,
    session: record.session || null,
    error: record.error || null,
  });
});

app.post('/api/auth/truecaller/send-otp', (req, res) => {
  try {
    const { phoneNumber } = req.body || {};
    if (!phoneNumber) return res.status(400).json({ error: 'Mobile number is required' });
    const cleanDigits = String(phoneNumber).replace(/\D/g, '');
    if (cleanDigits.length < 7) {
      return res.status(400).json({ error: 'Please enter a valid mobile number' });
    }
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    pcPhoneOtpStore.set(cleanDigits, { code, expiresAt: Date.now() + 5 * 60 * 1000, attempts: 0 });
    return res.json({ success: true, message: `Verification code sent to ${phoneNumber}`, expiresIn: 300 });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to send verification code' });
  }
});

app.post('/api/auth/truecaller/verify-otp', async (req, res) => {
  try {
    const { phoneNumber, code, name, requestId: customRequestId } = req.body || {};
    if (!phoneNumber || !code) {
      return res.status(400).json({ error: 'Phone number and verification code are required' });
    }
    const cleanDigits = String(phoneNumber).replace(/\D/g, '');
    const cleanCode = String(code).trim();
    const record = pcPhoneOtpStore.get(cleanDigits);
    if (!record) {
      return res.status(400).json({ error: 'Verification code expired or not found.' });
    }
    if (Date.now() > record.expiresAt) {
      pcPhoneOtpStore.delete(cleanDigits);
      return res.status(400).json({ error: 'Verification code expired.' });
    }
    if (record.code !== cleanCode) {
      record.attempts = (record.attempts || 0) + 1;
      if (record.attempts >= 5) {
        pcPhoneOtpStore.delete(cleanDigits);
        return res.status(400).json({ error: 'Too many invalid attempts.' });
      }
      return res.status(400).json({ error: 'Incorrect verification code.' });
    }
    pcPhoneOtpStore.delete(cleanDigits);
    const reqId = customRequestId || `tc_manual_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const displayName = String(name || `User ${cleanDigits.slice(-4)}`).trim();
    const deviceId = getRequestDeviceId(req);
    const result = await processTruecallerVerifiedProfile(reqId, cleanDigits, displayName, undefined, 'India', deviceId);
    if (!result.success) {
      return res.status((result as any).banned ? 403 : 500).json(result);
    }
    return res.json({ success: true, requestId: reqId, profile: result.profile, user: result.user, session: result.session });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to verify code' });
  }
});

app.post('/api/auth/truecaller/verify-number', async (req, res) => {
  try {
    const { phoneNumber, name, requestId: customRequestId } = req.body || {};
    if (!phoneNumber) return res.status(400).json({ error: 'Mobile number is required' });
    const cleanDigits = String(phoneNumber).replace(/\D/g, '');
    if (cleanDigits.length < 10) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
    }
    const reqId = customRequestId || `tc_manual_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const displayName = String(name || `User ${cleanDigits.slice(-4)}`).trim();
    const deviceId = getRequestDeviceId(req);
    const result = await processTruecallerVerifiedProfile(reqId, cleanDigits, displayName, undefined, 'India', deviceId);
    if (!result.success) {
      return res.status((result as any).banned ? 403 : 500).json(result);
    }
    return res.json({ success: true, requestId: reqId, profile: result.profile, user: result.user, session: result.session });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to verify mobile number' });
  }
});

function escapeEmailHtmlInline(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const notifyLoginRateBuckets = new Map<string, number[]>();
const NOTIFY_LOGIN_RATE_MAX = 5;
const NOTIFY_LOGIN_RATE_WINDOW_MS = 10 * 60_000;

function notifyLoginRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anonymous');
  const now = Date.now();
  const windowStart = now - NOTIFY_LOGIN_RATE_WINDOW_MS;
  const timestamps = (notifyLoginRateBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (timestamps.length >= NOTIFY_LOGIN_RATE_MAX) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + NOTIFY_LOGIN_RATE_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: 'Too many sign-in notification requests. Please wait before trying again.',
      retryAfterSeconds: retryAfterSec,
    });
  }
  timestamps.push(now);
  notifyLoginRateBuckets.set(key, timestamps);
  return next();
}

app.post('/api/auth/notify-login', requireAuth, notifyLoginRateLimiter, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const userRow = (req as any).authUserRow || findUserById(authUserId);
    const cleanEmail = String(userRow?.email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ error: 'No verified email found for this account' });
    }
    const profile = getProfileCachedOrDb(authUserId);
    const rawName = String(profile?.display_name || profile?.username || cleanEmail.split('@')[0]).trim().slice(0, 120);
    const safeName = escapeEmailHtmlInline(rawName);
    const safeEmail = escapeEmailHtmlInline(cleanEmail);

    if (process.env.DISABLE_SMTP === 'true' || !isSmtpConfigured()) {
      return res.json({ success: true, message: 'SMTP disabled or unconfigured' });
    }

    const fromAddr = getFromAddress('LiveConnect Security', readEnvSetting);
    if (!fromAddr) {
      return res.json({ success: true, message: 'SMTP sender not configured' });
    }
    const transporter = createStandardTransporter();
    await transporter.sendMail({
      from: fromAddr,
      to: cleanEmail,
      subject: 'New Sign-in Notification - LiveConnect',
      html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#0a0a0a;border-radius:16px;color:#fff;"><h2>LiveConnect</h2><p>New sign-in to your account: <strong>${safeName}</strong> (${safeEmail})</p></div>`,
    });
    return res.json({ success: true });
  } catch {
    return res.json({ success: false, message: 'Email notification skipped' });
  }
});

// ====================================================================
// PRESENCE ENDPOINTS (SQLite Backed)
// ====================================================================
app.post('/api/presence/heartbeat', requireAuth, (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET is_online = 1, last_seen = ?, updated_at = ? WHERE id = ?').run(
      now,
      now,
      userId
    );
    const cached = getProfileCachedOrDb(userId);
    if (cached) {
      serverProfilesStore.set(userId, { ...cached, is_online: true, last_seen: now });
    }

    return res.json({ success: true, is_online: true, last_seen: now });
  } catch {
    return res.status(500).json({ error: 'Failed to update heartbeat' });
  }
});

app.post('/api/presence/offline', requireAuth, (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET is_online = 0, last_seen = ?, updated_at = ? WHERE id = ?').run(
      now,
      now,
      userId
    );
    const cached = getProfileCachedOrDb(userId);
    if (cached) {
      serverProfilesStore.set(userId, { ...cached, is_online: false, last_seen: now });
    }

    return res.json({ success: true, is_online: false, last_seen: now });
  } catch {
    return res.status(500).json({ error: 'Failed to update offline state' });
  }
});

app.get('/api/presence/online', (_req, res) => {
  try {
    const cutoff = new Date(Date.now() - 45000).toISOString();
    const rows = db
      .prepare('SELECT id, is_online, last_seen FROM profiles WHERE is_online = 1 AND last_seen >= ?')
      .all(cutoff) as { id: string; is_online: number; last_seen: string }[];
    return res.json({
      users: rows
        .filter((r) => !isTargetUserHidden(r.id))
        .map((r) => ({ id: r.id, is_online: true, last_seen: r.last_seen })),
    });
  } catch {
    return res.json({ users: [] });
  }
});

// ====================================================================
// SOCIAL RELATIONS ENDPOINTS (SQLite Backed + Firestore Persistence)
// ====================================================================

const userBlocksHydrateAt = new Map<string, number>();
const inFlightUserBlocksHydrate = new Map<string, Promise<void>>();
const BLOCKS_HYDRATE_TTL_MS = 15_000;

function upsertBlocksIntoSqlite(docs: Array<{ id: string; data: Record<string, any> }>) {
  if (!docs.length) return;
  const nowIso = new Date().toISOString();
  const insertBlock = db.prepare(
    'INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)'
  );
  for (const d of docs) {
    const data = d?.data || {};
    const blockerId = String(data.blockerId || '').trim();
    const blockedId = String(data.blockedId || '').trim();
    if (!blockerId || !blockedId || blockerId === blockedId) continue;
    const createdAt = typeof data.createdAt === 'string' && data.createdAt ? data.createdAt : nowIso;
    insertBlock.run(blockerId, blockedId, createdAt);
  }
}

async function hydrateBlocksFromFirestoreIfNeeded(
  fbToken?: string | null,
  viewerId?: string | null,
  force = false
): Promise<boolean> {
  if (!fbToken || fbToken.split('.').length !== 3 || !viewerId) return false;
  const now = Date.now();
  const lastUser = userBlocksHydrateAt.get(viewerId) || 0;
  if (!force && now - lastUser < BLOCKS_HYDRATE_TTL_MS) return true;

  let existingJob = inFlightUserBlocksHydrate.get(viewerId);
  if (!existingJob) {
    existingJob = (async () => {
      try {
        const [blockedByMeDocs, blockedByThemDocs] = await Promise.all([
          fsRestRunStructuredQuery(fbToken, 'blocks', 'blockerId', viewerId, 200),
          fsRestRunStructuredQuery(fbToken, 'blocks', 'blockedId', viewerId, 200),
        ]);
        upsertBlocksIntoSqlite([...blockedByMeDocs, ...blockedByThemDocs]);
        userBlocksHydrateAt.set(viewerId, Date.now());
      } finally {
        inFlightUserBlocksHydrate.delete(viewerId);
      }
    })();
    inFlightUserBlocksHydrate.set(viewerId, existingJob);
  }
  await Promise.allSettled([existingJob]);
  return true;
}

const userFriendsHydrateAt = new Map<string, number>();
const inFlightUserFriendsHydrate = new Map<string, Promise<void>>();
const FRIENDS_HYDRATE_TTL_MS = 10_000;

async function hydrateFriendsFromFirestoreIfNeeded(
  fbToken?: string | null,
  viewerId?: string | null,
  force = false
): Promise<boolean> {
  if (!fbToken || fbToken.split('.').length !== 3 || !viewerId) return false;
  const now = Date.now();
  const lastUser = userFriendsHydrateAt.get(viewerId) || 0;
  if (!force && now - lastUser < FRIENDS_HYDRATE_TTL_MS) return true;

  let existingJob = inFlightUserFriendsHydrate.get(viewerId);
  if (!existingJob) {
    existingJob = (async () => {
      try {
        const [friendsRes, reqInRes, reqOutRes] = await Promise.all([
          fsRestRunStructuredQueryResult(fbToken, 'friends', 'userIds', viewerId, 500, 'ARRAY_CONTAINS'),
          fsRestRunStructuredQueryResult(fbToken, 'friend_requests', 'targetId', viewerId, 200, 'EQUAL'),
          fsRestRunStructuredQueryResult(fbToken, 'friend_requests', 'requesterId', viewerId, 200, 'EQUAL'),
        ]);
        const nowIso = new Date().toISOString();
        const insertFriend = db.prepare(
          'INSERT OR IGNORE INTO friendships (user_a, user_b, created_by, created_at, firestore_synced) VALUES (?, ?, ?, ?, 1)'
        );
        const markFriendSynced = db.prepare(
          'UPDATE friendships SET firestore_synced = 1 WHERE user_a = ? AND user_b = ? AND firestore_synced = 0'
        );
        const deletePairReq = db.prepare(
          'DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)'
        );
        const liveFriendPeers = new Set<string>();
        if (friendsRes.ok) {
          for (const docItem of friendsRes.docs) {
            const d = docItem.data || {};
            const uA = String(d.userA || '');
            const uB = String(d.userB || '');
            if (!uA || !uB || uA === uB) continue;
            const [a, b] = getFriendPair(uA, uB);
            const createdIso = String(d.createdAt || nowIso);
            insertFriend.run(a, b, String(d.createdBy || a), createdIso);
            markFriendSynced.run(a, b);
            deletePairReq.run(a, b, b, a);
            const peer = a === viewerId ? b : b === viewerId ? a : '';
            if (peer) {
              liveFriendPeers.add(peer);
              recordFriendResolution(viewerId, peer, 'accepted', createdIso);
              recordFriendResolution(peer, viewerId, 'accepted', createdIso);
            }
          }

          // If a Firestore-synced friendship (>15s old) was explicitly deleted from Firestore, sync removal to SQLite
          if (friendsRes.docs.length < 500) {
            const syncedLocalFriends = db
              .prepare(
                'SELECT user_a, user_b, created_at FROM friendships WHERE (user_a = ? OR user_b = ?) AND firestore_synced = 1'
              )
              .all(viewerId, viewerId) as Array<{ user_a: string; user_b: string; created_at: string }>;
            for (const row of syncedLocalFriends) {
              const peer = row.user_a === viewerId ? row.user_b : row.user_a;
              if (!peer || liveFriendPeers.has(peer)) continue;
              const ageMs = now - (Date.parse(row.created_at) || 0);
              if (ageMs > 15_000) {
                db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(row.user_a, row.user_b);
                recordFriendResolution(viewerId, peer, 'removed', nowIso);
                recordFriendResolution(peer, viewerId, 'removed', nowIso);
              }
            }
          }
        }

        const insertReq = db.prepare(
          `INSERT INTO friend_requests (requester_id, target_id, status, created_at, firestore_synced)
           VALUES (?, ?, 'pending', ?, 1)
           ON CONFLICT(requester_id, target_id) DO UPDATE SET firestore_synced = 1`
        );
        const liveIncomingIds = new Set<string>();
        const liveOutgoingIds = new Set<string>();

        for (const docItem of reqInRes.docs) {
          const d = docItem.data || {};
          const rId = String(d.requesterId || '');
          const tId = String(d.targetId || '');
          if (!rId || !tId || rId === tId) continue;
          const reqCreatedIso = String(d.createdAt || nowIso);

          if (friendsRes.ok && liveFriendPeers.has(rId)) {
            void fsRestDeleteDoc(fbToken, `friend_requests/${rId}_${tId}`).catch(() => {});
            continue;
          }
          // If SQLite already accepted this pair while Firestore still has the incoming request, heal Firestore now
          if (friendsRes.ok && isFriend(viewerId, rId)) {
            await syncAcceptedFriendToFirestore(fbToken, viewerId, rId).catch(() => {});
            liveFriendPeers.add(rId);
            continue;
          }
          // If this request was already accepted/rejected/cancelled/removed at or after createdAt, purge stale Firestore doc
          const staleIn = isRequestStaleByResolution(viewerId, rId, reqCreatedIso);
          if (staleIn.stale) {
            void fsRestDeleteDoc(fbToken, `friend_requests/${rId}_${tId}`).catch(() => {});
            continue;
          }
          liveIncomingIds.add(rId);
          insertReq.run(rId, tId, reqCreatedIso);
        }

        for (const docItem of reqOutRes.docs) {
          const d = docItem.data || {};
          const rId = String(d.requesterId || '');
          const tId = String(d.targetId || '');
          if (!rId || !tId || rId === tId) continue;
          const reqCreatedIso = String(d.createdAt || nowIso);

          if ((friendsRes.ok && liveFriendPeers.has(tId)) || isFriend(rId, tId)) {
            // Pair is already friends (either in Firestore or SQLite): purge stale outgoing Firestore request
            void fsRestDeleteDoc(fbToken, `friend_requests/${rId}_${tId}`).catch(() => {});
            continue;
          }
          const staleOut = isRequestStaleByResolution(viewerId, tId, reqCreatedIso);
          if (staleOut.stale) {
            void fsRestDeleteDoc(fbToken, `friend_requests/${rId}_${tId}`).catch(() => {});
            continue;
          }
          liveOutgoingIds.add(tId);
          insertReq.run(rId, tId, reqCreatedIso);
        }

        // Only prune SQLite friend_requests that were ALREADY confirmed synced to Firestore (>12s old)
        // Never delete firestore_synced = 0 requests created by Passkey/2-Step users or when target lacked public_profiles!
        if (friendsRes.ok && reqInRes.ok && reqInRes.docs.length < 200) {
          const existingIn = db
            .prepare(
              "SELECT requester_id, created_at, firestore_synced FROM friend_requests WHERE target_id = ? AND status = 'pending'"
            )
            .all(viewerId) as { requester_id: string; created_at: string; firestore_synced?: number }[];
          const delIn = db.prepare('DELETE FROM friend_requests WHERE requester_id = ? AND target_id = ?');
          for (const row of existingIn) {
            if (liveFriendPeers.has(row.requester_id) || isFriend(viewerId, row.requester_id)) {
              delIn.run(row.requester_id, viewerId);
              continue;
            }
            if (!liveIncomingIds.has(row.requester_id) && Number(row.firestore_synced || 0) === 1) {
              const ageMs = now - (Date.parse(row.created_at) || 0);
              if (ageMs > 12_000) {
                delIn.run(row.requester_id, viewerId);
                recordFriendResolution(viewerId, row.requester_id, 'cancelled', nowIso);
              }
            }
          }
        }

        if (friendsRes.ok && reqOutRes.ok && reqOutRes.docs.length < 200) {
          const existingOut = db
            .prepare(
              "SELECT target_id, created_at, firestore_synced FROM friend_requests WHERE requester_id = ? AND status = 'pending'"
            )
            .all(viewerId) as { target_id: string; created_at: string; firestore_synced?: number }[];
          const delOut = db.prepare('DELETE FROM friend_requests WHERE requester_id = ? AND target_id = ?');
          const actorProf = getProfileCachedOrDb(viewerId);
          for (const row of existingOut) {
            if (liveFriendPeers.has(row.target_id) || isFriend(viewerId, row.target_id)) {
              delOut.run(viewerId, row.target_id);
              continue;
            }
            if (!liveOutgoingIds.has(row.target_id)) {
              if (Number(row.firestore_synced || 0) === 1) {
                const ageMs = now - (Date.parse(row.created_at) || 0);
                if (ageMs > 12_000) {
                  delOut.run(viewerId, row.target_id);
                  recordFriendResolution(viewerId, row.target_id, 'rejected', nowIso);
                }
              } else if (!isBlocked(viewerId, row.target_id) && !isTargetUserHidden(row.target_id)) {
                // Promote unsynced SQLite outgoing request to Firestore if target now has public_profiles
                const reqId = `${viewerId}_${row.target_id}`;
                const [existingReq, targetPub] = await Promise.all([
                  fsRestGetDocWithStatus(fbToken, `friend_requests/${reqId}`),
                  fsRestGetDocWithStatus(fbToken, `public_profiles/${row.target_id}`),
                ]);
                if (existingReq.ok && !existingReq.notFound) {
                  db.prepare('UPDATE friend_requests SET firestore_synced = 1 WHERE requester_id = ? AND target_id = ?').run(
                    viewerId,
                    row.target_id
                  );
                } else if (existingReq.notFound && targetPub.ok && !targetPub.notFound) {
                  const promoted = await fsRestSetOrPatchDoc(
                    fbToken,
                    `friend_requests/${reqId}`,
                    {
                      id: reqId,
                      requesterId: viewerId,
                      targetId: row.target_id,
                      status: 'pending',
                      requesterDisplayName: sanitizeFsOptionalStr(actorProf?.display_name, 80),
                      requesterUsername: sanitizeFsOptionalStr(actorProf?.username, 32),
                      requesterAvatarUrl: sanitizeFsOptionalStr(actorProf?.avatar_url, 1024, true),
                    },
                    { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
                  ).catch(() => false);
                  if (promoted) {
                    db.prepare('UPDATE friend_requests SET firestore_synced = 1 WHERE requester_id = ? AND target_id = ?').run(
                      viewerId,
                      row.target_id
                    );
                  }
                }
              }
            }
          }
        }
        if (friendsRes.ok) {
          userFriendsHydrateAt.set(viewerId, Date.now());
        }
      } finally {
        inFlightUserFriendsHydrate.delete(viewerId);
      }
    })();
    inFlightUserFriendsHydrate.set(viewerId, existingJob);
  }
  await Promise.allSettled([existingJob]);
  return true;
}

async function ensureFriendConfirmedFromFirestore(
  fbToken: string | null | undefined,
  userA: string,
  userB: string
): Promise<boolean> {
  if (!userA || !userB || userA === userB) return false;
  if (isFriend(userA, userB)) return true;
  if (!fbToken || fbToken.split('.').length !== 3) return false;

  const pairId = getFriendDocId(userA, userB);
  const res = await fsRestGetDocWithStatus(fbToken, `friends/${pairId}`);
  if (res.ok && !res.notFound && res.data) {
    const [a, b] = getFriendPair(userA, userB);
    const nowIso = new Date().toISOString();
    const createdAtIso = String(res.data.createdAt || nowIso);
    db.prepare(
      'INSERT OR IGNORE INTO friendships (user_a, user_b, created_by, created_at, firestore_synced) VALUES (?, ?, ?, ?, 1)'
    ).run(a, b, String(res.data.createdBy || a), createdAtIso);
    db.prepare('UPDATE friendships SET firestore_synced = 1 WHERE user_a = ? AND user_b = ?').run(a, b);
    db.prepare(
      'DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)'
    ).run(a, b, b, a);
    recordFriendResolution(a, b, 'accepted', createdAtIso);
    recordFriendResolution(b, a, 'accepted', createdAtIso);
    userFriendsHydrateAt.delete(userA);
    userFriendsHydrateAt.delete(userB);
    return true;
  }
  return false;
}

function sanitizeFsOptionalStr(val: any, maxLen: number, rejectOverMax = false): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) return rejectOverMax ? null : trimmed.slice(0, maxLen);
  return trimmed;
}

async function syncAcceptedFriendToFirestore(
  fbToken: string | null | undefined,
  authUserId: string,
  peerUserId: string
): Promise<boolean> {
  if (!fbToken || fbToken.split('.').length !== 3) return false;
  const [a, b] = getFriendPair(authUserId, peerUserId);
  const pairId = `${a}_${b}`;

  // Check if client already created the friendship doc (avoids bogus update-denied error)
  const existing = await fsRestGetDocWithStatus(fbToken, `friends/${pairId}`);
  let friendReady = Boolean(existing.ok && !existing.notFound && existing.data);

  if (!friendReady) {
    // Firestore rules require the incoming friend_requests/{peer}_{auth} doc to exist before creating friends/{pairId}
    const incomingReq = await fsRestGetDocWithStatus(fbToken, `friend_requests/${peerUserId}_${authUserId}`);
    if (incomingReq.ok && !incomingReq.notFound && incomingReq.data) {
      // MUST create friends/{pairId} BEFORE deleting friend_requests so Firestore rules pass
      friendReady = await fsRestSetOrPatchDoc(
        fbToken,
        `friends/${pairId}`,
        { id: pairId, userA: a, userB: b, userIds: [a, b], createdBy: authUserId },
        { serverTimestampKeys: ['createdAt'], createOnly: true }
      );
    }
  }

  if (friendReady) {
    try {
      db.prepare('UPDATE friendships SET firestore_synced = 1 WHERE user_a = ? AND user_b = ?').run(a, b);
    } catch {}
    await Promise.all([
      fsRestDeleteDoc(fbToken, `friend_requests/${peerUserId}_${authUserId}`).catch(() => {}),
      fsRestDeleteDoc(fbToken, `friend_requests/${authUserId}_${peerUserId}`).catch(() => {}),
    ]);
  }
  return friendReady;
}

function ensureDirectFriendConversationInSqlite(userA: string, userB: string, actorId: string) {
  const convId = getDeterministicDirectConvId(userA, userB);
  const nowIso = new Date().toISOString();

  db.prepare(
    'INSERT OR IGNORE INTO conversations (id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(convId, 'direct', null, nowIso, nowIso);
  db.prepare(
    'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
  ).run(convId, userA, 'member', nowIso);
  db.prepare(
    'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
  ).run(convId, userB, 'member', nowIso);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso, convId);

  const existingMsgCount = db
    .prepare('SELECT COUNT(1) AS cnt FROM messages WHERE conversation_id = ?')
    .get(convId) as { cnt: number } | undefined;

  if (!existingMsgCount || Number(existingMsgCount.cnt) === 0) {
    const msgId = `sys_fr_${convId.slice(0, 18)}_${Date.now()}`;
    db.prepare(
      `INSERT OR IGNORE INTO messages (
         id, conversation_id, sender_id, content, media_type, is_read, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'system', 1, ?, ?)`
    ).run(msgId, convId, actorId, 'You are now friends! Say hi 👋', nowIso, nowIso);
  }

  return convId;
}

app.post('/api/relations/user-overview', requireAuth, async (req, res) => {
  try {
    const viewerId = String((req as any).authUserId || '').trim();
    const { userId, username } = req.body || {};

    let targetId = viewerId;
    if (userId && typeof userId === 'string') {
      targetId = userId.trim();
    } else if (username && typeof username === 'string') {
      const p = getProfileByUsername(username);
      if (p) targetId = p.id;
    }

    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    await hydrateBlocksFromFirestoreIfNeeded(fbToken, viewerId);
    const viewerRow = (req as any).authUserRow || findUserById(viewerId);
    const viewerIsMod = resolveEffectiveAdminRole(viewerRow) !== 'none' || viewerRow?.role === 'admin' || viewerRow?.role === 'moderator';

    if (targetId && viewerId !== targetId && !viewerIsMod && isTargetUserHidden(targetId)) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (targetId && viewerId !== targetId && isBlocked(viewerId, targetId)) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Never leak another user's block lists; only return them for the authenticated owner
    const canSeeBlocks = targetId === viewerId || viewerIsMod;
    const blockedByMeRows = canSeeBlocks
      ? (db
          .prepare('SELECT blocked_id FROM blocked_users WHERE blocker_id = ?')
          .all(targetId) as { blocked_id: string }[])
      : [];
    const blockedByThemRows = canSeeBlocks
      ? (db
          .prepare('SELECT blocker_id FROM blocked_users WHERE blocked_id = ?')
          .all(targetId) as { blocker_id: string }[])
      : [];

    return res.json({
      following: [],
      followers: [],
      followingCount: 0,
      followersCount: 0,
      followingProfiles: [],
      followerProfiles: [],
      blockedByMe: blockedByMeRows.map((r) => r.blocked_id),
      blockedByThem: blockedByThemRows.map((r) => r.blocker_id),
      isPrivateRestricted: false,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve user overview' });
  }
});

async function handleGetBlockedList(req: express.Request, res: express.Response) {
  try {
    const authUserId = (req as any).authUserId as string;
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    await hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId);
    const requestedIds = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : null;

    const rows = db
      .prepare('SELECT blocked_id, created_at FROM blocked_users WHERE blocker_id = ? ORDER BY created_at DESC')
      .all(authUserId) as { blocked_id: string; created_at: string }[];

    const blockedIdsSet = new Set(rows.map((r) => r.blocked_id));
    const filteredRows =
      requestedIds && requestedIds.length > 0
        ? rows.filter((r) => requestedIds.includes(r.blocked_id))
        : rows;

    const blockedUsers = filteredRows
      .map((r) => {
        const rawRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(r.blocked_id) as unknown as DbProfileRow | undefined;
        const safeProf = formatProfile(rawRow, { viewerCanSeeFull: false });
        return safeProf ? { ...safeProf, blocked_at: r.created_at } : null;
      })
      .filter(Boolean);

    return res.json({
      blockedUsers,
      blockedIds: Array.from(blockedIdsSet),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch blocked users' });
  }
}

app.get('/api/blocks', requireAuth, handleGetBlockedList);
app.post('/api/relations/blocked-profiles', requireAuth, handleGetBlockedList);

app.get('/api/relations/all-counts', requireAuth, (_req, res) => {
  return res.json({ counts: {}, totalDbFollows: 0 });
});

app.post('/api/relations/status', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { targetUserId } = req.body || {};
    if (!targetUserId || typeof targetUserId !== 'string') {
      return res.status(400).json({ error: 'targetUserId is required' });
    }

    if (isTargetUserHidden(targetUserId) || isTargetUserHidden(userId)) {
      return res.json({
        isBlockedByMe: false,
        isBlockedByThem: false,
        isBlocked: false,
      });
    }

    const explicitFbToken = (req as any).firebaseAuthToken as string | undefined;
    const cachedFb = getCachedUserFirebaseToken(userId);
    const fbToken = explicitFbToken || (cachedFb && cachedFb.uid === userId ? cachedFb.idToken : undefined);
    const snapshotHeader = typeof req.headers['x-social-snapshot'] === 'string' ? req.headers['x-social-snapshot'] : '';
    if (snapshotHeader) {
      hydrateSocialSnapshotFromToken(snapshotHeader, userId);
    }
    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, userId),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, userId),
    ]);

    const isBlockedByMe = Boolean(
      db.prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').get(userId, targetUserId)
    );
    const isBlockedByThem = Boolean(
      db.prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').get(targetUserId, userId)
    );
    const blocked = isBlockedByMe || isBlockedByThem;
    const friended = !blocked && isFriend(userId, targetUserId);
    const sentReq = !blocked && !friended && hasPendingFriendRequest(userId, targetUserId);
    const receivedReq = !blocked && !friended && hasPendingFriendRequest(targetUserId, userId);

    return res.json({
      isPrivate: true,
      isBlockedByMe,
      isBlockedByThem,
      isBlocked: blocked,
      isFriend: friended,
      hasSentFriendRequest: sentReq,
      hasReceivedFriendRequest: receivedReq,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve relation status' });
  }
});

app.post('/api/relations/sync', requireAuth, (_req, res) => {
  return res.json({ success: true });
});

app.post('/api/relations/follow', requireAuth, (_req, res) => {
  return res.status(410).json({ error: 'Follow system has been removed.' });
});

app.delete('/api/relations/follow-request/:targetId', requireAuth, (_req, res) => {
  return res.status(410).json({ error: 'Follow system has been removed.' });
});

app.get('/api/relations/follow-requests', requireAuth, (_req, res) => {
  return res.json({ incoming: [], outgoingIds: [] });
});

app.post('/api/relations/follow-requests/:requesterId/respond', requireAuth, (_req, res) => {
  return res.status(410).json({ error: 'Follow system has been removed.' });
});

app.post('/api/relations/unfollow', requireAuth, (_req, res) => {
  return res.status(410).json({ error: 'Follow system has been removed.' });
});

// ====================================================================
// FRIENDS SYSTEM ENDPOINTS (Private — Never exposes friend counts!)
// ====================================================================

function resolveEffectiveFbToken(req: express.Request, authUserId: string): string | undefined {
  const explicitFbToken = (req as any).firebaseAuthToken as string | undefined;
  if (explicitFbToken && explicitFbToken.split('.').length === 3) {
    return explicitFbToken;
  }
  const rawHeaderFb = req.headers['x-firebase-token'];
  const headerFb = typeof rawHeaderFb === 'string' ? rawHeaderFb.trim() : '';
  if (headerFb && headerFb.split('.').length === 3) {
    return headerFb;
  }
  const cached = getCachedUserFirebaseToken(authUserId);
  if (cached && cached.uid === authUserId && cached.idToken.split('.').length === 3) {
    return cached.idToken;
  }
  return undefined;
}

function resolveHeaderOrCachedFbToken(req: express.Request, userId?: string): string | undefined {
  if (userId) {
    const resolved = resolveEffectiveFbToken(req, userId);
    if (resolved) return resolved;
  }
  const rawHeaderFb = req.headers['x-firebase-token'];
  const headerFb = typeof rawHeaderFb === 'string' ? rawHeaderFb.trim() : '';
  if (headerFb && headerFb.split('.').length === 3) return headerFb;
  const bearer = extractBearerToken(req);
  if (bearer && bearer.split('.').length === 3) return bearer;
  return undefined;
}

function buildFallbackPeerProfile(peerId: string, createdAtIso?: string) {
  const hint = getSnapshotPeerHint(peerId);
  const nowIso = createdAtIso || new Date().toISOString();
  return {
    id: peerId,
    username: hint?.username || 'user',
    display_name: hint?.display_name || hint?.username || 'LiveConnect User',
    avatar_url: hint?.avatar_url ?? null,
    bio: null,
    is_private: true,
    is_online: false,
    is_verified: false,
    last_seen: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

function buildFriendRequestsSnapshotPayload(authUserId: string) {
  const incomingRows = db
    .prepare(
      "SELECT requester_id, target_id, status, created_at FROM friend_requests WHERE target_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 200"
    )
    .all(authUserId) as { requester_id: string; target_id: string; status: string; created_at: string }[];

  const incoming = incomingRows
    .filter((r) => !isBlocked(authUserId, r.requester_id) && !isFriend(authUserId, r.requester_id) && !isTargetUserHidden(r.requester_id))
    .map((r) => {
      const prof = getProfileCachedOrDb(r.requester_id) || buildFallbackPeerProfile(r.requester_id, r.created_at);
      return {
        id: `${r.requester_id}_${r.target_id}`,
        requesterId: r.requester_id,
        targetId: r.target_id,
        status: 'pending' as const,
        createdAt: r.created_at,
        profile: prof,
      };
    });

  const outgoingRows = db
    .prepare(
      "SELECT target_id FROM friend_requests WHERE requester_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 200"
    )
    .all(authUserId) as { target_id: string }[];
  const outgoingIds = outgoingRows
    .map((r) => r.target_id)
    .filter((tid) => !isBlocked(authUserId, tid) && !isFriend(authUserId, tid) && !isTargetUserHidden(tid));

  const friendRows = db
    .prepare('SELECT user_a, user_b FROM friendships WHERE user_a = ? OR user_b = ?')
    .all(authUserId, authUserId) as { user_a: string; user_b: string }[];
  const friendIds = Array.from(
    new Set(
      friendRows
        .map((r) => (r.user_a === authUserId ? r.user_b : r.user_a))
        .filter((fid) => fid && fid !== authUserId && !isBlocked(authUserId, fid) && !isTargetUserHidden(fid))
    )
  );

  return {
    incoming,
    outgoingIds,
    friendIds,
    serverBootId: SERVER_BOOT_ID,
    socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
  };
}

app.post('/api/friends/sync-snapshot', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    const snapshotToken = typeof req.body?.snapshot === 'string' ? req.body.snapshot : '';
    const force = Boolean(req.body?.force);

    if (snapshotToken) {
      hydrateSocialSnapshotFromToken(snapshotToken, authUserId);
    }

    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId, force),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId, force),
    ]);

    return res.json(buildFriendRequestsSnapshotPayload(authUserId));
  } catch {
    return res.status(500).json({ error: 'Failed to sync social snapshot' });
  }
});

app.get('/api/friends/requests', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    const force = req.query?.force === '1' || req.query?.force === 'true';
    const snapshotHeader = typeof req.headers['x-social-snapshot'] === 'string' ? req.headers['x-social-snapshot'] : '';
    if (snapshotHeader) {
      hydrateSocialSnapshotFromToken(snapshotHeader, authUserId);
    }

    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId, force),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId, force),
    ]);

    return res.json(buildFriendRequestsSnapshotPayload(authUserId));
  } catch {
    return res.status(500).json({ error: 'Failed to load friend requests' });
  }
});

app.get('/api/friends/list', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId),
    ]);

    const friendRows = db
      .prepare('SELECT user_a, user_b, created_at FROM friendships WHERE user_a = ? OR user_b = ? ORDER BY created_at DESC')
      .all(authUserId, authUserId) as { user_a: string; user_b: string; created_at: string }[];

    const createdAtMap = new Map<string, string>();
    const peerIds = Array.from(
      new Set(
        friendRows
          .map((r) => {
            const fid = r.user_a === authUserId ? r.user_b : r.user_a;
            if (fid && !createdAtMap.has(fid)) {
              createdAtMap.set(fid, r.created_at);
            }
            return fid;
          })
          .filter((fid) => fid && fid !== authUserId && !isBlocked(authUserId, fid) && !isTargetUserHidden(fid))
      )
    );

    const profiles: any[] = [];
    for (const fid of peerIds) {
      let prof = getProfileCachedOrDb(fid);
      if (!prof && fbToken && fbToken.split('.').length === 3) {
        const fsPub = await fsRestGetDoc(fbToken, `public_profiles/${fid}`).catch(() => null);
        if (fsPub) {
          prof = {
            id: fid,
            username: String(fsPub.username || 'user'),
            display_name: String(fsPub.displayName || fsPub.display_name || fsPub.username || 'User'),
            avatar_url: fsPub.avatarUrl || fsPub.avatar_url || null,
            bio: fsPub.bio || null,
            is_online: Boolean(fsPub.isOnline || fsPub.is_online),
            is_verified: Boolean(fsPub.isVerified || fsPub.is_verified),
            last_seen: fsPub.lastSeen || fsPub.last_seen || new Date().toISOString(),
            created_at: fsPub.createdAt || fsPub.created_at || new Date().toISOString(),
            updated_at: fsPub.updatedAt || fsPub.updated_at || new Date().toISOString(),
          };
        }
      }
      if (!prof) {
        prof = buildFallbackPeerProfile(fid, createdAtMap.get(fid));
      }
      profiles.push(prof);
    }

    profiles.sort((a, b) => {
      if (Boolean(a.is_online) !== Boolean(b.is_online)) {
        return a.is_online ? -1 : 1;
      }
      return String(a.display_name || a.username || '').localeCompare(
        String(b.display_name || b.username || ''),
        undefined,
        { sensitivity: 'base' }
      );
    });

    return res.json({
      friends: profiles,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to load friends list' });
  }
});

app.post('/api/friends/request', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const targetUserId = String(req.body?.targetUserId || '').trim();
    const clientFirestoreSynced = req.body?.firestoreSynced === true ? 1 : 0;
    if (!targetUserId) {
      return res.status(400).json({ error: 'targetUserId is required' });
    }
    if (authUserId === targetUserId) {
      return res.status(400).json({ error: 'You cannot add yourself as a friend' });
    }
    if (isTargetUserHidden(targetUserId)) {
      return res.status(404).json({ error: 'User not found' });
    }
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId),
    ]);
    if (isBlocked(authUserId, targetUserId)) {
      return res.status(403).json({ error: 'Cannot send friend request to this user' });
    }
    if (isFriend(authUserId, targetUserId) || (fbToken && (await ensureFriendConfirmedFromFirestore(fbToken, authUserId, targetUserId)))) {
      const convId = ensureDirectFriendConversationInSqlite(authUserId, targetUserId, authUserId);
      return res.json({
        success: true,
        isFriend: true,
        requested: false,
        conversationId: convId,
        serverBootId: SERVER_BOOT_ID,
        socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
      });
    }

    const nowIso = new Date().toISOString();
    const reverseFsReq = fbToken && !hasPendingFriendRequest(targetUserId, authUserId)
      ? await fsRestGetDocWithStatus(fbToken, `friend_requests/${targetUserId}_${authUserId}`)
      : null;
    const hasReverseReq = hasPendingFriendRequest(targetUserId, authUserId) || Boolean(reverseFsReq?.ok && !reverseFsReq.notFound && reverseFsReq.data);

    // If they already sent us a request, accept immediately to become friends + auto-create chat!
    if (hasReverseReq) {
      const [a, b] = getFriendPair(authUserId, targetUserId);
      db.prepare(
        'INSERT OR IGNORE INTO friendships (user_a, user_b, created_by, created_at, firestore_synced) VALUES (?, ?, ?, ?, 0)'
      ).run(a, b, authUserId, nowIso);
      db.prepare('DELETE FROM friend_requests WHERE requester_id = ? AND target_id = ?').run(targetUserId, authUserId);
      db.prepare('DELETE FROM friend_requests WHERE requester_id = ? AND target_id = ?').run(authUserId, targetUserId);
      recordFriendResolution(authUserId, targetUserId, 'accepted', nowIso);
      recordFriendResolution(targetUserId, authUserId, 'accepted', nowIso);
      userFriendsHydrateAt.delete(authUserId);
      userFriendsHydrateAt.delete(targetUserId);
      const convId = ensureDirectFriendConversationInSqlite(authUserId, targetUserId, authUserId);
      const actorProf = getProfileCachedOrDb(authUserId);
      addNotification(
        targetUserId,
        authUserId,
        'friend_accepted',
        'Friend Request Accepted',
        `${actorProf?.display_name || actorProf?.username || 'Someone'} accepted your friend request! You can now chat and call.`,
        authUserId,
        actorProf
      );
      if (fbToken) {
        await syncAcceptedFriendToFirestore(fbToken, authUserId, targetUserId).catch(() => {});
      }
      return res.json({
        success: true,
        isFriend: true,
        requested: false,
        accepted: true,
        conversationId: convId,
        serverBootId: SERVER_BOOT_ID,
        socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
      });
    }

    clearFriendResolution(authUserId, targetUserId);
    clearFriendResolution(targetUserId, authUserId);

    db.prepare(
      `INSERT INTO friend_requests (requester_id, target_id, status, created_at, firestore_synced)
       VALUES (?, ?, 'pending', ?, ?)
       ON CONFLICT(requester_id, target_id) DO UPDATE SET
         status = 'pending',
         created_at = excluded.created_at,
         firestore_synced = MAX(friend_requests.firestore_synced, excluded.firestore_synced)`
    ).run(authUserId, targetUserId, nowIso, clientFirestoreSynced);
    userFriendsHydrateAt.delete(authUserId);
    userFriendsHydrateAt.delete(targetUserId);

    const actorProf = getProfileCachedOrDb(authUserId);
    addNotification(
      targetUserId,
      authUserId,
      'friend_request',
      'New Friend Request',
      `${actorProf?.display_name || actorProf?.username || 'Someone'} sent you a friend request.`,
      authUserId,
      actorProf
    );

    if (fbToken && !clientFirestoreSynced) {
      const reqId = `${authUserId}_${targetUserId}`;
      void (async () => {
        const [existingReq, targetPub] = await Promise.all([
          fsRestGetDocWithStatus(fbToken, `friend_requests/${reqId}`),
          fsRestGetDocWithStatus(fbToken, `public_profiles/${targetUserId}`),
        ]);
        if (existingReq.ok && !existingReq.notFound) {
          db.prepare('UPDATE friend_requests SET firestore_synced = 1 WHERE requester_id = ? AND target_id = ?').run(
            authUserId,
            targetUserId
          );
          return;
        }
        // Only write to Firestore when we are sure target public_profile exists and doc does not exist
        if (existingReq.notFound && targetPub.ok && !targetPub.notFound) {
          const ok = await fsRestSetOrPatchDoc(
            fbToken,
            `friend_requests/${reqId}`,
            {
              id: reqId,
              requesterId: authUserId,
              targetId: targetUserId,
              status: 'pending',
              requesterDisplayName: sanitizeFsOptionalStr(actorProf?.display_name, 80),
              requesterUsername: sanitizeFsOptionalStr(actorProf?.username, 32),
              requesterAvatarUrl: sanitizeFsOptionalStr(actorProf?.avatar_url, 1024, true),
            },
            { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
          );
          if (ok) {
            db.prepare('UPDATE friend_requests SET firestore_synced = 1 WHERE requester_id = ? AND target_id = ?').run(
              authUserId,
              targetUserId
            );
          }
        }
      })().catch(() => {});
    }

    return res.json({
      success: true,
      isFriend: false,
      requested: true,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to send friend request' });
  }
});

app.delete('/api/friends/request/:targetId', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const targetId = String(req.params.targetId || '').trim();
    if (!targetId) return res.status(400).json({ error: 'targetId is required' });
    const nowIso = new Date().toISOString();
    db.prepare('DELETE FROM friend_requests WHERE requester_id = ? AND target_id = ?').run(authUserId, targetId);
    recordFriendResolution(authUserId, targetId, 'cancelled', nowIso);
    recordFriendResolution(targetId, authUserId, 'cancelled', nowIso);
    userFriendsHydrateAt.delete(authUserId);
    userFriendsHydrateAt.delete(targetId);
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken) {
      void fsRestDeleteDoc(fbToken, `friend_requests/${authUserId}_${targetId}`).catch(() => {});
    }
    return res.json({
      success: true,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to cancel friend request' });
  }
});

app.post('/api/friends/requests/:requesterId/respond', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const requesterId = String(req.params.requesterId || '').trim();
    const action = req.body?.action === 'reject' ? 'reject' : 'accept';
    if (!requesterId || requesterId === authUserId) {
      return res.status(400).json({ error: 'Valid requesterId is required' });
    }
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    const nowIso = new Date().toISOString();

    if (action === 'reject') {
      db.prepare('DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)').run(
        requesterId,
        authUserId,
        authUserId,
        requesterId
      );
      recordFriendResolution(authUserId, requesterId, 'rejected', nowIso);
      recordFriendResolution(requesterId, authUserId, 'rejected', nowIso);
      userFriendsHydrateAt.delete(authUserId);
      userFriendsHydrateAt.delete(requesterId);
      if (fbToken) {
        void fsRestDeleteDoc(fbToken, `friend_requests/${requesterId}_${authUserId}`).catch(() => {});
        void fsRestDeleteDoc(fbToken, `friend_requests/${authUserId}_${requesterId}`).catch(() => {});
      }
      return res.json({
        success: true,
        isFriend: false,
        conversationId: null,
        serverBootId: SERVER_BOOT_ID,
        socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
      });
    }

    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId),
    ]);
    if (isBlocked(authUserId, requesterId)) {
      return res.status(403).json({ error: 'Cannot accept request from blocked user' });
    }

    const [a, b] = getFriendPair(authUserId, requesterId);
    db.prepare(
      'INSERT OR IGNORE INTO friendships (user_a, user_b, created_by, created_at, firestore_synced) VALUES (?, ?, ?, ?, 0)'
    ).run(a, b, authUserId, nowIso);
    db.prepare('DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)').run(
      requesterId,
      authUserId,
      authUserId,
      requesterId
    );
    recordFriendResolution(authUserId, requesterId, 'accepted', nowIso);
    recordFriendResolution(requesterId, authUserId, 'accepted', nowIso);
    userFriendsHydrateAt.delete(authUserId);
    userFriendsHydrateAt.delete(requesterId);

    const convId = ensureDirectFriendConversationInSqlite(authUserId, requesterId, authUserId);
    const actorProf = getProfileCachedOrDb(authUserId);
    addNotification(
      requesterId,
      authUserId,
      'friend_accepted',
      'Friend Request Accepted',
      `${actorProf?.display_name || actorProf?.username || 'Someone'} accepted your friend request! You can now chat and call.`,
      authUserId,
      actorProf
    );

    if (fbToken) {
      await syncAcceptedFriendToFirestore(fbToken, authUserId, requesterId).catch(() => {});
    }

    return res.json({
      success: true,
      isFriend: true,
      conversationId: convId,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to respond to friend request' });
  }
});

app.delete('/api/friends/:targetUserId', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const targetUserId = String(req.params.targetUserId || '').trim();
    if (!targetUserId) return res.status(400).json({ error: 'targetUserId is required' });
    const nowIso = new Date().toISOString();
    const [a, b] = getFriendPair(authUserId, targetUserId);
    db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(a, b);
    db.prepare('DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)').run(
      authUserId,
      targetUserId,
      targetUserId,
      authUserId
    );
    recordFriendResolution(authUserId, targetUserId, 'removed', nowIso);
    recordFriendResolution(targetUserId, authUserId, 'removed', nowIso);
    userFriendsHydrateAt.delete(authUserId);
    userFriendsHydrateAt.delete(targetUserId);
    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken) {
      void fsRestDeleteDoc(fbToken, `friends/${a}_${b}`).catch(() => {});
      void fsRestDeleteDoc(fbToken, `friend_requests/${authUserId}_${targetUserId}`).catch(() => {});
      void fsRestDeleteDoc(fbToken, `friend_requests/${targetUserId}_${authUserId}`).catch(() => {});
    }
    return res.json({
      success: true,
      isFriend: false,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to remove friend' });
  }
});

function handleBlockUser(req: express.Request, res: express.Response) {
  try {
    const authUserId = (req as any).authUserId as string;
    const requestedUserId = req.body?.userId ? String(req.body.userId) : authUserId;
    if (requestedUserId !== authUserId) {
      return res.status(403).json({ error: 'Cannot block users on behalf of another account' });
    }

    const targetUserId = String(req.body?.targetUserId || req.body?.blockedId || '').trim();
    if (!targetUserId) {
      return res.status(400).json({ error: 'targetUserId is required' });
    }
    if (authUserId === targetUserId) {
      return res.status(400).json({ error: 'You cannot block yourself' });
    }

    const nowIso = new Date().toISOString();
    // Idempotent insert: composite primary key (blocker_id, blocked_id) prevents duplicates
    db.prepare(
      'INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)'
    ).run(authUserId, targetUserId, nowIso);

    // Blocking immediately removes friendship and pending friend requests in both directions
    const [fa, fb] = getFriendPair(authUserId, targetUserId);
    db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(fa, fb);
    db.prepare(
      'DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)'
    ).run(authUserId, targetUserId, targetUserId, authUserId);
    recordFriendResolution(authUserId, targetUserId, 'removed', nowIso);
    recordFriendResolution(targetUserId, authUserId, 'removed', nowIso);
    userFriendsHydrateAt.delete(authUserId);
    userFriendsHydrateAt.delete(targetUserId);

    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken) {
      const blockDocId = `${authUserId}_${targetUserId}`;
      void (async () => {
        const [existingBlock, targetPub] = await Promise.all([
          fsRestGetDocWithStatus(fbToken, `blocks/${blockDocId}`),
          fsRestGetDocWithStatus(fbToken, `public_profiles/${targetUserId}`),
        ]);
        if (!(existingBlock.ok && !existingBlock.notFound) && targetPub.ok && !targetPub.notFound) {
          await fsRestSetOrPatchDoc(
            fbToken,
            `blocks/${blockDocId}`,
            { id: blockDocId, blockerId: authUserId, blockedId: targetUserId },
            { serverTimestampKeys: ['createdAt'], createOnly: true }
          );
        }
      })().catch(() => {});
      void fsRestDeleteDoc(fbToken, `friends/${fa}_${fb}`).catch(() => {});
      void fsRestDeleteDoc(fbToken, `friend_requests/${authUserId}_${targetUserId}`).catch(() => {});
      void fsRestDeleteDoc(fbToken, `friend_requests/${targetUserId}_${authUserId}`).catch(() => {});
    }

    // Note: Blocked user receives ZERO notifications or emails about the block.
    return res.json({
      success: true,
      isBlockedByMe: true,
      isBlocked: true,
      isFriend: false,
      serverBootId: SERVER_BOOT_ID,
      socialSnapshot: buildSignedSocialSnapshotToken(authUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to block user' });
  }
}

function handleUnblockUser(req: express.Request, res: express.Response) {
  try {
    const authUserId = (req as any).authUserId as string;
    const requestedUserId = req.body?.userId ? String(req.body.userId) : authUserId;
    if (requestedUserId !== authUserId) {
      return res.status(403).json({ error: 'Cannot unblock users on behalf of another account' });
    }

    const targetUserId = String(req.params?.targetUserId || req.body?.targetUserId || req.body?.blockedId || '').trim();
    if (!targetUserId) {
      return res.status(400).json({ error: 'targetUserId is required' });
    }

    db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').run(authUserId, targetUserId);
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    if (fbToken) {
      void fsRestDeleteDoc(fbToken, `blocks/${authUserId}_${targetUserId}`).catch(() => {});
    }
    return res.json({
      success: true,
      isBlockedByMe: false,
      isBlocked: isBlocked(authUserId, targetUserId),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to unblock user' });
  }
}

app.post('/api/blocks', requireAuth, blockRateLimiter, handleBlockUser);
app.delete('/api/blocks/:targetUserId', requireAuth, blockRateLimiter, handleUnblockUser);
app.post('/api/relations/block', requireAuth, blockRateLimiter, handleBlockUser);
app.post('/api/relations/unblock', requireAuth, blockRateLimiter, handleUnblockUser);

app.post('/api/relations/check-mutual', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    const { userA, userB } = req.body || {};
    const resolvedA = String(userA || authUserId).trim();
    const resolvedB = String(userB || '').trim();
    if (!resolvedA || !resolvedB) {
      return res.status(400).json({ error: 'userB is required' });
    }
    if (resolvedA !== authUserId && resolvedB !== authUserId) {
      return res.status(403).json({ error: 'You can only check your own relations.' });
    }
    await Promise.all([
      hydrateBlocksFromFirestoreIfNeeded(fbToken, authUserId),
      hydrateFriendsFromFirestoreIfNeeded(fbToken, authUserId),
    ]);
    const blocked = isBlocked(resolvedA, resolvedB);
    const friended = !blocked && resolvedA !== resolvedB && isFriend(resolvedA, resolvedB);
    return res.json({
      isMutual: friended,
      mutual: friended,
      isFriend: friended,
      blocked,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to check relation status' });
  }
});

// ====================================================================
// NOTIFICATIONS ENDPOINTS (SQLite Backed)
// ====================================================================
app.post('/api/notifications/list', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    let rows = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(userId) as any[];

    const notifFbToken = resolveHeaderOrCachedFbToken(req, String(userId));
    if (notifFbToken && (rows.length === 0 || !bootHydratedNotifications.has(String(userId)))) {
      bootHydratedNotifications.add(String(userId));
      const fsNotifs = await fsRestListAllCollection(notifFbToken, `users/${userId}/notifications`, 100).catch(() => []);
      const nowStr = new Date().toISOString();
      for (const n of fsNotifs) {
        const d = n.data || {};
        const notifType = String(d.type || 'message');
        const sanitized = sanitizeServerNotificationActor(notifType);
        const actorId = sanitized ? sanitized.actor_id : String(d.actorId || 'system');
        const actorJson = JSON.stringify(
          sanitized
            ? sanitized.actor
            : {
                id: d.actorId || 'system',
                display_name: d.actorDisplayName || 'LiveConnect',
                username: d.actorUsername || 'user',
                avatar_url: d.actorAvatarUrl || null,
              }
        );
        db.prepare(`
          INSERT OR IGNORE INTO notifications (
            id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          n.id,
          userId,
          actorId,
          notifType,
          String(d.title || 'Notification'),
          String(d.message || ''),
          d.referenceId || null,
          actorJson,
          d.isRead ? 1 : 0,
          String(d.createdAt || nowStr)
        );
      }
      if (fsNotifs.length > 0) {
        rows = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(userId) as any[];
      }
    }

    const notifications = rows
      .filter((r) => {
        if (isNonUserAdminNotificationType(r.type) || OFFICIAL_NOTIFICATION_TYPES.has(String(r.type || ''))) {
          return true;
        }
        if (r.actor_id && (isBlocked(userId, r.actor_id) || isTargetUserHidden(r.actor_id))) return false;
        return true;
      })
      .map((r) => {
        const sanitized = sanitizeServerNotificationActor(r.type);
        if (sanitized) {
          return {
            id: r.id,
            user_id: r.user_id,
            actor_id: sanitized.actor_id,
            type: r.type,
            title: r.title,
            message: r.message,
            reference_id: r.reference_id,
            is_read: Boolean(r.is_read),
            created_at: r.created_at,
            actor: sanitized.actor,
          };
        }
        let actor = null;
        if (r.actor_json) {
          try { actor = JSON.parse(r.actor_json); } catch {}
        }
        if (!actor && r.actor_id && !RESERVED_SYSTEM_ACTOR_IDS.has(String(r.actor_id))) {
          actor = getProfileCachedOrDb(r.actor_id);
        }
        return {
          id: r.id,
          user_id: r.user_id,
          actor_id: r.actor_id,
          type: r.type,
          title: r.title,
          message: r.message,
          reference_id: r.reference_id,
          is_read: Boolean(r.is_read),
          created_at: r.created_at,
          actor,
        };
      });

    const unreadCount = notifications.filter((n) => !n.is_read).length;
    return res.json({ notifications, unreadCount });
  } catch {
    return res.status(500).json({ error: 'Failed to load notifications' });
  }
});

app.post('/api/notifications/mark-read', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { notificationId } = req.body || {};
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (!notificationId) {
      return res.status(400).json({ error: 'notificationId is required' });
    }
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(notificationId, userId);

    const fbToken = resolveHeaderOrCachedFbToken(req, userId);
    if (fbToken) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${userId}/notifications/${notificationId}`,
        { isRead: true },
        { updateMask: ['isRead'] }
      ).catch(() => false);
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to mark notification as read' });
  }
});

app.post('/api/notifications/mark-all-read', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const unreadRows = db
      .prepare('SELECT id FROM notifications WHERE user_id = ? AND is_read = 0 LIMIT 100')
      .all(userId) as Array<{ id: string }>;
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(userId);

    const fbToken = resolveHeaderOrCachedFbToken(req, userId);
    if (fbToken && unreadRows.length > 0) {
      void Promise.all(
        unreadRows.map((r) =>
          fsRestSetOrPatchDoc(
            fbToken,
            `users/${userId}/notifications/${r.id}`,
            { isRead: true },
            { updateMask: ['isRead'] }
          ).catch(() => false)
        )
      );
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to mark all as read' });
  }
});

app.post('/api/notifications/delete', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { notificationId } = req.body || {};
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (!notificationId) {
      return res.status(400).json({ error: 'notificationId is required' });
    }
    db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(notificationId, userId);

    const fbToken = resolveHeaderOrCachedFbToken(req, userId);
    if (fbToken) {
      void fsRestDeleteDoc(fbToken, `users/${userId}/notifications/${notificationId}`).catch(() => false);
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to delete notification' });
  }
});

app.post('/api/notifications/create', requireAuth, (req, res) => {
  try {
    const actorId = String((req as any).authUserId || '').trim();
    if (!actorId) return res.status(401).json({ error: 'Authentication required' });

    const { userId, type, title, message, referenceId, actorMeta } = req.body || {};
    if (!userId || !type) {
      return res.status(400).json({ error: 'userId and type are required' });
    }
    const cleanType = String(type);
    if (
      isNonUserAdminNotificationType(cleanType) ||
      OFFICIAL_NOTIFICATION_TYPES.has(cleanType) ||
      cleanType === 'family_message_report' ||
      RESERVED_SYSTEM_ACTOR_IDS.has(actorId)
    ) {
      return res.status(403).json({ error: 'Forbidden notification type or sender' });
    }
    if (isBlocked(userId, actorId)) {
      return res.status(403).json({ error: 'Cannot notify a blocked user' });
    }
    if (type === 'message' && referenceId) {
      const muteState = getConvMemberMuteState(String(referenceId), String(userId));
      if (muteState.isMuted) {
        return res.json({ success: true, muted: true, notification: null });
      }
    }
    const actorToken = resolveHeaderOrCachedFbToken(req, actorId);
    const newNotif = addNotification(
      userId,
      actorId,
      type,
      title,
      message,
      referenceId,
      actorMeta,
      actorToken
    );
    return res.json({ success: true, notification: newNotif });
  } catch {
    return res.status(500).json({ error: 'Failed to create notification' });
  }
});

// ====================================================================
// CALL SIGNALING & CALL HISTORY ENDPOINTS (SQLite Backed)
// ====================================================================
const serverSignalsStore = new Map<string, any[]>();

function formatCallRow(row: any) {
  if (!row) return null;
  const caller = getProfileCachedOrDb(row.caller_id) || undefined;
  const callee = getProfileCachedOrDb(row.callee_id) || undefined;
  return {
    id: row.id,
    caller_id: row.caller_id,
    callee_id: row.callee_id,
    callerDeviceId: row.caller_device_id || undefined,
    calleeDeviceId: row.callee_device_id || undefined,
    call_type: row.call_type || 'audio',
    status: row.status,
    room_name: row.room_name || `room_${row.id}`,
    started_at: row.started_at || row.created_at,
    answered_at: row.answered_at || null,
    ended_at: row.ended_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    caller,
    callee,
  };
}

app.post('/api/calls/create', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { call } = req.body || {};
    if (!call || !call.id || !call.callee_id) {
      return res.status(400).json({ error: 'Valid call object with id and callee_id required' });
    }
    if (call.caller_id && String(call.caller_id).trim() !== authUserId) {
      return res.status(403).json({ error: 'caller_id must match the authenticated user.' });
    }
    const callerId = authUserId;
    const calleeId = String(call.callee_id).trim();
    if (callerId === calleeId) {
      return res.status(400).json({ error: 'Cannot call yourself.' });
    }

    if (isTargetUserHidden(callerId) || isTargetUserHidden(calleeId)) {
      return res.status(403).json({ error: 'Account unavailable for calls' });
    }

    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    if (fbToken) {
      await Promise.all([
        hydrateBlocksFromFirestoreIfNeeded(fbToken, callerId),
        hydrateFriendsFromFirestoreIfNeeded(fbToken, callerId),
      ]);
    }

    if (isBlocked(callerId, calleeId)) {
      return res.status(403).json({ error: 'Cannot call blocked user' });
    }

    let friended = isFriend(callerId, calleeId);
    if (!friended && fbToken) {
      friended = await ensureFriendConfirmedFromFirestore(fbToken, callerId, calleeId);
    }
    if (!friended) {
      return res.status(403).json({ error: 'Add each other as friends to start calling.' });
    }

    const nowIso = new Date().toISOString();
    const roomName = call.room_name || `room_${callerId.slice(0, 6)}_${Date.now()}`;

    db.prepare(`
      INSERT OR REPLACE INTO calls (
        id, caller_id, callee_id, call_type, status, room_name,
        caller_device_id, callee_device_id, started_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'calling', ?, ?, ?, ?, ?, ?)
    `).run(
      call.id,
      callerId,
      calleeId,
      call.call_type === 'video' ? 'video' : 'audio',
      roomName,
      call.callerDeviceId || null,
      call.calleeDeviceId || null,
      nowIso,
      nowIso,
      nowIso
    );

    const callerObj = getProfileCachedOrDb(callerId) || {
      id: callerId,
      username: 'Caller',
      display_name: 'Caller',
      avatar_url: null,
    };

    const newCall = formatCallRow(db.prepare('SELECT * FROM calls WHERE id = ?').get(call.id));
    recordActivityEvent({
      eventType: 'call_created',
      userId: callerId,
      callType: call.call_type === 'video' ? 'video' : 'audio',
    });

    const callerName = callerObj?.display_name || callerObj?.username || 'Someone';
    addNotification(
      calleeId,
      callerId,
      call.call_type === 'video' ? 'call_video' : 'call_audio',
      `Incoming ${call.call_type === 'video' ? 'Video' : 'Voice'} Call`,
      `${callerName} is calling you...`,
      call.id,
      callerObj,
      fbToken || resolveHeaderOrCachedFbToken(req, callerId)
    );

    const effectiveCallerToken = fbToken || resolveHeaderOrCachedFbToken(req, callerId);
    if (effectiveCallerToken) {
      const calleeProf = getProfileCachedOrDb(calleeId);
      void fsRestSetOrPatchDoc(
        effectiveCallerToken,
        `calls/${call.id}`,
        {
          id: call.id,
          callerId,
          calleeId,
          ...(call.callerDeviceId ? { callerDeviceId: String(call.callerDeviceId).slice(0, 128) } : {}),
          ...(callerObj?.display_name ? { callerDisplayName: String(callerObj.display_name).slice(0, 80) } : {}),
          ...(callerObj?.username ? { callerUsername: String(callerObj.username).slice(0, 32) } : {}),
          ...(callerObj?.avatar_url ? { callerAvatarUrl: String(callerObj.avatar_url).slice(0, 1024) } : {}),
          ...(calleeProf?.display_name ? { calleeDisplayName: String(calleeProf.display_name).slice(0, 80) } : {}),
          ...(calleeProf?.username ? { calleeUsername: String(calleeProf.username).slice(0, 32) } : {}),
          ...(calleeProf?.avatar_url ? { calleeAvatarUrl: String(calleeProf.avatar_url).slice(0, 1024) } : {}),
          callType: call.call_type === 'video' ? 'video' : 'audio',
          status: 'calling',
          roomName,
        },
        { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
      ).catch(() => false);
    }

    return res.json({ success: true, call: newCall });
  } catch {
    return res.status(500).json({ error: 'Failed to dispatch call' });
  }
});

app.post('/api/calls/incoming', requireAuth, (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { deviceId } = req.body || {};

    const ninetySecondsAgo = new Date(Date.now() - 90000).toISOString();
    const rows = db
      .prepare(
        `SELECT * FROM calls
         WHERE callee_id = ? AND status IN ('calling', 'ringing') AND created_at >= ?
         ORDER BY created_at DESC LIMIT 5`
      )
      .all(userId, ninetySecondsAgo) as any[];

    const pendingCalls = rows
      .filter((r) => !isBlocked(userId, r.caller_id) && !isTargetUserHidden(r.caller_id))
      .filter((r) => !(deviceId && r.caller_device_id && r.caller_device_id === deviceId))
      .map(formatCallRow);

    return res.json({ calls: pendingCalls });
  } catch {
    return res.status(500).json({ error: 'Failed to check incoming calls' });
  }
});

app.post('/api/calls/status', requireAuth, (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { callId } = req.body || {};
    if (!callId) return res.status(400).json({ error: 'callId is required' });

    const row = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId) as any;
    if (!row) {
      return res.json({ exists: false, status: 'unknown' });
    }
    if (row.caller_id !== authUserId && row.callee_id !== authUserId) {
      return res.status(403).json({ error: 'You do not have permission to view this call.' });
    }
    const call = formatCallRow(row);
    return res.json({ exists: true, status: row.status, call });
  } catch {
    return res.status(500).json({ error: 'Failed to check call status' });
  }
});

app.post('/api/calls/action', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { callId, action, calleeDeviceId } = req.body || {};
    if (!callId || !action) {
      return res.status(400).json({ error: 'callId and action are required' });
    }
    if (!['ring', 'accept', 'reject', 'cancel', 'end'].includes(String(action))) {
      return res.status(400).json({ error: 'Invalid call action' });
    }

    const nowIso = new Date().toISOString();
    let row = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId) as any;
    if (!row) {
      return res.status(404).json({ error: 'Call not found' });
    }
    if (row.caller_id !== userId && row.callee_id !== userId) {
      return res.status(403).json({ error: 'You do not have permission to modify this call.' });
    }
    const prevStatus = row?.status;

    {
      let nextStatus = row.status;
      let answeredAt = row.answered_at;
      let endedAt = row.ended_at;
      let nextCalleeDev = calleeDeviceId || row.callee_device_id;

      if (action === 'ring' && row.status === 'calling') {
        nextStatus = 'ringing';
      } else if (action === 'accept') {
        nextStatus = 'accepted';
        answeredAt = nowIso;
      } else if (action === 'reject') {
        nextStatus = 'rejected';
        endedAt = nowIso;
      } else if (action === 'cancel') {
        nextStatus = 'cancelled';
        endedAt = nowIso;
      } else if (action === 'end') {
        nextStatus = 'ended';
        endedAt = nowIso;
      }

      db.prepare(
        'UPDATE calls SET status = ?, callee_device_id = ?, answered_at = ?, ended_at = ?, updated_at = ? WHERE id = ?'
      ).run(nextStatus, nextCalleeDev, answeredAt, endedAt, nowIso, callId);
      row = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId);
    }

    const call = formatCallRow(row)!;

    const fbToken = resolveHeaderOrCachedFbToken(req, userId);
    const isPrevTerminal = ['ended', 'rejected', 'cancelled', 'missed', 'failed'].includes(String(prevStatus || ''));
    if (fbToken && row && row.caller_id !== 'unknown' && row.callee_id !== 'unknown' && !isPrevTerminal) {
      if (action === 'ring' || action === 'accept') {
        const fields: Record<string, any> = {
          status: row.status,
          ...(calleeDeviceId ? { calleeDeviceId: String(calleeDeviceId).slice(0, 128) } : {}),
          ...(action === 'accept' ? { answeredAt: nowIso } : {}),
        };
        const mask = Object.keys(fields).concat(['updatedAt']);
        void fsRestSetOrPatchDoc(fbToken, `calls/${callId}`, fields, {
          updateMask: mask,
          timestampKeys: ['answeredAt'],
          serverTimestampKeys: ['updatedAt'],
        }).catch(() => false);
      } else if (['reject', 'cancel', 'end'].includes(action)) {
        const fields: Record<string, any> = {
          status: row.status,
          ...(userId ? { endedBy: String(userId).slice(0, 128) } : {}),
          endedAt: nowIso,
        };
        const mask = Object.keys(fields).concat(['updatedAt']);
        void fsRestSetOrPatchDoc(fbToken, `calls/${callId}`, fields, {
          updateMask: mask,
          timestampKeys: ['endedAt'],
          serverTimestampKeys: ['updatedAt'],
        }).catch(() => false);
      }
    }

    const actionSignal = {
      id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      type:
        action === 'accept'
          ? 'CALL_ACCEPTED'
          : action === 'reject'
            ? 'CALL_REJECTED'
            : action === 'cancel'
              ? 'CALL_CANCELLED'
              : action === 'end'
                ? 'CALL_ENDED'
                : 'CALL_ACTION',
      callId,
      action,
      status: call.status,
      senderId: userId,
      senderDeviceId: calleeDeviceId,
      calleeDeviceId: call.calleeDeviceId,
      _t: Date.now(),
    };

    const appendCallSignal = (key: string, sigPayload: any) => {
      const existing = serverSignalsStore.get(key) || [];
      const sigId = sigPayload?.id;
      const filtered = sigId ? existing.filter((item) => item?.id !== sigId) : existing;
      const combined = [...filtered, sigPayload];
      const critical = combined.filter(
        (item) => item?.type !== 'ice-candidate' && item?.type !== 'candidate'
      );
      const candidates = combined.filter(
        (item) => item?.type === 'ice-candidate' || item?.type === 'candidate'
      );
      const merged = [...critical.slice(-60), ...candidates.slice(-200)].sort(
        (a, b) => (a?._t || 0) - (b?._t || 0)
      );
      serverSignalsStore.set(key, merged);
    };

    const globalKey = `call_${callId}`;
    appendCallSignal(globalKey, actionSignal);

    if (call.caller_id && call.caller_id !== 'unknown') {
      appendCallSignal(`${callId}_${call.caller_id}`, actionSignal);
    }
    if (call.callerDeviceId) {
      appendCallSignal(`${callId}_${call.callerDeviceId}`, actionSignal);
    }

    return res.json({ success: true, status: call.status, call });
  } catch {
    return res.status(500).json({ error: 'Failed to update call action' });
  }
});

const appendSignalEntry = (key: string, sigPayload: any) => {
  const existing = serverSignalsStore.get(key) || [];
  const sigId = sigPayload?.id;
  const filtered = sigId ? existing.filter((item) => item?.id !== sigId) : existing;
  const combined = [...filtered, sigPayload];
  const critical = combined.filter(
    (item) => item?.type !== 'ice-candidate' && item?.type !== 'candidate'
  );
  const candidates = combined.filter(
    (item) => item?.type === 'ice-candidate' || item?.type === 'candidate'
  );
  const merged = [...critical.slice(-60), ...candidates.slice(-200)].sort(
    (a, b) => (a?._t || 0) - (b?._t || 0)
  );
  serverSignalsStore.set(key, merged);
};

app.post('/api/calls/signal', requireAuth, (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const signal = req.body;
    if (!signal || !signal.callId) {
      return res.status(400).json({ error: 'callId is required' });
    }
    const callRow = db.prepare('SELECT caller_id, callee_id FROM calls WHERE id = ?').get(String(signal.callId)) as
      | { caller_id: string; callee_id: string }
      | undefined;
    if (!callRow) {
      return res.status(404).json({ error: 'Call not found' });
    }
    if (callRow.caller_id !== authUserId && callRow.callee_id !== authUserId) {
      return res.status(403).json({ error: 'You are not a participant of this call.' });
    }

    const peerId = callRow.caller_id === authUserId ? callRow.callee_id : callRow.caller_id;
    const payload = {
      ...signal,
      senderId: authUserId,
      targetId: peerId,
      _t: signal._t || Date.now(),
      id: signal.id || `sig_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
    };

    if (signal.targetDeviceId) {
      appendSignalEntry(`${signal.callId}_${signal.targetDeviceId}`, payload);
    }
    appendSignalEntry(`${signal.callId}_${peerId}`, payload);
    appendSignalEntry(`call_${signal.callId}`, payload);
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to process signal' });
  }
});

app.post('/api/calls/signals', requireAuth, (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { callId, deviceId } = req.body || {};
    if (!callId) return res.status(400).json({ error: 'callId is required' });

    const callRow = db.prepare('SELECT caller_id, callee_id FROM calls WHERE id = ?').get(String(callId)) as
      | { caller_id: string; callee_id: string }
      | undefined;
    if (!callRow) {
      return res.status(404).json({ error: 'Call not found' });
    }
    if (callRow.caller_id !== authUserId && callRow.callee_id !== authUserId) {
      return res.status(403).json({ error: 'You are not a participant of this call.' });
    }

    const collected: any[] = [];
    const seenKeys = new Set<string>();

    const checkKey = (key: string) => {
      const list = serverSignalsStore.get(key) || [];
      for (const sig of list) {
        if (deviceId && sig.senderDeviceId && sig.senderDeviceId === deviceId) continue;
        const sigId = sig.id || `${sig.type}_${sig.senderId}_${sig._t || ''}`;
        if (!seenKeys.has(sigId)) {
          seenKeys.add(sigId);
          collected.push(sig);
        }
      }
    };

    if (deviceId) checkKey(`${callId}_${deviceId}`);
    checkKey(`${callId}_${authUserId}`);
    checkKey(`call_${callId}`);

    collected.sort((a, b) => (a?._t || 0) - (b?._t || 0));

    return res.json({ signals: collected });
  } catch {
    return res.status(500).json({ error: 'Failed to get signals' });
  }
});

app.get('/api/webrtc/ice-servers', (_req, res) => {
  try {
    const customTurnUrl = process.env.TURN_URL || process.env.VITE_TURN_URL;
    const customTurnUser = process.env.TURN_USERNAME || process.env.VITE_TURN_USERNAME;
    const customTurnPass = process.env.TURN_CREDENTIAL || process.env.VITE_TURN_CREDENTIAL;

    const iceServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun4.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.services.mozilla.com' },
      { urls: 'stun:free.expressturn.com:3478' },
      {
        urls: [
          'turn:openrelay.metered.ca:80',
          'turn:openrelay.metered.ca:443',
          'turn:openrelay.metered.ca:443?transport=tcp',
          'turns:openrelay.metered.ca:443?transport=tcp',
        ],
        username: 'openrelay',
        credential: 'openrelay',
      },
    ];

    if (customTurnUrl) {
      iceServers.unshift({
        urls: customTurnUrl.split(',').map((u) => u.trim()).filter(Boolean),
        username: customTurnUser || undefined,
        credential: customTurnPass || undefined,
      });
    }

    return res.json({
      iceServers,
      iceCandidatePoolSize: 6,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
  } catch {
    return res.status(500).json({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    });
  }
});

app.post('/api/calls/history', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    let rows = db
      .prepare(
        `SELECT c.* FROM calls c
         LEFT JOIN deleted_calls dc ON c.id = dc.call_id AND dc.user_id = ?
         WHERE (c.caller_id = ? OR c.callee_id = ?) AND dc.call_id IS NULL
         ORDER BY c.created_at DESC LIMIT 60`
      )
      .all(userId, userId, userId) as any[];

    const callsFbToken = resolveHeaderOrCachedFbToken(req, String(userId));
    if (callsFbToken && (rows.length === 0 || !bootHydratedCalls.has(String(userId)))) {
      bootHydratedCalls.add(String(userId));
      const [fsDeletedCalls, asCaller, asCallee] = await Promise.all([
        fsRestListAllCollection(callsFbToken, `users/${userId}/deleted_calls`, 300).catch(() => []),
        fsRestRunStructuredQuery(callsFbToken, 'calls', 'callerId', userId, 60).catch(() => []),
        fsRestRunStructuredQuery(callsFbToken, 'calls', 'calleeId', userId, 60).catch(() => []),
      ]);
      const nowStr = new Date().toISOString();
      for (const dc of fsDeletedCalls) {
        const cid = String(dc.data?.callId || dc.id || '');
        if (cid) {
          db.prepare('INSERT OR IGNORE INTO deleted_calls (user_id, call_id, deleted_at) VALUES (?, ?, ?)').run(
            userId,
            cid,
            String(dc.data?.deletedAt || nowStr)
          );
        }
      }
      const mergedMap = new Map<string, Record<string, any>>();
      for (const c of [...asCaller, ...asCallee]) {
        mergedMap.set(c.id, c.data || {});
      }
      for (const [cid, d] of mergedMap.entries()) {
        if (!d.callerId || !d.calleeId) continue;
        db.prepare(`
          INSERT OR IGNORE INTO calls (
            id, caller_id, callee_id, call_type, status, room_name,
            caller_device_id, callee_device_id, started_at, answered_at, ended_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          cid,
          String(d.callerId),
          String(d.calleeId),
          String(d.callType || 'audio'),
          String(d.status || 'ended'),
          String(d.roomName || `room_${cid}`),
          d.callerDeviceId || null,
          d.calleeDeviceId || null,
          String(d.createdAt || nowStr),
          d.answeredAt || null,
          d.endedAt || null,
          String(d.createdAt || nowStr),
          String(d.updatedAt || d.createdAt || nowStr)
        );
      }
      rows = db
        .prepare(
          `SELECT c.* FROM calls c
           LEFT JOIN deleted_calls dc ON c.id = dc.call_id AND dc.user_id = ?
           WHERE (c.caller_id = ? OR c.callee_id = ?) AND dc.call_id IS NULL
           ORDER BY c.created_at DESC LIMIT 60`
        )
        .all(userId, userId, userId) as any[];
    }

    return res.json({ calls: rows.map(formatCallRow) });
  } catch {
    return res.status(500).json({ error: 'Failed to get call history' });
  }
});

app.post('/api/calls/delete', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { callId } = req.body || {};
    if (!callId || !userId) {
      return res.status(400).json({ error: 'callId is required' });
    }
    const existingCall = db.prepare('SELECT caller_id, callee_id FROM calls WHERE id = ?').get(callId) as
      | { caller_id: string; callee_id: string }
      | undefined;
    if (existingCall && existingCall.caller_id !== userId && existingCall.callee_id !== userId) {
      return res.status(403).json({ error: 'You do not have permission to delete this call.' });
    }
    db.prepare('INSERT OR IGNORE INTO deleted_calls (user_id, call_id, deleted_at) VALUES (?, ?, ?)').run(
      userId,
      callId,
      new Date().toISOString()
    );

    const fbToken = resolveHeaderOrCachedFbToken(req, String(userId));
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(String(callId))) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${userId}/deleted_calls/${callId}`,
        { callId: String(callId) },
        { serverTimestampKeys: ['deletedAt'], createOnly: true }
      ).catch(() => false);
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to delete call history entry' });
  }
});

app.post('/api/calls/clear', requireAuth, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const rows = db
      .prepare('SELECT id FROM calls WHERE caller_id = ? OR callee_id = ?')
      .all(userId, userId) as { id: string }[];
    const stmt = db.prepare('INSERT OR IGNORE INTO deleted_calls (user_id, call_id, deleted_at) VALUES (?, ?, ?)');
    const nowIso = new Date().toISOString();
    for (const r of rows) {
      stmt.run(userId, r.id, nowIso);
    }

    const fbToken = resolveHeaderOrCachedFbToken(req, String(userId));
    if (fbToken && rows.length > 0) {
      void Promise.all(
        rows.slice(0, 100).map((r) =>
          fsRestSetOrPatchDoc(
            fbToken,
            `users/${userId}/deleted_calls/${r.id}`,
            { callId: r.id },
            { serverTimestampKeys: ['deletedAt'], createOnly: true }
          ).catch(() => false)
        )
      );
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to clear call history' });
  }
});

// ====================================================================
// CONVERSATIONS, USERS SEARCH & GROUPS ENDPOINTS (SQLite Backed)
// ====================================================================

app.post('/api/conversations/create-or-get', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { targetUserId, userProfile, targetProfile } = req.body || {};
    if (!targetUserId || typeof targetUserId !== 'string') {
      return res.status(400).json({ error: 'targetUserId is required' });
    }

    if (isTargetUserHidden(authUserId) || isTargetUserHidden(targetUserId)) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (isBlocked(authUserId, targetUserId)) {
      return res.status(403).json({ error: 'Cannot start conversation with blocked user' });
    }

    const convId = getDeterministicDirectConvId(authUserId, targetUserId);
    const nowIso = new Date().toISOString();

    db.prepare('DELETE FROM deleted_conversations WHERE conversation_id = ? AND user_id IN (?, ?)').run(
      convId,
      authUserId,
      '*'
    );

    if (userProfile?.id === authUserId) ensureProfileRecord(authUserId, userProfile);
    if (targetProfile?.id === targetUserId) ensureProfileRecord(targetUserId, targetProfile);

    db.prepare(
      'INSERT OR IGNORE INTO conversations (id, type, created_at, updated_at) VALUES (?, ?, ?, ?)'
    ).run(convId, 'direct', nowIso, nowIso);

    db.prepare(
      'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
    ).run(convId, authUserId, 'member', nowIso);

    if (authUserId !== targetUserId) {
      db.prepare(
        'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
      ).run(convId, targetUserId, 'member', nowIso);
    }

    const convObj = buildConversationObject(convId, authUserId);
    return res.json({
      success: true,
      conversationId: convId,
      conversation: convObj,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to create or get conversation' });
  }
});

app.post('/api/conversations/list', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;

    const memberConvRows = db
      .prepare('SELECT DISTINCT conversation_id FROM conversation_members WHERE user_id = ?')
      .all(authUserId) as { conversation_id: string }[];

    const candidateConvIds = new Set<string>(memberConvRows.map((r) => r.conversation_id));
    const directMap = new Map<string, any>();

    for (const convId of candidateConvIds) {
      const deletedRow = db
        .prepare('SELECT 1 FROM deleted_conversations WHERE conversation_id = ? AND user_id IN (?, ?) LIMIT 1')
        .get(convId, authUserId, '*');
      if (deletedRow) continue;

      const convObj = buildConversationObject(convId, authUserId);
      if (!convObj) continue;

      const otherId = convObj.other_member?.id;
      if (otherId && otherId !== authUserId && (isBlocked(authUserId, otherId) || isTargetUserHidden(otherId))) continue;

      const mapKey = otherId || authUserId;
      const existing = directMap.get(mapKey);
      if (!existing || new Date(convObj.updated_at).getTime() >= new Date(existing.updated_at).getTime()) {
        directMap.set(mapKey, convObj);
      }
    }

    const result = Array.from(directMap.values());
    result.sort((a, b) => {
      const pinA = a.is_pinned ? 1 : 0;
      const pinB = b.is_pinned ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
      if (pinA === 1 && pinB === 1) {
        const pTimeA = new Date(a.pinned_at || 0).getTime();
        const pTimeB = new Date(b.pinned_at || 0).getTime();
        if (pTimeA !== pTimeB) return pTimeA - pTimeB;
      }
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });

    return res.json({ conversations: result });
  } catch {
    return res.status(500).json({ error: 'Failed to list conversations' });
  }
});

app.post('/api/users/search', requireAuth, async (req, res) => {
  try {
    const viewerId = String((req as any).authUserId || '').trim();
    const viewerRow = (req as any).authUserRow || findUserById(viewerId);
    const viewerIsMod =
      resolveEffectiveAdminRole(viewerRow) !== 'none' ||
      viewerRow?.role === 'admin' ||
      viewerRow?.role === 'moderator';
    const { query = '' } = req.body || {};
    const cleanQuery = String(query || '').trim().toLowerCase().replace(/^@/, '');

    let rows: DbProfileRow[];
    if (!cleanQuery) {
      rows = db
        .prepare('SELECT * FROM profiles WHERE id != ? ORDER BY updated_at DESC LIMIT 50')
        .all(viewerId) as unknown as DbProfileRow[];
    } else {
      const likePattern = `%${cleanQuery}%`;
      rows = db
        .prepare(
          `SELECT * FROM profiles
           WHERE id != ? AND (LOWER(username) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(id) = ?)
           ORDER BY is_online DESC, updated_at DESC LIMIT 50`
        )
        .all(viewerId, likePattern, likePattern, cleanQuery) as unknown as DbProfileRow[];
    }

    // Exclude suspended/disabled/deactivated accounts AND blocked accounts; hide private fields for other users
    const visibleUsers = rows
      .filter((r) => !isTargetUserHidden(r.id))
      .filter((r) => !isBlocked(viewerId, r.id))
      .map((r) => formatProfile(r, { viewerCanSeeFull: r.id === viewerId || viewerIsMod }))
      .filter(Boolean);

    return res.json({ users: visibleUsers });
  } catch {
    return res.status(500).json({ error: 'Failed to search users' });
  }
});

app.get('/api/users/profile/:userId', requireAuth, async (req, res) => {
  try {
    const rawIdentifier = String(req.params.userId || '').trim().replace(/^@+/, '');
    if (!rawIdentifier || !/^[A-Za-z0-9_-]{3,128}$/.test(rawIdentifier)) {
      return res.status(400).json({ error: 'userId is required' });
    }

    const viewerId = String((req as any).authUserId || '').trim();
    const viewerRow = (req as any).authUserRow || findUserById(viewerId);
    const viewerIsMod =
      resolveEffectiveAdminRole(viewerRow) !== 'none' ||
      viewerRow?.role === 'admin' ||
      viewerRow?.role === 'moderator';

    let rawRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(rawIdentifier) as unknown as
      | DbProfileRow
      | undefined;
    if (!rawRow) {
      rawRow = db
        .prepare('SELECT * FROM profiles WHERE LOWER(username) = LOWER(?) LIMIT 1')
        .get(rawIdentifier) as unknown as DbProfileRow | undefined;
    }

    if (!rawRow) {
      if (viewerId !== rawIdentifier && !viewerIsMod && isTargetUserHidden(rawIdentifier)) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (viewerId && viewerId !== rawIdentifier && isBlocked(viewerId, rawIdentifier)) {
        return res.status(404).json({ error: 'User not found' });
      }

      const fbToken = (req as any).firebaseAuthToken as string | undefined;
      if (fbToken) {
        let resolvedUserId = rawIdentifier;
        let fsPub = await fsRestGetDoc(fbToken, `public_profiles/${rawIdentifier}`).catch(() => null);
        if (!fsPub && /^[a-z0-9_]{3,32}$/i.test(rawIdentifier)) {
          const unameDoc = await fsRestGetDoc(fbToken, `usernames/${rawIdentifier.toLowerCase()}`).catch(() => null);
          const mappedUid = unameDoc?.uid ? String(unameDoc.uid).trim() : '';
          if (mappedUid && /^[A-Za-z0-9_-]{3,128}$/.test(mappedUid)) {
            resolvedUserId = mappedUid;
            fsPub = await fsRestGetDoc(fbToken, `public_profiles/${resolvedUserId}`).catch(() => null);
          }
        }

        if (viewerId !== resolvedUserId && !viewerIsMod && isTargetUserHidden(resolvedUserId)) {
          return res.status(404).json({ error: 'User not found' });
        }
        if (viewerId && viewerId !== resolvedUserId && isBlocked(viewerId, resolvedUserId)) {
          return res.status(404).json({ error: 'User not found' });
        }

        if (viewerId && viewerId !== resolvedUserId) {
          const [b1, b2] = await Promise.all([
            fsRestGetDoc(fbToken, `blocks/${viewerId}_${resolvedUserId}`).catch(() => null),
            fsRestGetDoc(fbToken, `blocks/${resolvedUserId}_${viewerId}`).catch(() => null),
          ]);
          if (b1 || b2) {
            return res.status(404).json({ error: 'User not found' });
          }
        }

        if (fsPub && (viewerId === resolvedUserId || viewerIsMod || fsPub.isPublic !== false)) {
          const fsUsername = String(fsPub.username || 'user');
          const fsDisplayName = String(fsPub.displayName || fsPub.display_name || fsUsername || 'User');
          const fsAvatarUrl = fsPub.avatarUrl ?? fsPub.avatar_url ?? null;
          const isPrivate = true;

          // Keep SQLite + in-memory username registry synced with the latest Firestore profile
          try {
            const existingRow = db.prepare('SELECT id, username FROM profiles WHERE id = ? LIMIT 1').get(resolvedUserId) as
              | { id: string; username?: string }
              | undefined;
            if (!existingRow || (existingRow.username || '').toLowerCase() !== fsUsername.toLowerCase()) {
              upsertProfile({
                id: resolvedUserId,
                username: fsUsername,
                display_name: fsDisplayName,
                avatar_url: fsAvatarUrl,
                bio: fsPub.bio ?? null,
                gender: fsPub.gender || null,
                country: fsPub.country || null,
                is_private: isPrivate,
                is_verified: Boolean(fsPub.isVerified ?? fsPub.is_verified),
              });
              for (const [uname, uid] of registeredUsernames.entries()) {
                if (uid === resolvedUserId && uname !== fsUsername.toLowerCase()) {
                  registeredUsernames.delete(uname);
                }
              }
              registeredUsernames.set(fsUsername.toLowerCase(), resolvedUserId);
            }
          } catch {
            // Non-fatal SQLite sync error
          }

          const nowIso = new Date().toISOString();
          const canSeeFull = viewerId === resolvedUserId || viewerIsMod;
          const safeProfile = {
            id: resolvedUserId,
            username: fsUsername,
            display_name: fsDisplayName,
            avatar_url: fsAvatarUrl,
            bio: canSeeFull ? (fsPub.bio ?? 'Hey there! I am using LiveConnect.') : null,
            gender: canSeeFull ? (fsPub.gender || null) : null,
            country: canSeeFull ? (fsPub.country || null) : null,
            is_verified: Boolean(fsPub.isVerified ?? fsPub.is_verified),
            is_private: isPrivate,
            is_online: Boolean(fsPub.isOnline),
            bubble_style: fsPub.bubbleStyle ?? fsPub.bubble_style ?? 'default',
            last_seen: fsPub.lastSeen || nowIso,
            created_at: fsPub.createdAt || nowIso,
            updated_at: fsPub.updatedAt || nowIso,
          };
          return res.json({ profile: safeProfile, isPrivateRestricted: !canSeeFull });
        }
      }
      return res.status(404).json({ error: 'User not found' });
    }

    let activeRow = rawRow;
    const resolvedUserId = activeRow.id;
    const matchedByUsername = activeRow.id !== rawIdentifier;
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    if (fbToken) {
      const fsPub = await fsRestGetDoc(fbToken, `public_profiles/${resolvedUserId}`).catch(() => null);
      if (fsPub) {
        const fsUsername = fsPub.username ? String(fsPub.username).trim() : '';
        const usernameChanged = Boolean(
          fsUsername && fsUsername.toLowerCase() !== (activeRow.username || '').toLowerCase()
        );
        const fsIsPrivate = true;
        const privacyChanged = !Boolean(activeRow.is_private);
        const fsDisplayName = String(fsPub.displayName || fsPub.display_name || activeRow.display_name || fsUsername);
        const displayChanged = Boolean(fsDisplayName && fsDisplayName !== activeRow.display_name);

        if (usernameChanged || privacyChanged || displayChanged) {
          const effectiveUsername = fsUsername || activeRow.username;
          upsertProfile({
            id: resolvedUserId,
            username: effectiveUsername,
            display_name: fsDisplayName || effectiveUsername,
            avatar_url: fsPub.avatarUrl !== undefined ? fsPub.avatarUrl : activeRow.avatar_url,
            bio: fsPub.bio !== undefined ? fsPub.bio : activeRow.bio,
            gender: fsPub.gender !== undefined ? fsPub.gender : activeRow.gender,
            country: fsPub.country !== undefined ? fsPub.country : activeRow.country,
            is_private: fsIsPrivate,
            is_verified: fsPub.isVerified !== undefined ? Boolean(fsPub.isVerified) : Boolean(activeRow.is_verified),
          });
          if (usernameChanged && fsUsername) {
            for (const [uname, uid] of registeredUsernames.entries()) {
              if (uid === resolvedUserId && uname !== fsUsername.toLowerCase()) {
                registeredUsernames.delete(uname);
              }
            }
            registeredUsernames.set(fsUsername.toLowerCase(), resolvedUserId);

            if (matchedByUsername && fsUsername.toLowerCase() !== rawIdentifier.toLowerCase()) {
              return res.status(404).json({ error: 'User not found' });
            }
          }

          const refreshedRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(resolvedUserId) as unknown as
            | DbProfileRow
            | undefined;
          if (refreshedRow) {
            activeRow = refreshedRow;
          }
        }
      }
    }

    if (viewerId !== resolvedUserId && !viewerIsMod && isTargetUserHidden(resolvedUserId)) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (viewerId && viewerId !== resolvedUserId && isBlocked(viewerId, resolvedUserId)) {
      return res.status(404).json({ error: 'User not found' });
    }

    const canSeeFull = viewerId === resolvedUserId || viewerIsMod;
    const profile = formatProfile(activeRow, { viewerCanSeeFull: canSeeFull });
    return res.json({ profile, isPrivateRestricted: !canSeeFull });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch user profile' });
  }
});

// ====================================================================
// ADD FRIENDS ENDPOINTS (Suggestions, Dismissals, Private Contact Match)
// ====================================================================
app.get('/api/friends/suggestions', requireAuth, (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const limit = Number(req.query.limit || 24);
    const offset = Number(req.query.offset || 0);
    const result = buildFriendSuggestions({ viewerId, limit, offset });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load friend suggestions' });
  }
});

app.post('/api/friends/suggestions/:targetId/dismiss', requireAuth, (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const { targetId } = req.params;
    if (!targetId || targetId === viewerId) {
      return res.status(400).json({ error: 'Valid targetId is required' });
    }
    db.prepare(
      'INSERT OR IGNORE INTO dismissed_suggestions (user_id, target_id, created_at) VALUES (?, ?, ?)'
    ).run(viewerId, targetId, new Date().toISOString());

    return res.json({ success: true, targetId });
  } catch {
    return res.status(500).json({ error: 'Failed to dismiss suggestion' });
  }
});

app.post('/api/friends/contacts/match', requireAuth, (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const { phones, defaultCountryDialCode = '+91' } = req.body || {};
    if (!Array.isArray(phones)) {
      return res.status(400).json({ error: 'phones array is required' });
    }

    // In-memory hashing only; never log phone numbers and never persist contact list or unmatched entries
    const inputSlice = phones.slice(0, 1500);
    const hashToInputIndices = new Map<string, number[]>();

    for (let i = 0; i < inputSlice.length; i++) {
      const item = inputSlice[i];
      const raw = typeof item === 'string' ? item : item?.rawPhone;
      const dial = typeof item === 'object' && item?.countryCode ? item.countryCode : defaultCountryDialCode;
      const e164 = normalizePhoneToE164(raw, dial);
      if (!e164) continue;
      const h = computePhoneHash(e164);
      const list = hashToInputIndices.get(h) || [];
      list.push(i);
      hashToInputIndices.set(h, list);
    }

    const hashes = Array.from(hashToInputIndices.keys());
    if (hashes.length === 0) {
      return res.json({ matches: [], matchedInputIndices: [] });
    }

    const matchedUsersMap = new Map<
      string,
      {
        id: string;
        username: string;
        display_name: string;
        avatar_url: string | null;
        is_verified: boolean;
        is_private: boolean;
        is_online: boolean;
        inputIndices: number[];
      }
    >();
    const matchedInputIndices = new Set<number>();

    const CHUNK = 400;
    for (let i = 0; i < hashes.length; i += CHUNK) {
      const chunk = hashes.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT p.id, p.username, p.display_name, p.avatar_url, p.is_verified, p.is_private, p.is_online, p.phone_hash,
                  u.status as user_status, u.is_verified as user_is_verified
           FROM profiles p
           LEFT JOIN users u ON u.id = p.id
           WHERE p.phone_hash IN (${placeholders})
             AND p.id != ?
             AND COALESCE(u.status, 'active') NOT IN ('suspended', 'disabled', 'deactivated')`
        )
        .all(...chunk, viewerId) as Array<{
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
          is_verified: number;
          is_private: number;
          is_online: number;
          phone_hash: string;
          user_is_verified?: number;
        }>;

      for (const r of rows) {
        if (isBlocked(viewerId, r.id)) continue;
        const indices = hashToInputIndices.get(r.phone_hash) || [];
        indices.forEach((idx) => matchedInputIndices.add(idx));

        const existing = matchedUsersMap.get(r.id);
        if (existing) {
          existing.inputIndices.push(...indices);
        } else {
          matchedUsersMap.set(r.id, {
            id: r.id,
            username: r.username,
            display_name: r.display_name,
            avatar_url: r.avatar_url || null,
            is_verified: Boolean(r.user_is_verified || r.is_verified),
            is_private: Boolean(r.is_private),
            is_online: Boolean(r.is_online),
            inputIndices: [...indices],
          });
        }
      }
    }

    return res.json({
      matches: Array.from(matchedUsersMap.values()),
      matchedInputIndices: Array.from(matchedInputIndices),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to match contacts' });
  }
});

// ====================================================================
// MESSAGES ENDPOINTS (SQLite Backed)
// ====================================================================

app.post('/api/messages/typing', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, otherUserId } = req.body || {};
    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId is required' });
    }
    const member = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!member) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }
    if (!typingStateMap.has(conversationId)) {
      typingStateMap.set(conversationId, new Map());
    }
    typingStateMap.get(conversationId)!.set(authUserId, Date.now() + 3500);
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to update typing state' });
  }
});

app.post('/api/messages/react', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { messageId, emoji } = req.body || {};
    if (!messageId || !emoji || typeof emoji !== 'string') {
      return res.status(400).json({ error: 'messageId and emoji required' });
    }

    const row = db
      .prepare('SELECT id, conversation_id, sender_id, reactions_json, media_type, expires_at FROM messages WHERE id = ?')
      .get(messageId) as any;
    if (!row) return res.status(404).json({ error: 'Message not found' });

    const memberRows = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(row.conversation_id) as { user_id: string }[];
    if (!memberRows.some((m) => m.user_id === authUserId)) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    if (row.media_type === 'system') {
      return res.status(400).json({ error: 'Cannot react to system messages.' });
    }
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(404).json({ error: 'Message has expired.' });
    }

    if (isTargetUserHidden(authUserId) || (row.sender_id && isTargetUserHidden(row.sender_id))) {
      return res.status(403).json({ error: 'Interaction paused due to account status' });
    }

    if (row.sender_id && isBlocked(authUserId, row.sender_id)) {
      return res.status(403).json({ error: 'Cannot interact with blocked user' });
    }
    if (memberRows.some((m) => m.user_id !== authUserId && isBlocked(authUserId, m.user_id))) {
      return res.status(403).json({ error: 'Cannot interact with blocked user' });
    }

    let reactions: Record<string, string[]> = {};
    if (row.reactions_json) {
      try { reactions = JSON.parse(row.reactions_json); } catch {}
    }

    const userList = reactions[emoji] || [];
    if (userList.includes(authUserId)) {
      reactions[emoji] = userList.filter((id) => id !== authUserId);
      if (reactions[emoji].length === 0) delete reactions[emoji];
    } else {
      reactions[emoji] = [...userList, authUserId];
    }

    db.prepare('UPDATE messages SET reactions_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(reactions),
      new Date().toISOString(),
      messageId
    );

    return res.json({ success: true, reactions });
  } catch {
    return res.status(500).json({ error: 'Failed to react to message' });
  }
});

app.post('/api/messages/send', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const fbToken = (req as any).firebaseAuthToken as string | undefined;
    const { message, recipientId, receiverId, senderProfile, recipientProfile, receiverProfile } = req.body || {};
    if (!message || !message.conversation_id || !message.content) {
      return res.status(400).json({ error: 'Valid message object required' });
    }

    if (message.sender_id && message.sender_id !== authUserId) {
      return res.status(403).json({ error: 'Sender identity mismatch' });
    }
    if (message.media_type === 'system') {
      return res.status(403).json({ error: 'System messages can only be created by the server' });
    }

    const convId = String(message.conversation_id);
    const senderId = authUserId;
    const nowIso = message.created_at || new Date().toISOString();

    if (isTargetUserHidden(senderId)) {
      return res.status(403).json({ error: 'Your account cannot send messages while suspended or disabled' });
    }

    const existingConvRow = db.prepare('SELECT id, disappearing_seconds FROM conversations WHERE id = ? LIMIT 1').get(convId) as
      | { id: string; disappearing_seconds?: number }
      | undefined;
    const existingMemberRows = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(convId) as { user_id: string }[];

    if (existingMemberRows.length > 0 && !existingMemberRows.some((m) => m.user_id === senderId)) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const msgText = String(message.content || '');
    const isMediaPlaceholder =
      msgText.startsWith('[IMAGE:') ||
      msgText.startsWith('[VOICE:') ||
      msgText.startsWith('[VIDEO:') ||
      msgText.startsWith('[STICKER:');
    if (!isMediaPlaceholder) {
      const matched = findMatchedBannedWords(msgText).filter((w) => w.action === 'block');
      if (matched.length > 0) {
        return res.status(400).json({ error: 'Message contains a blocked word and could not be sent.' });
      }
    }

    db.prepare('DELETE FROM deleted_conversations WHERE conversation_id = ?').run(convId);

    const existingConv = buildConversationObject(convId, senderId);

    let targetRecipient = recipientId || receiverId;
    if (!targetRecipient && existingConv?.member_ids) {
      targetRecipient = existingConv.member_ids.find((id: string) => id !== senderId);
    }

    if (existingMemberRows.length === 0 && targetRecipient) {
      const expectedDirectId = getDeterministicDirectConvId(senderId, targetRecipient);
      if (convId !== expectedDirectId) {
        return res.status(403).json({ error: 'Unauthorized conversation ID' });
      }
    }

    if (targetRecipient && targetRecipient !== senderId) {
      if (isTargetUserHidden(targetRecipient)) {
        return res.status(403).json({ error: 'Direct messages to this account are paused' });
      }
      if (fbToken) {
        await Promise.all([
          hydrateBlocksFromFirestoreIfNeeded(fbToken, senderId),
          hydrateFriendsFromFirestoreIfNeeded(fbToken, senderId),
        ]);
      }
      if (isBlocked(senderId, targetRecipient)) {
        return res.status(403).json({ error: 'Cannot message blocked user' });
      }
      let friended = isFriend(senderId, targetRecipient);
      if (!friended && fbToken) {
        friended = await ensureFriendConfirmedFromFirestore(fbToken, senderId, targetRecipient);
      }
      if (!friended) {
        return res.status(403).json({ error: 'Add each other as friends to start messaging.' });
      }
    }

    const recProfile = recipientProfile || receiverProfile;
    if (senderProfile?.id === senderId) ensureProfileRecord(senderId, senderProfile);
    if (recProfile?.id && recProfile.id === targetRecipient) ensureProfileRecord(recProfile.id, recProfile);

    db.prepare(
      'INSERT OR IGNORE INTO conversations (id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(convId, 'direct', null, nowIso, nowIso);
    db.prepare(
      'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
    ).run(convId, senderId, 'member', nowIso);
    if (targetRecipient && targetRecipient !== senderId) {
      db.prepare(
        'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
      ).run(convId, targetRecipient, 'member', nowIso);
    }
    if (existingConv) {
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso, convId);
    }

    // Server-authoritative disappearing messages expiration calculation
    const convMetaAfter = db
      .prepare('SELECT disappearing_seconds FROM conversations WHERE id = ? LIMIT 1')
      .get(convId) as { disappearing_seconds?: number } | undefined;
    const disappearingSeconds = Number(
      convMetaAfter?.disappearing_seconds ?? existingConvRow?.disappearing_seconds ?? 0
    );
    const expiresAt =
      disappearingSeconds > 0
        ? new Date(new Date(nowIso).getTime() + disappearingSeconds * 1000).toISOString()
        : null;

    const msgTextNoReply = msgText.replace(/^\[REPLY:[^\]]+\]\s*/i, '').trim();
    const isPlainTextForBubble =
      (!message.media_type || message.media_type === 'text') &&
      Boolean(msgTextNoReply) &&
      !/^\[(IMAGE|VOICE|VIDEO|STICKER|FILE|DOC|CALL_LOG):/i.test(msgTextNoReply);
    const senderBubbleStyle = isPlainTextForBubble ? getProfileBubbleStyle(senderId) : null;

    const dupRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(message.id) as any;
    if (dupRow) {
      db.prepare('UPDATE messages SET content = ?, updated_at = ? WHERE id = ?').run(
        message.content,
        nowIso,
        message.id
      );
    } else {
      db.prepare(`
        INSERT INTO messages (
          id, conversation_id, sender_id, content, reply_to_message_id,
          reactions_json, mentions_json, media_type, cloudinary_public_id,
          b2_file_id, b2_file_name, bubble_style, expires_at, is_read, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        message.id,
        convId,
        senderId,
        message.content,
        message.reply_to_message_id || null,
        message.reactions ? JSON.stringify(message.reactions) : null,
        message.mentions ? JSON.stringify(message.mentions) : null,
        message.media_type && message.media_type !== 'system' ? message.media_type : null,
        message.cloudinary_public_id || null,
        message.b2_file_id || null,
        message.b2_file_name || null,
        senderBubbleStyle,
        expiresAt,
        nowIso,
        nowIso
      );
    }

    typingStateMap.get(convId)?.delete(senderId);

    const senderProf = (senderProfile?.id === senderId ? senderProfile : null) || getProfileCachedOrDb(senderId);
    const senderName = senderProf?.display_name || senderProf?.username || 'Someone';
    let notifPreview = message.content;
    if (notifPreview.startsWith('[IMAGE:')) notifPreview = 'Sent a photo';
    else if (notifPreview.startsWith('[VOICE:')) notifPreview = 'Sent a voice note';
    else if (notifPreview.startsWith('[VIDEO:')) notifPreview = 'Sent a video';
    else if (notifPreview.startsWith('[STICKER:')) notifPreview = 'Sent a sticker';

    const effectiveFbToken = resolveEffectiveFbToken(req, senderId);
    if (!dupRow && effectiveFbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(convId) && /^[a-zA-Z0-9_-]{1,128}$/.test(message.id)) {
      const fsMsgPayload: Record<string, any> = {
        id: message.id,
        conversationId: convId,
        senderId,
        content: String(message.content || '').slice(0, 8000) || ' ',
        isRead: false,
        ...(senderProf?.display_name ? { senderDisplayName: String(senderProf.display_name).slice(0, 80) } : {}),
        ...(senderProf?.username ? { senderUsername: String(senderProf.username).slice(0, 32) } : {}),
        ...(senderProf?.avatar_url ? { senderAvatarUrl: String(senderProf.avatar_url).slice(0, 1024) } : {}),
        ...(message.reply_to_message_id ? { replyToMessageId: String(message.reply_to_message_id).slice(0, 128) } : {}),
        ...(message.media_type && message.media_type !== 'system' ? { mediaType: String(message.media_type).slice(0, 32) } : {}),
        ...(message.cloudinary_public_id ? { cloudinaryPublicId: String(message.cloudinary_public_id).slice(0, 256) } : {}),
        ...(message.b2_file_id ? { b2FileId: String(message.b2_file_id).slice(0, 256) } : {}),
        ...(message.b2_file_name ? { b2FileName: String(message.b2_file_name).slice(0, 256) } : {}),
        ...(senderBubbleStyle ? { bubbleStyle: String(senderBubbleStyle).slice(0, 32) } : {}),
        ...(expiresAt ? { expiresAt: String(expiresAt).slice(0, 64) } : {}),
      };
      void fsRestSetOrPatchDoc(
        effectiveFbToken,
        `users/${senderId}/inbox/${convId}/messages/${message.id}`,
        fsMsgPayload,
        { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
      ).catch(() => false);
      if (targetRecipient && targetRecipient !== senderId && /^[a-zA-Z0-9_-]{1,128}$/.test(targetRecipient)) {
        void fsRestSetOrPatchDoc(
          effectiveFbToken,
          `users/${targetRecipient}/inbox/${convId}/messages/${message.id}`,
          fsMsgPayload,
          { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
        ).catch(() => false);
      }
    }

    if (targetRecipient && targetRecipient !== senderId) {
      const recipientMute = getConvMemberMuteState(convId, targetRecipient);
      if (!recipientMute.isMuted) {
        addNotification(
          targetRecipient,
          senderId,
          'message',
          `New message from ${senderName}`,
          notifPreview,
          convId,
          senderProf,
          effectiveFbToken
        );
      }
    }

    const savedMsg = formatMessageRow(db.prepare('SELECT * FROM messages WHERE id = ?').get(message.id));
    recordActivityEvent({ eventType: 'dm_sent', userId: senderId });
    const updatedConv = buildConversationObject(convId, senderId);
    return res.json({ success: true, message: savedMsg || message, conversation: updatedConv });
  } catch (error) {
    console.error('[Send Message Error]:', error);
    return res.status(500).json({ error: 'Failed to send message' });
  }
});

app.post('/api/messages/list', requireAuth, async (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const { conversationId, candidateIds, otherUserId, aroundMessageId, limit } = req.body || {};
    if (!conversationId && (!Array.isArray(candidateIds) || candidateIds.length === 0)) {
      return res.status(400).json({ error: 'conversationId required' });
    }

    const allIds = Array.from(
      new Set([conversationId, ...(Array.isArray(candidateIds) ? candidateIds : [])].filter(Boolean))
    );
    const { allowedIds, unauthorized } = verifyCandidateConversationIds(allIds, viewerId, otherUserId);
    if (unauthorized) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const placeholders = allowedIds.map(() => '?').join(',');
    const memberRows = db
      .prepare(`SELECT user_id, cleared_at FROM conversation_members WHERE conversation_id IN (${placeholders})`)
      .all(...allowedIds) as { user_id: string; cleared_at?: string | null }[];

    if (memberRows.some((m) => m.user_id !== viewerId && isBlocked(viewerId, m.user_id))) {
      return res.json({ messages: [], typingUserIds: [] });
    }

    let effectiveClearedAt: string | null = null;
    for (const m of memberRows) {
      if (m.user_id === viewerId && m.cleared_at) {
        if (!effectiveClearedAt || new Date(m.cleared_at).getTime() > new Date(effectiveClearedAt).getTime()) {
          effectiveClearedAt = m.cleared_at;
        }
      }
    }

    const nowIso = new Date().toISOString();
    const safeLimit = Math.min(Math.max(Number(limit) || 250, 1), 500);
    const fbToken = resolveEffectiveFbToken(req, viewerId);

    // Sync cloud deleted_messages tombstones so deleted messages never return after deploys/restarts
    if (fbToken) {
      const fsDeleted = await fsRestListAllCollection(fbToken, `users/${viewerId}/deleted_messages`, 500).catch(() => []);
      if (fsDeleted.length > 0) {
        const insDel = db.prepare('INSERT OR IGNORE INTO deleted_messages (message_id, deleted_at) VALUES (?, ?)');
        const delMsg = db.prepare('DELETE FROM messages WHERE id = ?');
        for (const dm of fsDeleted) {
          const mid = String(dm.data?.messageId || dm.id || '');
          if (mid) {
            insDel.run(mid, String(dm.data?.deletedAt || nowIso));
            delMsg.run(mid);
          }
        }
      }
    }

    let rows: any[] = [];

    if (aroundMessageId && typeof aroundMessageId === 'string') {
      const targetMsg = db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.id = ? AND m.conversation_id IN (${placeholders}) AND dm.message_id IS NULL
             AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
           LIMIT 1`
        )
        .get(aroundMessageId, ...allowedIds, nowIso) as any;

      if (targetMsg) {
        const beforeRows = db
          .prepare(
            `SELECT m.* FROM messages m
             LEFT JOIN deleted_messages dm ON m.id = dm.message_id
             WHERE m.conversation_id IN (${placeholders}) AND dm.message_id IS NULL
               AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
               AND m.created_at <= ?
             ORDER BY m.created_at DESC LIMIT 80`
          )
          .all(...allowedIds, nowIso, targetMsg.created_at) as any[];
        const afterRows = db
          .prepare(
            `SELECT m.* FROM messages m
             LEFT JOIN deleted_messages dm ON m.id = dm.message_id
             WHERE m.conversation_id IN (${placeholders}) AND dm.message_id IS NULL
               AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
               AND m.created_at > ?
             ORDER BY m.created_at ASC LIMIT 220`
          )
          .all(...allowedIds, nowIso, targetMsg.created_at) as any[];
        const combined = [...beforeRows.reverse(), ...afterRows];
        const dedup = new Map<string, any>();
        for (const r of combined) dedup.set(r.id, r);
        rows = Array.from(dedup.values()).sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );
      }
    }

    if (rows.length === 0) {
      const latestDesc = db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.conversation_id IN (${placeholders}) AND dm.message_id IS NULL
             AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
           ORDER BY m.created_at DESC LIMIT ?`
        )
        .all(...allowedIds, nowIso, safeLimit) as any[];
      rows = latestDesc.reverse();
    }

    // Hydrate messages & clearedAt from Firestore inbox once per server boot (or when SQLite is empty)
    const convHydrateKey = `${viewerId}::${[...allowedIds].sort().join(',')}`;
    if (fbToken && (rows.length === 0 || !bootHydratedConvMessages.has(convHydrateKey))) {
      bootHydratedConvMessages.add(convHydrateKey);
      for (const cid of allowedIds) {
        const [inboxDoc, fsMsgs] = await Promise.all([
          fsRestGetDoc(fbToken, `users/${viewerId}/inbox/${cid}`).catch(() => null),
          fsRestListAllCollection(fbToken, `users/${viewerId}/inbox/${cid}/messages`, safeLimit).catch(() => []),
        ]);
        if (inboxDoc?.clearedAt && typeof inboxDoc.clearedAt === 'string') {
          if (!effectiveClearedAt || new Date(inboxDoc.clearedAt).getTime() > new Date(effectiveClearedAt).getTime()) {
            effectiveClearedAt = inboxDoc.clearedAt;
          }
        }
        if (fsMsgs.length > 0) {
          db.prepare('INSERT OR IGNORE INTO conversations (id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
            cid,
            String(inboxDoc?.type || 'direct'),
            inboxDoc?.name || null,
            nowIso,
            nowIso
          );
          db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
            cid,
            viewerId,
            'member',
            nowIso
          );
          for (const fm of fsMsgs) {
            const d = fm.data || {};
            const isDel = db.prepare('SELECT 1 FROM deleted_messages WHERE message_id = ? LIMIT 1').get(fm.id);
            if (isDel) continue;
            db.prepare(`
              INSERT OR IGNORE INTO messages (
                id, conversation_id, sender_id, content, reply_to_message_id,
                reactions_json, mentions_json, media_type, cloudinary_public_id,
                b2_file_id, b2_file_name, bubble_style, expires_at, is_read, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              fm.id,
              cid,
              String(d.senderId || viewerId),
              String(d.content || ''),
              d.replyToMessageId || null,
              d.reactions ? JSON.stringify(d.reactions) : null,
              d.mentions ? JSON.stringify(d.mentions) : null,
              d.mediaType || null,
              d.cloudinaryPublicId || null,
              d.b2FileId || null,
              d.b2FileName || null,
              d.bubbleStyle || null,
              d.expiresAt || null,
              d.isRead ? 1 : 0,
              String(d.createdAt || nowIso),
              String(d.updatedAt || d.createdAt || nowIso)
            );
          }
        }
      }
      const hydratedDesc = db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.conversation_id IN (${placeholders}) AND dm.message_id IS NULL
             AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
           ORDER BY m.created_at DESC LIMIT ?`
        )
        .all(...allowedIds, nowIso, safeLimit) as any[];
      rows = hydratedDesc.reverse();
    }

    const clearedMs = effectiveClearedAt ? new Date(effectiveClearedAt).getTime() : 0;
    const messages = rows
      .filter((r) => !isBlocked(viewerId, r.sender_id))
      .filter((r) => !clearedMs || new Date(r.created_at || 0).getTime() > clearedMs)
      .map(formatMessageRow)
      .filter(Boolean);

    const now = Date.now();
    const typingUserIds: string[] = [];
    for (const cId of allowedIds) {
      const tMap = typingStateMap.get(cId);
      if (tMap) {
        for (const [uId, exp] of tMap.entries()) {
          if (exp <= now) {
            tMap.delete(uId);
          } else if (uId !== viewerId) {
            typingUserIds.push(uId);
          }
        }
      }
    }

    return res.json({ messages, typingUserIds: Array.from(new Set(typingUserIds)) });
  } catch {
    return res.status(500).json({ error: 'Failed to list messages' });
  }
});

app.post('/api/messages/search', requireAuth, (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const { conversationId, candidateIds, otherUserId, query, page = 1, limit = 30 } = req.body || {};
    if (!conversationId && (!Array.isArray(candidateIds) || candidateIds.length === 0)) {
      return res.status(400).json({ error: 'conversationId is required' });
    }

    const allIds = Array.from(
      new Set([conversationId, ...(Array.isArray(candidateIds) ? candidateIds : [])].filter(Boolean))
    );
    const { allowedIds, unauthorized } = verifyCandidateConversationIds(allIds, viewerId, otherUserId);
    if (unauthorized) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const cleanQuery = String(query || '').trim().toLowerCase();
    if (!cleanQuery) {
      return res.json({ matches: [], total: 0, page: 1, limit: Number(limit) || 30, hasMore: false });
    }

    const placeholders = allowedIds.map(() => '?').join(',');
    const memberRows = db
      .prepare(`SELECT user_id, cleared_at FROM conversation_members WHERE conversation_id IN (${placeholders})`)
      .all(...allowedIds) as { user_id: string; cleared_at?: string | null }[];

    let effectiveClearedAt: string | null = null;
    for (const m of memberRows) {
      if (m.user_id === viewerId && m.cleared_at) {
        if (!effectiveClearedAt || new Date(m.cleared_at).getTime() > new Date(effectiveClearedAt).getTime()) {
          effectiveClearedAt = m.cleared_at;
        }
      }
    }
    const clearedMs = effectiveClearedAt ? new Date(effectiveClearedAt).getTime() : 0;
    const nowIso = new Date().toISOString();

    const rows = db
      .prepare(
        `SELECT m.* FROM messages m
         LEFT JOIN deleted_messages dm ON m.id = dm.message_id
         WHERE m.conversation_id IN (${placeholders})
           AND dm.message_id IS NULL
           AND COALESCE(m.media_type, '') != 'system'
           AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
         ORDER BY m.created_at DESC`
      )
      .all(...allowedIds, nowIso) as any[];

    const matchedRows = rows.filter((r) => {
      if (isBlocked(viewerId, r.sender_id)) return false;
      if (clearedMs && new Date(r.created_at || 0).getTime() <= clearedMs) return false;
      const searchable = stripMessageContentForSearch(r.content).toLowerCase();
      return searchable.includes(cleanQuery);
    });

    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const start = (safePage - 1) * safeLimit;
    const paged = matchedRows.slice(start, start + safeLimit).map(formatMessageRow).filter(Boolean);

    return res.json({
      matches: paged,
      total: matchedRows.length,
      page: safePage,
      limit: safeLimit,
      hasMore: start + paged.length < matchedRows.length,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to search messages' });
  }
});

app.post('/api/messages/media', requireAuth, (req, res) => {
  try {
    const viewerId = (req as any).authUserId as string;
    const { conversationId, candidateIds, otherUserId, type = 'media', page = 1, limit = 36 } = req.body || {};
    if (!conversationId && (!Array.isArray(candidateIds) || candidateIds.length === 0)) {
      return res.status(400).json({ error: 'conversationId is required' });
    }

    const filterType = String(type).trim().toLowerCase();
    if (!['media', 'links', 'docs'].includes(filterType)) {
      return res.status(400).json({ error: 'Invalid media filter type' });
    }

    const allIds = Array.from(
      new Set([conversationId, ...(Array.isArray(candidateIds) ? candidateIds : [])].filter(Boolean))
    );
    const { allowedIds, unauthorized } = verifyCandidateConversationIds(allIds, viewerId, otherUserId);
    if (unauthorized) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const placeholders = allowedIds.map(() => '?').join(',');
    const memberRows = db
      .prepare(`SELECT user_id, cleared_at FROM conversation_members WHERE conversation_id IN (${placeholders})`)
      .all(...allowedIds) as { user_id: string; cleared_at?: string | null }[];

    let effectiveClearedAt: string | null = null;
    for (const m of memberRows) {
      if (m.user_id === viewerId && m.cleared_at) {
        if (!effectiveClearedAt || new Date(m.cleared_at).getTime() > new Date(effectiveClearedAt).getTime()) {
          effectiveClearedAt = m.cleared_at;
        }
      }
    }
    const clearedMs = effectiveClearedAt ? new Date(effectiveClearedAt).getTime() : 0;
    const nowIso = new Date().toISOString();

    const rows = db
      .prepare(
        `SELECT m.* FROM messages m
         LEFT JOIN deleted_messages dm ON m.id = dm.message_id
         WHERE m.conversation_id IN (${placeholders})
           AND dm.message_id IS NULL
           AND COALESCE(m.media_type, '') != 'system'
           AND (m.expires_at IS NULL OR m.expires_at = '' OR m.expires_at > ?)
         ORDER BY m.created_at DESC`
      )
      .all(...allowedIds, nowIso) as any[];

    const items: any[] = [];
    for (const r of rows) {
      if (isBlocked(viewerId, r.sender_id)) continue;
      if (clearedMs && new Date(r.created_at || 0).getTime() <= clearedMs) continue;
      const content = String(r.content || '');
      const sender = getProfileCachedOrDb(r.sender_id);
      const senderName = sender?.display_name || sender?.username || 'User';

      if (filterType === 'media') {
        const img = parseMediaBracket(content, '[IMAGE:');
        if (img && img.url) {
          items.push({
            id: `${r.id}_img`,
            messageId: r.id,
            kind: 'image',
            url: img.url,
            caption: img.caption || '',
            senderId: r.sender_id,
            senderName,
            createdAt: r.created_at,
          });
          continue;
        }
        const vid = parseMediaBracket(content, '[VIDEO:');
        if (vid && vid.url) {
          items.push({
            id: `${r.id}_vid`,
            messageId: r.id,
            kind: 'video',
            url: vid.url,
            caption: vid.caption || '',
            senderId: r.sender_id,
            senderName,
            createdAt: r.created_at,
          });
        }
      } else if (filterType === 'links') {
        const text = stripMessageContentForSearch(content);
        if (!text) continue;
        const urlMatches = text.match(/https?:\/\/[^\s<>"'\])]+/gi);
        if (urlMatches) {
          urlMatches.forEach((rawUrl, idx) => {
            const cleaned = rawUrl.replace(/[.,!?;:]+$/, '');
            try {
              const parsed = new URL(cleaned);
              if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                items.push({
                  id: `${r.id}_lnk_${idx}`,
                  messageId: r.id,
                  url: parsed.toString(),
                  domain: parsed.hostname.replace(/^www\./i, ''),
                  snippet: text,
                  senderId: r.sender_id,
                  senderName,
                  createdAt: r.created_at,
                });
              }
            } catch {}
          });
        }
      } else if (filterType === 'docs') {
        const docBracket = parseDocBracket(content);
        if (docBracket && docBracket.url) {
          items.push({
            id: `${r.id}_doc`,
            messageId: r.id,
            url: docBracket.url,
            fileName: r.b2_file_name || docBracket.fileName || 'Document',
            senderId: r.sender_id,
            senderName,
            createdAt: r.created_at,
          });
          continue;
        }
        if ((r.media_type === 'file' || r.media_type === 'doc') && r.b2_file_id) {
          items.push({
            id: `${r.id}_b2doc`,
            messageId: r.id,
            url: `/api/media/file/${encodeURIComponent(r.b2_file_id)}`,
            fileName: r.b2_file_name || r.b2_file_id || 'Document',
            senderId: r.sender_id,
            senderName,
            createdAt: r.created_at,
          });
          continue;
        }
        const text = stripMessageContentForSearch(content);
        const urlMatches = text ? text.match(/https?:\/\/[^\s<>"'\])]+/gi) : null;
        if (urlMatches) {
          urlMatches.forEach((rawUrl, idx) => {
            const cleaned = rawUrl.replace(/[.,!?;:]+$/, '');
            if (isDocUrl(cleaned)) {
              try {
                const parsed = new URL(cleaned);
                const segs = parsed.pathname.split('/').filter(Boolean);
                const fileName = decodeURIComponent(segs[segs.length - 1] || 'Document');
                items.push({
                  id: `${r.id}_urldoc_${idx}`,
                  messageId: r.id,
                  url: parsed.toString(),
                  fileName,
                  senderId: r.sender_id,
                  senderName,
                  createdAt: r.created_at,
                });
              } catch {}
            }
          });
        }
      }
    }

    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(Math.max(Number(limit) || 36, 1), 100);
    const start = (safePage - 1) * safeLimit;
    const paged = items.slice(start, start + safeLimit);

    return res.json({
      items: paged,
      total: items.length,
      page: safePage,
      limit: safeLimit,
      hasMore: start + paged.length < items.length,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to load shared media' });
  }
});

app.post('/api/messages/mark-read', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch {}
    }
    const { conversationId, otherUserId } = body || {};
    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId required' });
    }

    const member = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!member) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE messages SET is_read = 1 WHERE conversation_id = ? AND sender_id != ?').run(
      conversationId,
      authUserId
    );
    const unreadMsgs = db
      .prepare('SELECT id FROM messages WHERE conversation_id = ? AND sender_id != ?')
      .all(conversationId, authUserId) as { id: string }[];
    const readStmt = db.prepare(
      'INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?, ?, ?)'
    );
    for (const m of unreadMsgs) {
      readStmt.run(m.id, authUserId, nowIso);
    }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Failed to mark messages as read' });
  }
});

app.post('/api/messages/delete', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch {}
    }
    const { conversationId, messageId } = body || {};
    if (!messageId || typeof messageId !== 'string') {
      return res.status(400).json({ error: 'messageId required' });
    }

    const nowIso = new Date().toISOString();
    const targetRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as any;
    const resolvedConvId = targetRow?.conversation_id || (typeof conversationId === 'string' ? conversationId : '');

    if (targetRow) {
      const memberRow = db
        .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
        .get(targetRow.conversation_id, authUserId);
      if (!memberRow) {
        return res.status(403).json({ error: 'You are not a member of this conversation.' });
      }
      hardDeleteMessageRows([targetRow]);
    } else {
      db.prepare('INSERT OR IGNORE INTO deleted_messages (message_id, deleted_at) VALUES (?, ?)').run(messageId, nowIso);
    }

    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(messageId)) {
      await fsRestSetOrPatchDoc(
        fbToken,
        `users/${authUserId}/deleted_messages/${messageId}`,
        {
          messageId,
          ...(resolvedConvId ? { conversationId: resolvedConvId.slice(0, 128) } : {}),
        },
        { serverTimestampKeys: ['deletedAt'] }
      ).catch(() => false);
      if (resolvedConvId && /^[a-zA-Z0-9_-]{1,128}$/.test(resolvedConvId)) {
        void fsRestDeleteDoc(fbToken, `users/${authUserId}/inbox/${resolvedConvId}/messages/${messageId}`).catch(() => false);
      }
    }

    return res.json({ success: true, messageId, conversationId: resolvedConvId || conversationId });
  } catch {
    return res.status(500).json({ error: 'Failed to delete message' });
  }
});

app.post('/api/messages/clear', requireAuth, async (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch {}
    }
    const { conversationId, otherUserId } = body || {};
    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId required' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const clearedAt = getClearedAtWatermark(conversationId);
    db.prepare('UPDATE conversation_members SET cleared_at = ? WHERE conversation_id = ? AND user_id = ?').run(
      clearedAt,
      conversationId,
      authUserId
    );

    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(conversationId)) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${authUserId}/inbox/${conversationId}`,
        { clearedAt },
        { updateMask: ['clearedAt', 'updatedAt'], timestampKeys: [], serverTimestampKeys: ['updatedAt'] }
      ).catch(() => false);
    }

    return res.json({ success: true, conversationId, clearedAt });
  } catch {
    return res.status(500).json({ error: 'Failed to clear conversation messages' });
  }
});

// ====================================================================
// MESSAGE TRANSLATION ENDPOINT (All 106+ Languages via Gemini + Auto Key Rotation & Recycling)
// ====================================================================
const translationCache = new Map<string, { translatedText: string; detectedLanguage: string }>();
const TRANSLATION_CACHE_MAX = 1500;

interface GeminiKeySlot {
  index: number;
  label: string;
  apiKey: string;
  client: GoogleGenAI;
  cooldownUntil: number;
  consecutiveFailures: number;
  lastErrorStatus?: number;
}

const RATE_LIMIT_COOLDOWN_MS = 65_000;
const TRANSIENT_COOLDOWN_MS = 20_000;
const AUTH_ERROR_COOLDOWN_MS = 10 * 60_000;

let geminiKeySlots: GeminiKeySlot[] | null = null;
let geminiKeySignature = '';
let activeGeminiKeyCursor = 0;

function extractTokensFromEnvValue(rawVal: string | undefined, target: string[]) {
  if (!rawVal || typeof rawVal !== 'string') return;
  let cleaned = rawVal.trim();
  if (!cleaned) return;

  // Strip surrounding single/double quotes if pasted in Render/dashboard UI
  cleaned = cleaned.replace(/^['"]+|['"]+$/g, '').trim();
  // Strip accidental "ENV_NAME=" prefix if pasted into the value field
  cleaned = cleaned.replace(/^[A-Za-z0-9_ ]+\s*=\s*/, '').trim();
  cleaned = cleaned.replace(/^['"]+|['"]+$/g, '').trim();
  if (!cleaned) return;

  for (const part of cleaned.split(/[\s,;]+/)) {
    const token = part.replace(/^['"]+|['"]+$/g, '').trim();
    if (!token || token.length < 16) continue;
    const lower = token.toLowerCase();
    if (lower.startsWith('your_') || lower.startsWith('replace_') || lower === 'undefined' || lower === 'null') {
      continue;
    }
    target.push(token);
  }
}

function collectGeminiTranslationKeys(): string[] {
  const rawKeys: string[] = [];

  for (let i = 1; i <= 20; i++) {
    extractTokensFromEnvValue(process.env[`GEMINI_API_KEY_${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`GEMINI_API_KEY${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`GEMINI_KEY_${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`GEMINI_KEY${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`GOOGLE_API_KEY_${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`GOOGLE_API_KEY${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`VITE_GEMINI_API_KEY_${i}`], rawKeys);
    extractTokensFromEnvValue(process.env[`VITE_GEMINI_API_KEY${i}`], rawKeys);
  }

  extractTokensFromEnvValue(process.env.GEMINI_API_KEYS, rawKeys);
  extractTokensFromEnvValue(process.env.GEMINI_KEYS, rawKeys);
  extractTokensFromEnvValue(process.env.GEMINI_API_KEY, rawKeys);
  extractTokensFromEnvValue(process.env.GEMINI_KEY, rawKeys);
  extractTokensFromEnvValue(process.env.GOOGLE_API_KEY, rawKeys);
  extractTokensFromEnvValue(process.env.VITE_GEMINI_API_KEY, rawKeys);

  // Fallback scan for any case-insensitive Gemini API key env var added on Render
  for (const [envName, envVal] of Object.entries(process.env)) {
    if (
      /gemini.*key/i.test(envName) &&
      !/firebase|cloudinary|admob|oauth|secret/i.test(envName)
    ) {
      extractTokensFromEnvValue(envVal, rawKeys);
    }
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const key of rawKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(key);
    }
  }
  return unique;
}

function getGeminiKeySlots(): GeminiKeySlot[] {
  const keys = collectGeminiTranslationKeys();
  const nextSignature = keys.join('|');

  if (geminiKeySlots && geminiKeySlots.length > 0 && geminiKeySignature === nextSignature) {
    return geminiKeySlots;
  }

  if (keys.length === 0) {
    const err: any = new Error(
      'Translation requires a Gemini API key (GEMINI_API_KEY or GEMINI_API_KEY_1..6) in environment variables.'
    );
    err.statusCode = 503;
    throw err;
  }

  geminiKeySignature = nextSignature;
  geminiKeySlots = keys.map((apiKey, idx) => ({
    index: idx,
    label: `Key#${idx + 1}(...${apiKey.slice(-4)})`,
    apiKey,
    client: new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    }),
    cooldownUntil: 0,
    consecutiveFailures: 0,
  }));
  activeGeminiKeyCursor = 0;
  console.log(`[Translation] Loaded ${geminiKeySlots.length} Gemini API key(s) for auto-rotation.`);

  return geminiKeySlots;
}

function parseRetryDelayMs(err: any): number | null {
  const msg = String(err?.message || '');
  const match = msg.match(/retry\s*(?:in|after|delay)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s/i);
  if (match) {
    const secs = parseFloat(match[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(10 * 60_000, Math.max(15_000, Math.ceil(secs * 1000) + 1500));
    }
  }
  return null;
}

function classifyGeminiKeyError(err: any): {
  rotatable: boolean;
  isQuota: boolean;
  isAuth: boolean;
  status: number;
  cooldownMs: number;
} {
  const status = Number(err?.statusCode || err?.status || 500);
  const msg = String(err?.message || '');
  const lower = msg.toLowerCase();

  const isQuota =
    status === 429 ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests');

  const isAuth =
    status === 401 ||
    status === 403 ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    lower.includes('api key not valid') ||
    lower.includes('api_key_expired') ||
    lower.includes('api key expired') ||
    lower.includes('invalid api key') ||
    (status === 400 && lower.includes('api key'));

  const isTransient =
    status === 404 ||
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    lower.includes('high demand') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('network');

  if (isQuota) {
    return {
      rotatable: true,
      isQuota: true,
      isAuth: false,
      status: 429,
      cooldownMs: parseRetryDelayMs(err) ?? RATE_LIMIT_COOLDOWN_MS,
    };
  }
  if (isAuth) {
    return {
      rotatable: true,
      isQuota: false,
      isAuth: true,
      status,
      cooldownMs: AUTH_ERROR_COOLDOWN_MS,
    };
  }
  if (isTransient) {
    return {
      rotatable: true,
      isQuota: false,
      isAuth: false,
      status,
      cooldownMs: TRANSIENT_COOLDOWN_MS,
    };
  }

  return {
    rotatable: true,
    isQuota: false,
    isAuth: false,
    status,
    cooldownMs: TRANSIENT_COOLDOWN_MS,
  };
}

async function callGeminiTranslateModel(
  client: GoogleGenAI,
  targetDescriptor: string,
  cleanCode: string,
  cleanText: string
) {
  const prompt = `Target language: ${targetDescriptor} (code: ${cleanCode || 'auto'})\n\nMessage:\n${cleanText}`;
  const sysInstr =
    'You are an accurate real-time chat translator supporting all 106+ world languages, Hinglish/romanized text, casual chat slang, and formal speech. Translate the provided chat message naturally into the exact requested target language while preserving emojis, formatting, line breaks, @mentions, and URLs. If the message is already in the target language, return it cleanly as-is. Respond strictly with valid JSON matching the schema.';
  const schema = {
    type: Type.OBJECT,
    properties: {
      translatedText: {
        type: Type.STRING,
        description: 'The translated chat message in the target language.',
      },
      detectedLanguage: {
        type: Type.STRING,
        description: 'The detected source language name in English.',
      },
    },
    required: ['translatedText', 'detectedLanguage'],
  };

  try {
    return await client.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction: sysInstr,
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
    });
  } catch (primaryErr: any) {
    const pStatus = Number(primaryErr?.statusCode || primaryErr?.status || 500);
    const pMsg = String(primaryErr?.message || '');
    const pLower = pMsg.toLowerCase();
    const shouldTryFallbackModel =
      pStatus === 503 ||
      pStatus === 404 ||
      pMsg.includes('UNAVAILABLE') ||
      pMsg.includes('NOT_FOUND') ||
      pLower.includes('high demand') ||
      pLower.includes('model');

    if (!shouldTryFallbackModel) {
      throw primaryErr;
    }

    return await client.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: prompt,
      config: {
        systemInstruction: sysInstr,
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
    });
  }
}

async function generateTranslationWithRotation(
  targetDescriptor: string,
  cleanCode: string,
  cleanText: string
) {
  const slots = getGeminiKeySlots();
  const total = slots.length;
  const now = Date.now();

  // Recycle any keys whose cooldown has finished
  for (const slot of slots) {
    if (slot.cooldownUntil > 0 && slot.cooldownUntil <= now) {
      slot.cooldownUntil = 0;
    }
  }

  // Build candidate order starting from current active cursor, prioritizing ready keys,
  // then cooled-down keys ordered by earliest cooldownUntil (recycled fallback).
  const orderedIndices: number[] = [];
  for (let offset = 0; offset < total; offset++) {
    orderedIndices.push((activeGeminiKeyCursor + offset) % total);
  }
  const readyIndices = orderedIndices.filter((idx) => slots[idx].cooldownUntil <= now);
  const coolingIndices = orderedIndices
    .filter((idx) => slots[idx].cooldownUntil > now)
    .sort((a, b) => slots[a].cooldownUntil - slots[b].cooldownUntil);

  const attemptOrder = readyIndices.length > 0 ? [...readyIndices, ...coolingIndices] : coolingIndices;
  let lastError: any = null;

  for (const idx of attemptOrder) {
    const slot = slots[idx];
    if (readyIndices.length > 0 && slot.cooldownUntil > Date.now()) {
      continue;
    }
    if (readyIndices.length === 0 && slot.cooldownUntil > Date.now()) {
      const waitMs = slot.cooldownUntil - Date.now();
      if (waitMs > 0 && waitMs <= 2500) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    try {
      const response = await callGeminiTranslateModel(slot.client, targetDescriptor, cleanCode, cleanText);

      // Success: stick to this healthy key and reset its failure counters
      slot.cooldownUntil = 0;
      slot.consecutiveFailures = 0;
      slot.lastErrorStatus = undefined;
      activeGeminiKeyCursor = idx;
      return response;
    } catch (err: any) {
      lastError = err;
      const info = classifyGeminiKeyError(err);

      slot.consecutiveFailures += 1;
      slot.lastErrorStatus = info.status;
      slot.cooldownUntil = Date.now() + info.cooldownMs;
      activeGeminiKeyCursor = (idx + 1) % total;

      console.warn(
        `[Translation Key Rotate] ${slot.label} hit status=${info.status} (quota=${info.isQuota}, auth=${info.isAuth}): ${String(err?.message || '').slice(0, 180)}. Switching to next key & recycling after ${Math.round(info.cooldownMs / 1000)}s.`
      );
    }
  }

  throw lastError || new Error('All Gemini translation API keys are temporarily unavailable.');
}

app.post('/api/messages/translate', requireAuth, async (req, res) => {
  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }

    const { text, targetLangCode, targetLangName, targetNativeName } = body || {};
    const cleanText = typeof text === 'string' ? text.trim() : '';
    const cleanCode = typeof targetLangCode === 'string' ? targetLangCode.trim().slice(0, 24) : '';
    const cleanName = typeof targetLangName === 'string' ? targetLangName.trim().slice(0, 80) : '';
    const cleanNative =
      typeof targetNativeName === 'string' ? targetNativeName.trim().slice(0, 80) : '';

    if (!cleanText) {
      return res.status(400).json({ error: 'Message text is required for translation.' });
    }
    if (cleanText.length > 4000) {
      return res.status(400).json({ error: 'Message is too long to translate (max 4000 characters).' });
    }
    if (!cleanCode && !cleanName) {
      return res.status(400).json({ error: 'Target language is required.' });
    }

    const cacheKey = `${cleanCode.toLowerCase() || cleanName.toLowerCase()}::${cleanText}`;
    const cached = translationCache.get(cacheKey);
    if (cached) {
      return res.json({
        success: true,
        translatedText: cached.translatedText,
        detectedLanguage: cached.detectedLanguage,
        targetLangCode: cleanCode || cleanName,
        cached: true,
      });
    }

    const targetDescriptor = [cleanName || cleanCode, cleanNative && cleanNative !== cleanName ? cleanNative : null]
      .filter(Boolean)
      .join(' / ');

    const response = await generateTranslationWithRotation(targetDescriptor, cleanCode, cleanText);

    const rawJson = (response.text ?? '{}')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    let parsed: { translatedText?: string; detectedLanguage?: string } = {};
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      parsed = { translatedText: rawJson || cleanText, detectedLanguage: 'Detected' };
    }

    const translatedText =
      typeof parsed.translatedText === 'string' && parsed.translatedText.trim()
        ? parsed.translatedText.trim()
        : cleanText;
    const detectedLanguage =
      typeof parsed.detectedLanguage === 'string' && parsed.detectedLanguage.trim()
        ? parsed.detectedLanguage.trim()
        : 'Auto';

    if (translationCache.size >= TRANSLATION_CACHE_MAX) {
      const oldestKey = translationCache.keys().next().value;
      if (oldestKey !== undefined) translationCache.delete(oldestKey);
    }
    translationCache.set(cacheKey, { translatedText, detectedLanguage });

    return res.json({
      success: true,
      translatedText,
      detectedLanguage,
      targetLangCode: cleanCode || cleanName,
      cached: false,
    });
  } catch (err: any) {
    const status = Number(err?.statusCode || err?.status || 500);
    const msg = String(err?.message || 'Failed to translate message');
    console.warn(`[Translation Error] status=${status} msg=${msg.slice(0, 240)}`);
    if (status === 503) {
      return res.status(503).json({ error: msg });
    }
    if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      return res.status(429).json({
        error: 'Translation quota limit reached across all configured keys. Please wait a moment and try again.',
      });
    }
    if (status === 400 || status === 401 || status === 403 || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
      return res.status(502).json({
        error: 'Translation API key rejected by Gemini. Verify the API key values (no extra quotes/spaces) in your environment variables.',
      });
    }
    return res.status(500).json({ error: msg });
  }
});

app.post('/api/conversations/delete', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch {}
    }
    const { conversationId, otherUserId } = body || {};
    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId required' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    const existingConv = db.prepare('SELECT id FROM conversations WHERE id = ? LIMIT 1').get(conversationId);
    if (!memberRow && existingConv) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nowIso = new Date().toISOString();
    const clearedAt = getClearedAtWatermark(conversationId);

    db.prepare('INSERT OR REPLACE INTO deleted_conversations (user_id, conversation_id, deleted_at) VALUES (?, ?, ?)').run(
      authUserId,
      conversationId,
      nowIso
    );
    if (memberRow) {
      db.prepare(
        'UPDATE conversation_members SET is_pinned = 0, pinned_at = NULL, cleared_at = ? WHERE conversation_id = ? AND user_id = ?'
      ).run(clearedAt, conversationId, authUserId);
    }

    const fbToken = resolveEffectiveFbToken(req, authUserId);
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(conversationId)) {
      void fsRestSetOrPatchDoc(
        fbToken,
        `users/${authUserId}/inbox/${conversationId}`,
        { clearedAt },
        { updateMask: ['clearedAt', 'updatedAt'], timestampKeys: [], serverTimestampKeys: ['updatedAt'] }
      ).catch(() => false);
    }

    return res.json({ success: true, conversationId });
  } catch {
    return res.status(500).json({ error: 'Failed to delete conversation' });
  }
});

// Disappearing Messages setting (either member in 1-to-1 can change; applies only to NEW messages)
app.post('/api/conversations/disappearing', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, seconds, otherUserId } = req.body || {};
    const numSeconds = Number(seconds);

    if (!conversationId || typeof conversationId !== 'string' || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversationId is required.' });
    }
    if (!Number.isInteger(numSeconds) || !VALID_DISAPPEARING_SECONDS.has(numSeconds)) {
      return res.status(400).json({ error: 'Invalid disappearing duration.' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE conversations SET disappearing_seconds = ?, updated_at = ? WHERE id = ?').run(
      numSeconds,
      nowIso,
      conversationId
    );

    const actorProfile = getProfileCachedOrDb(authUserId);
    const actorName = actorProfile?.display_name || actorProfile?.username || 'User';
    const sysText =
      numSeconds > 0
        ? `${actorName} turned on disappearing messages: ${formatDisappearingLabel(numSeconds)}`
        : `${actorName} turned off disappearing messages`;

    const sysId = `sys_${generateUUID()}`;
    db.prepare(`
      INSERT INTO messages (
        id, conversation_id, sender_id, content, media_type, is_read, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'system', 1, ?, ?)
    `).run(sysId, conversationId, authUserId, sysText, nowIso, nowIso);

    const systemMessage = formatMessageRow(db.prepare('SELECT * FROM messages WHERE id = ?').get(sysId));
    const updatedConv = buildConversationObject(conversationId, authUserId);

    return res.json({
      success: true,
      conversationId,
      disappearingSeconds: numSeconds,
      systemMessage,
      conversation: updatedConv,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update disappearing messages setting' });
  }
});

// Per-user, per-conversation Chat Theme GET/PUT routes (stored in conversation_members.theme_id; NULL = Default)
app.get('/api/conversations/:id/theme', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const conversationId = String(req.params.id || '').trim();
    const otherUserId =
      typeof req.query?.otherUserId === 'string' && req.query.otherUserId.trim()
        ? req.query.otherUserId.trim()
        : undefined;

    if (!conversationId || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversation id is required.' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const convThemeRow = db
      .prepare('SELECT theme_id FROM conversations WHERE id = ? LIMIT 1')
      .get(conversationId) as { theme_id?: string | null } | undefined;
    const rawConvTheme = convThemeRow?.theme_id ? String(convThemeRow.theme_id).trim() : '';
    const rawMemberTheme = memberRow.theme_id ? String(memberRow.theme_id).trim() : '';
    const resolvedThemeId =
      rawConvTheme && rawConvTheme !== 'default' && VALID_CHAT_THEMES.has(rawConvTheme)
        ? rawConvTheme
        : rawMemberTheme && rawMemberTheme !== 'default' && VALID_CHAT_THEMES.has(rawMemberTheme)
        ? rawMemberTheme
        : 'default';

    return res.json({
      conversationId,
      themeId: resolvedThemeId,
      theme_id: resolvedThemeId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load chat theme' });
  }
});

app.put('/api/conversations/:id/theme', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const conversationId = String(req.params.id || '').trim();
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const { themeId, theme_id, id, otherUserId } = body || {};
    const rawThemeInput = themeId !== undefined ? themeId : theme_id !== undefined ? theme_id : id;

    if (!conversationId || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversation id is required.' });
    }

    let resolvedThemeId: string;
    let dbThemeValue: string | null;

    if (rawThemeInput === null) {
      resolvedThemeId = 'default';
      dbThemeValue = null;
    } else if (typeof rawThemeInput === 'string') {
      const cleanTheme = rawThemeInput.trim();
      if (!cleanTheme || cleanTheme === 'default') {
        resolvedThemeId = 'default';
        dbThemeValue = null;
      } else if (VALID_CHAT_THEMES.has(cleanTheme)) {
        resolvedThemeId = cleanTheme;
        dbThemeValue = cleanTheme;
      } else {
        return res.status(400).json({ error: 'Invalid chat theme ID.' });
      }
    } else {
      return res.status(400).json({ error: 'Invalid chat theme ID.' });
    }

    const memberRow = ensureConversationMemberForAction(
      conversationId,
      authUserId,
      typeof otherUserId === 'string' ? otherUserId.trim() : undefined
    );
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE conversations SET theme_id = ?, updated_at = ? WHERE id = ?').run(
      resolvedThemeId,
      nowIso,
      conversationId
    );
    db.prepare('UPDATE conversation_members SET theme_id = ? WHERE conversation_id = ?').run(
      dbThemeValue,
      conversationId
    );

    return res.json({
      success: true,
      conversationId,
      themeId: resolvedThemeId,
      theme_id: resolvedThemeId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update chat theme' });
  }
});

// Shared conversation theme POST endpoint (backwards compatible)
app.post('/api/conversations/theme', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, themeId, theme_id, otherUserId } = req.body || {};
    const rawInput = themeId !== undefined ? themeId : theme_id;

    if (!conversationId || typeof conversationId !== 'string' || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversationId is required.' });
    }

    let resolvedThemeId = 'default';
    let dbThemeValue: string | null = null;
    if (rawInput !== null && rawInput !== undefined) {
      if (typeof rawInput !== 'string') {
        return res.status(400).json({ error: 'Invalid chat theme ID.' });
      }
      const cleanTheme = rawInput.trim();
      if (cleanTheme && cleanTheme !== 'default') {
        if (!VALID_CHAT_THEMES.has(cleanTheme)) {
          return res.status(400).json({ error: 'Invalid chat theme ID.' });
        }
        resolvedThemeId = cleanTheme;
        dbThemeValue = cleanTheme;
      }
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE conversations SET theme_id = ?, updated_at = ? WHERE id = ?').run(
      resolvedThemeId,
      nowIso,
      conversationId
    );
    db.prepare('UPDATE conversation_members SET theme_id = ? WHERE conversation_id = ?').run(
      dbThemeValue,
      conversationId
    );

    return res.json({
      success: true,
      conversationId,
      themeId: resolvedThemeId,
      theme_id: resolvedThemeId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update chat theme' });
  }
});

app.get('/api/me/bubble-style', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const id = getProfileBubbleStyle(authUserId);
    return res.json({ id });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load chat bubble style' });
  }
});

app.put('/api/me/bubble-style', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const id = body?.id;
    if (typeof id !== 'string' || !isValidBubbleId(id)) {
      return res.status(400).json({ error: 'Invalid bubble style id' });
    }

    ensureProfileRecord(authUserId);
    const savedId = updateProfileBubbleStyle(authUserId, id);
    const refreshed = getProfileById(authUserId);
    if (refreshed) {
      serverProfilesStore.set(authUserId, refreshed);
    }

    const refreshedSessionToken = refreshSessionTokenForBubbleStyle(
      (req as any).currentSessionToken,
      authUserId
    );

    return res.json({
      success: true,
      id: savedId,
      ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update chat bubble style' });
  }
});

app.post('/api/conversations/pin', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, messageId } = req.body || {};

    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId is required.' });
    }

    const memberRow = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
      .get(conversationId, authUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const cleanMessageId =
      typeof messageId === 'string' && messageId.trim() ? messageId.trim().slice(0, 128) : null;

    if (cleanMessageId) {
      const msgRow = db
        .prepare(
          `SELECT m.id FROM messages m
           LEFT JOIN deleted_messages dm ON m.id = dm.message_id
           WHERE m.id = ? AND m.conversation_id = ? AND dm.message_id IS NULL
           LIMIT 1`
        )
        .get(cleanMessageId, conversationId);
      if (!msgRow) {
        return res.status(404).json({ error: 'Message not found in this conversation.' });
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE conversations SET pinned_message_id = ?, updated_at = ? WHERE id = ?').run(
      cleanMessageId,
      nowIso,
      conversationId
    );

    return res.json({
      success: true,
      conversationId,
      pinnedMessageId: cleanMessageId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update pinned message' });
  }
});

// Per-user Pin / Unpin Conversation in chat list (max 3 pinned)
app.post('/api/conversations/pin-chat', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, pinned, otherUserId } = req.body || {};

    if (!conversationId || typeof conversationId !== 'string' || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversationId is required.' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const nextPinned = Boolean(pinned);
    if (nextPinned) {
      const currentPinnedCount = countUserPinnedConversations(authUserId, conversationId);
      if (currentPinnedCount >= MAX_PINNED_CONVERSATIONS) {
        return res.status(400).json({
          error: 'You can pin up to 3 chats',
          code: 'MAX_PINNED_REACHED',
          maxPinned: MAX_PINNED_CONVERSATIONS,
        });
      }
    }

    const pinnedAt = nextPinned ? new Date().toISOString() : null;
    db.prepare('UPDATE conversation_members SET is_pinned = ?, pinned_at = ? WHERE conversation_id = ? AND user_id = ?').run(
      nextPinned ? 1 : 0,
      pinnedAt,
      conversationId,
      authUserId
    );

    return res.json({
      success: true,
      conversationId,
      isPinned: nextPinned,
      pinnedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update conversation pin state' });
  }
});

// Per-user Mute / Unmute Conversation
app.post('/api/conversations/mute', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, duration = 'off', otherUserId } = req.body || {};
    const cleanDuration = String(duration).trim();

    if (!conversationId || typeof conversationId !== 'string' || conversationId === OFFICIAL_CHAT_ID) {
      return res.status(400).json({ error: 'Valid conversationId is required.' });
    }
    if (!VALID_CONV_MUTE_DURATIONS.has(cleanDuration)) {
      return res.status(400).json({ error: 'Invalid mute duration.' });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const { isMutedAlways, mutedUntil } = computeConvMuteValues(cleanDuration);
    db.prepare(
      'UPDATE conversation_members SET is_muted_always = ?, muted_until = ? WHERE conversation_id = ? AND user_id = ?'
    ).run(isMutedAlways, mutedUntil, conversationId, authUserId);

    return res.json({
      success: true,
      conversationId,
      isMutedAlways: Boolean(isMutedAlways),
      mutedUntil,
      isMuted: Boolean(isMutedAlways || mutedUntil),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update conversation mute state' });
  }
});

// Per-user Clear Chat (hides older messages for this user only; keeps conversation in list)
app.post('/api/conversations/clear', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationId, otherUserId } = req.body || {};

    if (!conversationId || typeof conversationId !== 'string') {
      return res.status(400).json({ error: 'conversationId is required.' });
    }

    if (conversationId === OFFICIAL_CHAT_ID) {
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO official_chat_user_state (user_id, cleared_at, last_read_at, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          cleared_at = excluded.cleared_at,
          last_read_at = excluded.last_read_at,
          updated_at = excluded.updated_at
      `).run(authUserId, nowIso, nowIso, nowIso);
      return res.json({ success: true, conversationId, clearedAt: nowIso });
    }

    const memberRow = ensureConversationMemberForAction(conversationId, authUserId, otherUserId);
    if (!memberRow) {
      return res.status(403).json({ error: 'You are not a member of this conversation.' });
    }

    const clearedAt = getClearedAtWatermark(conversationId);
    db.prepare('UPDATE conversation_members SET cleared_at = ? WHERE conversation_id = ? AND user_id = ?').run(
      clearedAt,
      conversationId,
      authUserId
    );

    return res.json({ success: true, conversationId, clearedAt });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to clear conversation' });
  }
});

function runSqliteTx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

// Batch Pin / Unpin Conversations (single request for multi-select; respects max 3 pinned limit)
app.post('/api/conversations/batch/pin', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationIds, pinned, otherUserIds } = req.body || {};
    if (!Array.isArray(conversationIds) || conversationIds.length === 0) {
      return res.status(400).json({ error: 'conversationIds array is required.' });
    }

    const uniqueIds = Array.from(
      new Set(
        conversationIds
          .filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== OFFICIAL_CHAT_ID)
          .slice(0, 100)
      )
    );
    const otherMap = otherUserIds && typeof otherUserIds === 'object' ? (otherUserIds as Record<string, string>) : {};
    const nextPinned = Boolean(pinned);

    const outcome = runSqliteTx(() => {
      const validIds: string[] = [];
      for (const convId of uniqueIds) {
        const mem = ensureConversationMemberForAction(convId, authUserId, otherMap[convId]);
        if (mem) validIds.push(convId);
      }

      if (!nextPinned) {
        const stmt = db.prepare('UPDATE conversation_members SET is_pinned = 0, pinned_at = NULL WHERE conversation_id = ? AND user_id = ?');
        for (const convId of validIds) stmt.run(convId, authUserId);
        return { pinnedIds: [] as string[], unpinnedIds: validIds, skippedIds: [] as string[], skippedCount: 0, maxReached: false };
      }

      let currentPinnedCount = countUserPinnedConversations(authUserId);
      const pinnedIds: string[] = [];
      const skippedIds: string[] = [];
      const baseNow = Date.now();
      const stmt = db.prepare('UPDATE conversation_members SET is_pinned = 1, pinned_at = ? WHERE conversation_id = ? AND user_id = ?');

      for (let i = 0; i < validIds.length; i++) {
        const convId = validIds[i];
        const existing = db
          .prepare('SELECT is_pinned FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
          .get(convId, authUserId) as { is_pinned?: number } | undefined;
        if (existing?.is_pinned) {
          pinnedIds.push(convId);
          continue;
        }
        if (currentPinnedCount >= MAX_PINNED_CONVERSATIONS) {
          skippedIds.push(convId);
          continue;
        }
        const pinnedAt = new Date(baseNow + i).toISOString();
        stmt.run(pinnedAt, convId, authUserId);
        currentPinnedCount++;
        pinnedIds.push(convId);
      }

      return {
        pinnedIds,
        unpinnedIds: [] as string[],
        skippedIds,
        skippedCount: skippedIds.length,
        maxReached: skippedIds.length > 0,
      };
    });

    if (nextPinned && outcome.pinnedIds.length === 0 && outcome.skippedCount > 0) {
      return res.status(400).json({
        error: 'You can pin up to 3 chats',
        code: 'MAX_PINNED_REACHED',
        maxPinned: MAX_PINNED_CONVERSATIONS,
        ...outcome,
      });
    }

    return res.json({
      success: true,
      ...outcome,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to batch pin conversations' });
  }
});

// Batch Mute / Unmute Conversations (single request for multi-select)
app.post('/api/conversations/batch/mute', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationIds, duration = 'off', otherUserIds } = req.body || {};
    const cleanDuration = String(duration).trim();

    if (!Array.isArray(conversationIds) || conversationIds.length === 0) {
      return res.status(400).json({ error: 'conversationIds array is required.' });
    }
    if (!VALID_CONV_MUTE_DURATIONS.has(cleanDuration)) {
      return res.status(400).json({ error: 'Invalid mute duration.' });
    }

    const uniqueIds = Array.from(
      new Set(
        conversationIds
          .filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== OFFICIAL_CHAT_ID)
          .slice(0, 100)
      )
    );
    const otherMap = otherUserIds && typeof otherUserIds === 'object' ? (otherUserIds as Record<string, string>) : {};
    const { isMutedAlways, mutedUntil } = computeConvMuteValues(cleanDuration);

    const updatedIds: string[] = [];
    runSqliteTx(() => {
      const stmt = db.prepare(
        'UPDATE conversation_members SET is_muted_always = ?, muted_until = ? WHERE conversation_id = ? AND user_id = ?'
      );
      for (const convId of uniqueIds) {
        const mem = ensureConversationMemberForAction(convId, authUserId, otherMap[convId]);
        if (!mem) continue;
        stmt.run(isMutedAlways, mutedUntil, convId, authUserId);
        updatedIds.push(convId);
      }
    });

    return res.json({
      success: true,
      updatedIds,
      isMutedAlways: Boolean(isMutedAlways),
      mutedUntil,
      isMuted: Boolean(isMutedAlways || mutedUntil),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to batch mute conversations' });
  }
});

// Batch Clear Conversations (single request for multi-select; per-user only)
app.post('/api/conversations/batch/clear', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationIds, otherUserIds } = req.body || {};
    if (!Array.isArray(conversationIds) || conversationIds.length === 0) {
      return res.status(400).json({ error: 'conversationIds array is required.' });
    }

    const uniqueIds = Array.from(
      new Set(
        conversationIds
          .filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== OFFICIAL_CHAT_ID)
          .slice(0, 100)
      )
    );
    const otherMap = otherUserIds && typeof otherUserIds === 'object' ? (otherUserIds as Record<string, string>) : {};
    const clearedIds: string[] = [];
    const clearedAtByConv: Record<string, string> = {};

    runSqliteTx(() => {
      const stmt = db.prepare('UPDATE conversation_members SET cleared_at = ? WHERE conversation_id = ? AND user_id = ?');
      for (const convId of uniqueIds) {
        const mem = ensureConversationMemberForAction(convId, authUserId, otherMap[convId]);
        if (!mem) continue;
        const watermark = getClearedAtWatermark(convId);
        stmt.run(watermark, convId, authUserId);
        clearedIds.push(convId);
        clearedAtByConv[convId] = watermark;
      }
    });

    return res.json({ success: true, clearedIds, clearedAtByConv });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to batch clear conversations' });
  }
});

// Batch Delete Conversations (single request for multi-select; per-user only)
app.post('/api/conversations/batch/delete', requireAuth, (req, res) => {
  try {
    const authUserId = (req as any).authUserId as string;
    const { conversationIds } = req.body || {};
    if (!Array.isArray(conversationIds) || conversationIds.length === 0) {
      return res.status(400).json({ error: 'conversationIds array is required.' });
    }

    const uniqueIds = Array.from(
      new Set(
        conversationIds
          .filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== OFFICIAL_CHAT_ID)
          .slice(0, 100)
      )
    );
    const nowIso = new Date().toISOString();
    const deletedIds: string[] = [];

    runSqliteTx(() => {
      const delStmt = db.prepare(
        'INSERT OR REPLACE INTO deleted_conversations (user_id, conversation_id, deleted_at) VALUES (?, ?, ?)'
      );
      const memStmt = db.prepare(
        'UPDATE conversation_members SET is_pinned = 0, pinned_at = NULL, cleared_at = ? WHERE conversation_id = ? AND user_id = ?'
      );
      for (const convId of uniqueIds) {
        const mem = db
          .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
          .get(convId, authUserId);
        delStmt.run(authUserId, convId, nowIso);
        if (mem) {
          const watermark = getClearedAtWatermark(convId);
          memStmt.run(watermark, convId, authUserId);
        }
        deletedIds.push(convId);
      }
    });

    return res.json({ success: true, deletedIds });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to batch delete conversations' });
  }
});

// ====================================================================
// PROBLEM REPORTS ENDPOINT (SQLite Backed)
// ====================================================================
const reportCreateRateBuckets = new Map<string, number[]>();
const REPORT_CREATE_RATE_MAX = 10;
const REPORT_CREATE_RATE_WINDOW_MS = 10 * 60_000;

function reportCreateRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anonymous');
  const now = Date.now();
  const windowStart = now - REPORT_CREATE_RATE_WINDOW_MS;
  const timestamps = (reportCreateRateBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (timestamps.length >= REPORT_CREATE_RATE_MAX) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + REPORT_CREATE_RATE_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: 'Too many reports submitted. Please wait before trying again.',
      retryAfterSeconds: retryAfterSec,
    });
  }
  timestamps.push(now);
  reportCreateRateBuckets.set(key, timestamps);
  return next();
}

app.post('/api/reports/create', requireAuth, reportCreateRateLimiter, async (req, res) => {
  try {
    const userId = String((req as any).authUserId || '').trim();
    const { category, description } = req.body || {};
    if (!description || !String(description).trim()) {
      return res.status(400).json({ error: 'Please describe the problem.' });
    }
    const id = generateUUID();
    const nowIso = new Date().toISOString();
    const cleanCat = String(category || 'Bug').trim().slice(0, 64) || 'Bug';
    const cleanDesc = String(description).trim().slice(0, 3000);
    db.prepare(
      'INSERT INTO problem_reports (id, user_id, category, description, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, userId, cleanCat, cleanDesc, 'submitted', nowIso);

    const fbToken = resolveHeaderOrCachedFbToken(req, userId);
    if (fbToken && /^[a-zA-Z0-9_-]{1,128}$/.test(userId)) {
      await fsRestSetOrPatchDoc(
        fbToken,
        `problem_reports/${id}`,
        {
          id,
          userId,
          category: cleanCat,
          description: cleanDesc,
          status: 'submitted',
        },
        { serverTimestampKeys: ['createdAt'], createOnly: true }
      ).catch(() => false);
    }

    return res.json({ success: true, reportId: id });
  } catch {
    return res.status(500).json({ error: 'Failed to submit problem report' });
  }
});

// ====================================================================
// USER ID / PROFILE SAFETY REPORTS ENDPOINTS (SQLite Backed)
// ====================================================================
app.post('/api/reports/user', requireAuth, (req, res) => {
  try {
    const reporterId = (req as any).authUserId as string;
    const {
      reportId: clientReportId,
      reportedUserId,
      reportedUsername,
      reportedDisplayName,
      category,
      details,
      source,
      conversationId,
      familyId,
      familyName,
      alsoBlocked,
      reportedMessageId,
      reportedMessageContent,
      reportedMessageMediaUrl,
      targetType,
    } = req.body || {};

    const safeTargetType =
      targetType === 'family' || source === 'family_profile'
        ? 'family'
        : cleanTextCheck(reportedMessageId)
          ? 'message'
          : 'user';

    function cleanTextCheck(v: unknown) {
      return typeof v === 'string' && v.trim().length > 0;
    }

    const safeFamilyId = typeof familyId === 'string' && familyId.trim() ? familyId.trim().slice(0, 128) : null;
    const resolvedReportedUserId =
      typeof reportedUserId === 'string' && reportedUserId.trim()
        ? reportedUserId.trim()
        : safeTargetType === 'family' && safeFamilyId
          ? `family:${safeFamilyId}`
          : '';

    if (!resolvedReportedUserId) {
      return res.status(400).json({ error: 'reportedUserId or familyId is required.' });
    }
    if (resolvedReportedUserId === reporterId && safeTargetType !== 'family') {
      return res.status(400).json({ error: 'You cannot report your own account.' });
    }
    if (!category || !VALID_USER_REPORT_CATEGORIES.has(String(category))) {
      return res.status(400).json({ error: 'Please select a valid report category.' });
    }

    const cleanReportedMsgId =
      typeof reportedMessageId === 'string' && reportedMessageId.trim()
        ? reportedMessageId.trim().slice(0, 128)
        : null;

    const existingPending = cleanReportedMsgId
      ? (db
          .prepare(
            `SELECT id, created_at FROM user_reports
             WHERE reporter_id = ? AND reported_user_id = ? AND status IN ('pending', 'under_review')
               AND (reported_message_id = ? OR details LIKE ?)
             LIMIT 1`
          )
          .get(reporterId, resolvedReportedUserId, cleanReportedMsgId, `%[Reported Message ID: ${cleanReportedMsgId}]%`) as
          | { id: string; created_at: string }
          | undefined)
      : safeTargetType === 'family' && safeFamilyId
        ? (db
            .prepare(
              `SELECT id, created_at FROM user_reports
               WHERE reporter_id = ? AND family_id = ? AND target_type = 'family' AND status IN ('pending', 'under_review')
               LIMIT 1`
            )
            .get(reporterId, safeFamilyId) as { id: string; created_at: string } | undefined)
        : (db
            .prepare(
              `SELECT id, created_at FROM user_reports
               WHERE reporter_id = ? AND reported_user_id = ? AND status IN ('pending', 'under_review')
               LIMIT 1`
            )
            .get(reporterId, resolvedReportedUserId) as { id: string; created_at: string } | undefined);

    if (existingPending && (!clientReportId || existingPending.id !== clientReportId)) {
      return res.status(409).json({
        error: cleanReportedMsgId
          ? 'You have already reported this message. Our safety team is reviewing it.'
          : safeTargetType === 'family'
            ? 'You already have an open report for this Family. Our safety team is reviewing it.'
            : 'You already have an open report for this user. Our safety team is reviewing it.',
        reportId: existingPending.id,
        duplicate: true,
      });
    }

    const safeReportId =
      typeof clientReportId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(clientReportId)
        ? clientReportId
        : `urep_${generateUUID().replace(/-/g, '').slice(0, 20)}`;

    const safeSource = VALID_USER_REPORT_SOURCES.has(String(source)) ? String(source) : 'profile';
    const safeDetails = details ? String(details).trim().slice(0, 1000) : null;
    const safeUsername = reportedUsername ? String(reportedUsername).trim().slice(0, 32) : null;
    const safeDisplayName = reportedDisplayName ? String(reportedDisplayName).trim().slice(0, 80) : null;
    const safeConvId = conversationId ? String(conversationId).trim().slice(0, 128) : null;
    const safeFamilyName = typeof familyName === 'string' && familyName.trim() ? familyName.trim().slice(0, 120) : null;
    const safeMsgContent =
      typeof reportedMessageContent === 'string' && reportedMessageContent.trim()
        ? reportedMessageContent.trim().slice(0, 1500)
        : null;
    const safeMsgMediaUrl =
      typeof reportedMessageMediaUrl === 'string' && reportedMessageMediaUrl.trim()
        ? reportedMessageMediaUrl.trim().slice(0, 500)
        : null;
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT OR IGNORE INTO user_reports (
        id, reporter_id, reported_user_id, reported_username, reported_display_name,
        category, details, source, conversation_id, family_id, family_name,
        reported_message_id, reported_message_content, reported_message_media_url,
        also_blocked, target_type, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(
      safeReportId,
      reporterId,
      resolvedReportedUserId,
      safeUsername,
      safeDisplayName,
      String(category),
      safeDetails,
      safeSource,
      safeConvId,
      safeFamilyId,
      safeFamilyName,
      cleanReportedMsgId,
      safeMsgContent,
      safeMsgMediaUrl,
      alsoBlocked ? 1 : 0,
      safeTargetType,
      nowIso,
      nowIso
    );

    // Notify Family Owner & Admins anonymously when a Family message is reported (reporter hidden)
    const fbToken = resolveEffectiveFbToken(req, reporterId);
    if (safeSource === 'family_chat' && safeFamilyId) {
      const admins = db
        .prepare("SELECT user_id FROM family_members WHERE family_id = ? AND status = 'active' AND role IN ('owner', 'admin')")
        .all(safeFamilyId) as Array<{ user_id: string }>;
      const targetLabel = safeDisplayName || safeUsername || 'a member';
      for (const adm of admins) {
        if (adm.user_id === reportedUserId) continue;
        const notifId = `notif_frep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const notifTitle = `Message Reported in ${safeFamilyName || 'Family'}`.slice(0, 160);
        const notifMessage = `A member reported a message from ${targetLabel} (${String(category)}).`.slice(0, 1000);
        db.prepare(`
          INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, is_read, created_at)
          VALUES (?, ?, 'system', 'family_message_report', ?, ?, ?, 0, ?)
        `).run(
          notifId,
          adm.user_id,
          notifTitle,
          notifMessage,
          safeFamilyId,
          nowIso
        );
        if (fbToken) {
          void fsRestSetOrPatchDoc(
            fbToken,
            `users/${adm.user_id}/notifications/${notifId}`,
            {
              id: notifId,
              userId: adm.user_id,
              actorId: 'system',
              type: 'family_message_report',
              title: notifTitle,
              message: notifMessage,
              referenceId: safeFamilyId,
              isRead: false,
            },
            { serverTimestampKeys: ['createdAt'], createOnly: true }
          ).catch(() => false);
        }
      }
    }

    if (fbToken) {
      const fsReportedUserId = resolvedReportedUserId.replace(/:/g, '_');
      if (/^[a-zA-Z0-9_-]{1,128}$/.test(fsReportedUserId) && fsReportedUserId !== reporterId) {
        void fsRestSetOrPatchDoc(
          fbToken,
          `user_reports/${safeReportId}`,
          {
            id: safeReportId,
            reporterId,
            reportedUserId: fsReportedUserId,
            ...(safeUsername ? { reportedUsername: safeUsername } : {}),
            ...(safeDisplayName ? { reportedDisplayName: safeDisplayName } : {}),
            category: String(category),
            ...(safeDetails ? { details: safeDetails } : {}),
            source: safeSource,
            targetType: safeTargetType,
            ...(safeConvId ? { conversationId: safeConvId } : {}),
            ...(safeFamilyId ? { familyId: safeFamilyId } : {}),
            ...(safeFamilyName ? { familyName: safeFamilyName } : {}),
            ...(cleanReportedMsgId ? { reportedMessageId: cleanReportedMsgId } : {}),
            ...(safeMsgContent ? { reportedMessageContent: safeMsgContent } : {}),
            ...(safeMsgMediaUrl ? { reportedMessageMediaUrl: safeMsgMediaUrl } : {}),
            alsoBlocked: Boolean(alsoBlocked),
            status: 'pending',
          },
          { serverTimestampKeys: ['createdAt', 'updatedAt'], createOnly: true }
        ).catch(() => false);
      }
    }

    return res.json({ success: true, reportId: safeReportId });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to submit user report' });
  }
});

app.use('/api/families', createFamilyRouter(requireAuth));

app.get('/api/reports/my-reports', requireAuth, async (req, res) => {
  try {
    const reporterId = (req as any).authUserId as string;
    let rows = db
      .prepare('SELECT * FROM user_reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(reporterId) as any[];

    if (rows.length === 0) {
      const fbToken = resolveEffectiveFbToken(req, reporterId);
      if (fbToken) {
        const fsReps = await fsRestRunStructuredQuery(fbToken, 'user_reports', 'reporterId', reporterId, 50).catch(() => []);
        const nowStr = new Date().toISOString();
        for (const r of fsReps) {
          const d = r.data || {};
          db.prepare(`
            INSERT OR IGNORE INTO user_reports (
              id, reporter_id, reported_user_id, reported_username, reported_display_name,
              category, details, source, conversation_id, family_id, family_name,
              reported_message_id, reported_message_content, reported_message_media_url,
              also_blocked, target_type, status, admin_id, admin_note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            r.id,
            reporterId,
            String(d.reportedUserId || 'unknown'),
            d.reportedUsername || null,
            d.reportedDisplayName || null,
            String(d.category || 'other'),
            d.details || null,
            String(d.source || 'profile'),
            d.conversationId || null,
            d.familyId || null,
            d.familyName || null,
            d.reportedMessageId || null,
            d.reportedMessageContent || null,
            d.reportedMessageMediaUrl || null,
            d.alsoBlocked ? 1 : 0,
            String(d.targetType || 'user'),
            String(d.status || 'pending'),
            d.adminId || null,
            d.adminNote || null,
            String(d.createdAt || nowStr),
            String(d.updatedAt || d.createdAt || nowStr)
          );
        }
        if (fsReps.length > 0) {
          rows = db.prepare('SELECT * FROM user_reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 50').all(reporterId) as any[];
        }
      }
    }

    return res.json({ reports: rows });
  } catch {
    return res.status(500).json({ error: 'Failed to load your reports' });
  }
});

// ====================================================================
// MEDIA UPLOAD & SERVING ENDPOINTS (Cloudinary + Persistent Disk Fallback)
// ====================================================================

function canUserDeleteMediaAsset(userId: string, userRow: any, rawRef: string): boolean {
  if (!userId || !rawRef) return false;
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\0')) return false;

  const adminRole = resolveEffectiveAdminRole(userRow);
  if (adminRole !== 'none' || userRow?.role === 'admin') {
    return true;
  }

  // Strict uploader ownership check: NEVER trust profile/message URL references!
  const ownerLookup = getMediaAssetOwner(trimmed);
  if (ownerLookup.found) {
    return Boolean(ownerLookup.ownerUserId && ownerLookup.ownerUserId === userId);
  }

  // Legacy fallback only for pre-migration assets stored strictly inside the user's own folder
  const withoutB2 = trimmed.replace(/^b2:/i, '');
  const safeUid = userId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (
    safeUid &&
    (withoutB2.startsWith(`LiveConnect/profile/${safeUid}/`) ||
      withoutB2.startsWith(`LiveConnect/appeals/${safeUid}/`))
  ) {
    return true;
  }

  return false;
}

app.post('/api/b2/upload', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { base64Data, category, conversationId, messageId, mimeType, fileName } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') return res.status(400).json({ error: 'base64Data is required' });

    const cat: CloudinaryMediaCategory = (category as CloudinaryMediaCategory) || 'chat-photo';
    const buffer = Buffer.from(base64Data, 'base64');
    const validation = validateCloudinaryFileSize(buffer.length, cat);
    if (!validation.valid) return res.status(400).json({ error: validation.error });

    const result = await uploadBufferToCloudinary({
      buffer,
      category: cat,
      userId: authUserId,
      conversationId,
      messageId,
      mimeType: mimeType || 'application/octet-stream',
      fileName,
    });
    recordMediaAssetOwner({
      keys: [
        result.cloudinary_public_id,
        result.b2_file_id,
        result.url && result.url.startsWith('/api/media/file/') ? result.url.split('/').pop() : null,
      ],
      ownerUserId: authUserId,
      provider: result.provider || 'b2',
      category: cat,
      resourceType: result.resource_type || 'image',
      url: result.url || null,
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to upload media' });
  }
});

app.post('/api/b2/delete', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const authUserRow = (req as any).authUserRow || findUserById(authUserId);
    const { b2_file_id, cloudinary_public_id, resource_type } = req.body || {};
    let publicId = cloudinary_public_id || b2_file_id;
    if (!publicId || typeof publicId !== 'string') {
      return res.status(400).json({ error: 'publicId is required' });
    }
    publicId = publicId.trim();
    if (!cloudinary_public_id && b2_file_id && !isB2AssetRef(publicId) && publicId.includes('/')) {
      const safeKey = extractB2KeyFromRef(publicId);
      if (!safeKey) return res.status(400).json({ error: 'Invalid B2 file key' });
      publicId = `b2:${safeKey}`;
    }
    if (!canUserDeleteMediaAsset(authUserId, authUserRow, publicId)) {
      return res.status(403).json({ error: 'You do not have permission to delete this media file.' });
    }
    const success = await deleteAssetFromCloudinary(publicId, resource_type || 'image');
    return res.json({ success, publicId });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to delete media' });
  }
});

app.post('/api/cloudinary/upload', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { base64Data, category, conversationId, messageId, mimeType, fileName } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') return res.status(400).json({ error: 'base64Data is required' });

    const cat: CloudinaryMediaCategory = (category as CloudinaryMediaCategory) || 'chat-photo';
    const buffer = Buffer.from(base64Data, 'base64');
    const validation = validateCloudinaryFileSize(buffer.length, cat);
    if (!validation.valid) return res.status(400).json({ error: validation.error });

    const result = await uploadBufferToCloudinary({
      buffer,
      category: cat,
      userId: authUserId,
      conversationId,
      messageId,
      mimeType: mimeType || 'application/octet-stream',
      fileName,
    });
    recordMediaAssetOwner({
      keys: [
        result.cloudinary_public_id,
        result.b2_file_id,
        result.url && result.url.startsWith('/api/media/file/') ? result.url.split('/').pop() : null,
      ],
      ownerUserId: authUserId,
      provider: result.provider || 'cloudinary',
      category: cat,
      resourceType: result.resource_type || 'image',
      url: result.url || null,
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to upload to Cloudinary' });
  }
});

app.post('/api/cloudinary/delete', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const authUserRow = (req as any).authUserRow || findUserById(authUserId);
    const { cloudinary_public_id, resource_type } = req.body || {};
    if (!cloudinary_public_id || typeof cloudinary_public_id !== 'string') {
      return res.status(400).json({ error: 'cloudinary_public_id is required' });
    }
    const cleanId = cloudinary_public_id.trim();
    if (!canUserDeleteMediaAsset(authUserId, authUserRow, cleanId)) {
      return res.status(403).json({ error: 'You do not have permission to delete this asset.' });
    }
    const success = await deleteAssetFromCloudinary(cleanId, resource_type || 'image');
    return res.json({ success, cloudinary_public_id: cleanId });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to delete asset from Cloudinary' });
  }
});

app.get('/api/b2/file/*', async (req, res) => {
  try {
    const b2Key = extractB2KeyFromRef(req.params[0] || '');
    if (!b2Key) {
      return res.status(400).send('Invalid file key');
    }

    const sanitizedLocalName = b2Key.replace(/^\/+/, '').replace(/\//g, '_');
    const baseDirs = [path.resolve(UPLOADS_DIR), path.resolve(process.cwd(), 'uploads')];
    const localPath = baseDirs
      .map((dir) => {
        const resolved = path.resolve(dir, sanitizedLocalName);
        return resolved.startsWith(dir + path.sep) ? resolved : null;
      })
      .find((p): p is string => Boolean(p && fs.existsSync(p)));

    if (!localPath) {
      if (isB2Configured()) {
        const streamStatus = await streamB2FileToResponse(b2Key, req.headers.range, res);
        if (streamStatus === 'streamed') return;
        if (streamStatus === 'not_found' || streamStatus === 'not_configured') {
          return res.status(404).send('File not found');
        }
        return res.status(502).send('Failed to stream media from storage');
      }
      return res.status(404).send('File not found');
    }

    const stat = fs.statSync(localPath);
    const fileSize = stat.size;
    const range = req.headers.range;
    let mimeType = 'application/octet-stream';
    if (b2Key.endsWith('.mp4') || b2Key.endsWith('.m4a')) mimeType = 'video/mp4';
    else if (b2Key.endsWith('.mp3')) mimeType = 'audio/mpeg';
    else if (b2Key.endsWith('.webm')) mimeType = 'video/webm';
    else if (b2Key.endsWith('.ogg') || b2Key.endsWith('.opus')) mimeType = 'audio/ogg';
    else if (b2Key.endsWith('.wav')) mimeType = 'audio/wav';
    else if (b2Key.endsWith('.png')) mimeType = 'image/png';
    else if (b2Key.endsWith('.webp')) mimeType = 'image/webp';
    else if (b2Key.endsWith('.jpg') || b2Key.endsWith('.jpeg')) mimeType = 'image/jpeg';
    else if (b2Key.endsWith('.gif')) mimeType = 'image/gif';

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      let start = parseInt(parts[0], 10);
      let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (isNaN(start)) {
        start = fileSize - parseInt(parts[1], 10);
        end = fileSize - 1;
      }
      if (isNaN(end) || end >= fileSize) end = fileSize - 1;
      if (start < 0) start = 0;
      if (start > end || start >= fileSize) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).send('Requested Range Not Satisfiable');
      }
      const chunksize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': mimeType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      return fs.createReadStream(localPath, { start, end }).pipe(res);
    }

    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    return fs.createReadStream(localPath).pipe(res);
  } catch {
    return res.status(500).send('Error serving media file');
  }
});

app.post('/api/media/upload', requireAuth, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const { base64Data, mimeType, fileName, mediaType } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') return res.status(400).json({ error: 'base64Data is required' });

    const rawType = mimeType || (mediaType === 'audio' ? 'audio/webm' : 'image/jpeg');
    let type = rawType.split(';')[0].trim().toLowerCase();
    let buffer = Buffer.from(base64Data, 'base64');
    let cCat: CloudinaryMediaCategory = 'chat-photo';
    if (type.startsWith('video/')) cCat = 'chat-video';
    else if (type.startsWith('audio/')) cCat = 'chat-voice-note';
    else if (mediaType === 'profile') cCat = 'profile';
    const sizeCheck = validateCloudinaryFileSize(buffer.length, cCat);
    if (!sizeCheck.valid) return res.status(400).json({ error: sizeCheck.error });

    let ext = 'bin';

    const isAudio =
      mediaType === 'audio' ||
      type.startsWith('audio/') ||
      type.includes('webm') ||
      type.includes('opus') ||
      type.includes('ogg');
    if (isAudio) {
      try {
        const mp3Buffer = await transcodeAudioToMp3(buffer);
        if (mp3Buffer && mp3Buffer.length > 0) {
          buffer = mp3Buffer;
          type = 'audio/mpeg';
          ext = 'mp3';
        }
      } catch {}
    }

    if (ext === 'bin') {
      if (type.includes('jpeg') || type.includes('jpg')) ext = 'jpg';
      else if (type.includes('png')) ext = 'png';
      else if (type.includes('webp')) ext = 'webp';
      else if (type.includes('gif')) ext = 'gif';
      else if (type.includes('mp3') || type.includes('mpeg')) ext = 'mp3';
      else if (type.includes('mp4') || type.includes('m4a') || type.includes('aac')) ext = 'mp4';
      else if (type.includes('webm')) ext = 'webm';
      else if (type.includes('ogg') || type.includes('opus')) ext = 'ogg';
      else if (type.includes('wav')) ext = 'wav';
    }

    const fileId = `${mediaType || 'file'}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${ext}`;
    const filePath = path.join(UPLOADS_DIR, fileId);
    let mediaUrl = `/api/media/file/${fileId}`;
    let storedInCloud = false;
    let storedPublicId: string | null = null;
    let storedB2Id: string | null = null;
    let storedProvider = 'local';

    const isProd = process.env.NODE_ENV === 'production';
    let uploadErrMessage = '';
    try {
      const cRes = await uploadBufferToCloudinary({
        buffer,
        category: cCat,
        userId: authUserId,
        mimeType: type,
        fileName: fileId,
      });
      if (cRes?.url && !cRes.url.startsWith('/api/media/file/')) {
        mediaUrl = cRes.url;
        storedPublicId = cRes.cloudinary_public_id || null;
        storedB2Id = cRes.b2_file_id || null;
        storedProvider = cRes.provider || 'cloudinary';
        storedInCloud = true;
      }
    } catch (err: any) {
      uploadErrMessage = err?.message || 'Cloud storage upload failed.';
    }

    if (!storedInCloud) {
      if (isProd) {
        return res.status(502).json({
          error: uploadErrMessage || 'Cloud media upload failed (Cloudinary and Backblaze B2 unavailable). Please try again.',
        });
      }
      fs.writeFileSync(filePath, buffer);
      mediaFilesStore.set(fileId, {
        id: fileId,
        buffer,
        mimeType: type,
        fileName: fileName || fileId,
        size: buffer.length,
        createdAt: new Date().toISOString(),
        mp3Buffer: ext === 'mp3' ? buffer : undefined,
      });
      db.prepare(
        'INSERT OR REPLACE INTO media_files (id, mime_type, file_name, size, file_path, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(fileId, type, fileName || fileId, buffer.length, filePath, new Date().toISOString());
    }

    recordMediaAssetOwner({
      keys: [fileId, mediaUrl, storedPublicId, storedB2Id],
      ownerUserId: authUserId,
      provider: storedProvider,
      category: cCat,
      resourceType: cCat === 'chat-video' ? 'video' : cCat === 'chat-voice-note' ? 'raw' : 'image',
      url: mediaUrl,
    });

    return res.json({
      success: true,
      url: mediaUrl,
      fileId,
      mimeType: type,
      size: buffer.length,
      ...(storedPublicId ? { cloudinary_public_id: storedPublicId } : {}),
      ...(storedB2Id ? { b2_file_id: storedB2Id } : {}),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to process media upload' });
  }
});

const mediaTranscodeRateBuckets = new Map<string, number[]>();
const MEDIA_TRANSCODE_RATE_MAX = 10;
const MEDIA_TRANSCODE_RATE_WINDOW_MS = 10 * 60_000;

function mediaTranscodeRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anonymous');
  const now = Date.now();
  const windowStart = now - MEDIA_TRANSCODE_RATE_WINDOW_MS;
  const timestamps = (mediaTranscodeRateBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (timestamps.length >= MEDIA_TRANSCODE_RATE_MAX) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + MEDIA_TRANSCODE_RATE_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      error: 'Too many audio transcode requests. Please wait before trying again.',
      retryAfterSeconds: retryAfterSec,
    });
  }
  timestamps.push(now);
  mediaTranscodeRateBuckets.set(key, timestamps);
  return next();
}

app.post('/api/media/transcode', requireAuth, mediaTranscodeRateLimiter, async (req, res) => {
  try {
    const authUserId = String((req as any).authUserId || '').trim();
    const authUserRow = (req as any).authUserRow || findUserById(authUserId);
    const { base64Data, fileId } = req.body || {};
    let inputBuf: Buffer | null = null;
    if (base64Data) {
      inputBuf = Buffer.from(base64Data, 'base64');
    } else if (fileId && typeof fileId === 'string') {
      const safeFileId = path.basename(fileId.trim());
      if (!safeFileId || safeFileId.includes('\0')) {
        return res.status(400).json({ error: 'Invalid fileId' });
      }
      const ownerCheck = getMediaAssetOwner(safeFileId);
      const isAdmin = resolveEffectiveAdminRole(authUserRow) !== 'none' || authUserRow?.role === 'admin';
      if (ownerCheck.found && ownerCheck.ownerUserId !== authUserId && !isAdmin) {
        return res.status(403).json({ error: 'You do not have permission to transcode this file.' });
      }
      const rec = mediaFilesStore.get(safeFileId);
      if (rec) {
        inputBuf = rec.buffer;
      } else {
        const candidates = [path.join(UPLOADS_DIR, safeFileId), path.join(process.cwd(), 'uploads', safeFileId)];
        const found = candidates.find((p) => fs.existsSync(p));
        if (found) inputBuf = fs.readFileSync(found);
      }
    }

    if (!inputBuf || inputBuf.length === 0) {
      return res.status(400).json({ error: 'Valid audio data or fileId required' });
    }

    const mp3Buf = await transcodeAudioToMp3(inputBuf);
    const newFileId = `audio_transcoded_${Date.now()}_${Math.random().toString(36).substring(2, 9)}.mp3`;
    const isProd = process.env.NODE_ENV === 'production';

    let finalUrl = `/api/media/file/${newFileId}`;
    let storedInCloud = false;
    let uploadErrMessage = '';
    let cloudKeys: Array<string | null | undefined> = [];

    try {
      const cloudRes = await uploadBufferToCloudinary({
        buffer: mp3Buf,
        category: 'chat-voice-note',
        userId: authUserId,
        mimeType: 'audio/mpeg',
        fileName: newFileId,
      });
      cloudKeys = [cloudRes?.cloudinary_public_id, cloudRes?.b2_file_id];
      if (cloudRes?.url && !cloudRes.url.startsWith('/api/media/file/')) {
        finalUrl = cloudRes.url;
        storedInCloud = true;
      }
    } catch (err: any) {
      uploadErrMessage = err?.message || 'Cloud audio upload failed.';
    }

    if (!storedInCloud) {
      if (isProd) {
        return res.status(502).json({
          error: uploadErrMessage || 'Cloud media upload failed (Cloudinary and Backblaze B2 unavailable). Please try again.',
        });
      }
      const filePath = path.join(UPLOADS_DIR, newFileId);
      fs.writeFileSync(filePath, mp3Buf);
      mediaFilesStore.set(newFileId, {
        id: newFileId,
        buffer: mp3Buf,
        mimeType: 'audio/mpeg',
        fileName: newFileId,
        size: mp3Buf.length,
        createdAt: new Date().toISOString(),
        mp3Buffer: mp3Buf,
      });
    }

    recordMediaAssetOwner({
      keys: [newFileId, ...cloudKeys],
      ownerUserId: authUserId,
      provider: storedInCloud ? 'cloudinary' : 'local',
      category: 'chat-voice-note',
      resourceType: 'raw',
      url: finalUrl,
    });

    return res.json({
      success: true,
      url: finalUrl,
      fileId: newFileId,
      mimeType: 'audio/mpeg',
      size: mp3Buf.length,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to transcode audio' });
  }
});

app.get('/api/media/file/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    if (!fileId || fileId.includes('\0') || fileId.includes('/') || fileId.includes('\\') || fileId.includes('..')) {
      return res.status(400).send('Invalid file ID');
    }

    let record = mediaFilesStore.get(fileId);
    if (!record) {
      const baseDirs = [path.resolve(UPLOADS_DIR), path.resolve(process.cwd(), 'uploads')];
      const diskPath = baseDirs
        .map((dir) => {
          const resolved = path.resolve(dir, fileId);
          return resolved.startsWith(dir + path.sep) ? resolved : null;
        })
        .find((p): p is string => Boolean(p && fs.existsSync(p)));
      if (diskPath) {
        const diskBuf = fs.readFileSync(diskPath);
        let fallbackMime = 'application/octet-stream';
        if (fileId.endsWith('.webm')) fallbackMime = 'audio/webm';
        else if (fileId.endsWith('.ogg')) fallbackMime = 'audio/ogg';
        else if (fileId.endsWith('.mp4') || fileId.endsWith('.m4a')) fallbackMime = 'audio/mp4';
        else if (fileId.endsWith('.mp3')) fallbackMime = 'audio/mpeg';
        else if (fileId.endsWith('.wav')) fallbackMime = 'audio/wav';
        else if (fileId.endsWith('.jpg') || fileId.endsWith('.jpeg')) fallbackMime = 'image/jpeg';
        else if (fileId.endsWith('.png')) fallbackMime = 'image/png';
        else if (fileId.endsWith('.webp')) fallbackMime = 'image/webp';

        record = {
          id: fileId,
          buffer: diskBuf,
          mimeType: fallbackMime,
          fileName: fileId,
          size: diskBuf.length,
          createdAt: new Date().toISOString(),
        };
        mediaFilesStore.set(fileId, record);
      }
    }

    if (!record) return res.status(404).send('Media file not found');

    let cleanMime = (record.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
    if ((fileId.endsWith('.webm') || cleanMime.includes('webm')) && !record.mp3Buffer) {
      try {
        const mp3Buf = await transcodeAudioToMp3(record.buffer);
        if (mp3Buf && mp3Buf.length > 0) record.mp3Buffer = mp3Buf;
      } catch {}
    }

    const activeBuffer = record.mp3Buffer || record.buffer;
    const activeMime = record.mp3Buffer ? 'audio/mpeg' : cleanMime;
    const totalSize = activeBuffer.length;

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      let start = parseInt(parts[0], 10);
      let end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
      if (isNaN(start) || start < 0) start = 0;
      if (isNaN(end) || end >= totalSize) end = totalSize - 1;
      if (start > end || start >= totalSize) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        return res.status(416).send('Requested Range Not Satisfiable');
      }
      const chunkSize = end - start + 1;

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': activeMime,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      return res.end(activeBuffer.subarray(start, end + 1));
    }

    res.writeHead(200, {
      'Content-Length': totalSize,
      'Content-Type': activeMime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    return res.end(activeBuffer);
  } catch {
    return res.status(500).send('Error serving media file');
  }
});

const VERIFICATION_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
const verificationRateLimitBuckets = new Map<string, number[]>();

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function verificationRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = String((req as any).authUserId || getClientIp(req) || 'anon');
  const now = Date.now();
  const windowStart = now - 15 * 60 * 1000;
  const hits = (verificationRateLimitBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (hits.length >= 6) {
    return res.status(429).json({ error: 'Too many verification attempts. Please wait a few minutes.' });
  }
  hits.push(now);
  verificationRateLimitBuckets.set(key, hits);
  return next();
}

function formatVerificationRequestRow(r: any) {
  if (!r) return null;
  return {
    id: r.id,
    userId: r.user_id,
    fullName: r.full_name,
    reason: r.reason,
    link: r.link || null,
    status: r.status as 'pending' | 'approved' | 'rejected',
    rejectionReason: r.rejection_reason || null,
    reviewedBy: r.reviewed_by || null,
    reviewedAt: r.reviewed_at || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

app.get('/api/verification-request/status', requireAuth, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const liveRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
    const profile = getProfileById(userId);
    let isVerified = Boolean(liveRow?.is_verified || profile?.is_verified);

    let latestRow = db
      .prepare('SELECT * FROM verification_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(userId) as any;

    const fbToken = resolveEffectiveFbToken(req, userId);
    if (fbToken && !latestRow) {
      const [fsReqs, privDoc] = await Promise.all([
        fsRestRunStructuredQuery(fbToken, 'verification_requests', 'userId', userId, 10).catch(() => []),
        !isVerified ? fsRestGetDoc(fbToken, `users/${userId}/private/info`).catch(() => null) : Promise.resolve(null),
      ]);
      const nowStr = new Date().toISOString();
      for (const vr of fsReqs) {
        const d = vr.data || {};
        db.prepare(`
          INSERT OR IGNORE INTO verification_requests (
            id, user_id, full_name, reason, link, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          vr.id,
          userId,
          String(d.fullName || ''),
          String(d.reason || ''),
          d.link || null,
          String(d.status || 'pending'),
          d.rejectionReason || null,
          d.reviewedBy || null,
          d.reviewedAt || null,
          String(d.createdAt || nowStr),
          String(d.updatedAt || d.createdAt || nowStr)
        );
      }
      if (privDoc?.isVerified) {
        isVerified = true;
        db.prepare('UPDATE users SET is_verified = 1 WHERE id = ?').run(userId);
        db.prepare('UPDATE profiles SET is_verified = 1 WHERE id = ?').run(userId);
      }
      if (fsReqs.length > 0) {
        latestRow = db
          .prepare('SELECT * FROM verification_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(userId) as any;
      }
    }

    let canRequest = true;
    let blockedReason: string | null = null;
    let cooldownDaysRemaining = 0;
    let nextEligibleAt: string | null = null;

    if (
      !liveRow ||
      liveRow.status === 'suspended' ||
      liveRow.status === 'disabled' ||
      liveRow.status === 'deactivated'
    ) {
      canRequest = false;
      blockedReason = 'Banned or suspended accounts cannot request verification.';
    } else if (isVerified) {
      canRequest = false;
      blockedReason = 'Your account is already verified.';
    } else if (latestRow?.status === 'pending') {
      canRequest = false;
      blockedReason = 'You already have a pending verification request under review.';
    } else if (latestRow?.status === 'rejected') {
      const refIso = latestRow.reviewed_at || latestRow.updated_at || latestRow.created_at;
      const refMs = Date.parse(refIso);
      if (Number.isFinite(refMs)) {
        const eligibleMs = refMs + VERIFICATION_COOLDOWN_MS;
        if (Date.now() < eligibleMs) {
          cooldownDaysRemaining = Math.max(1, Math.ceil((eligibleMs - Date.now()) / (24 * 60 * 60 * 1000)));
          nextEligibleAt = new Date(eligibleMs).toISOString();
          canRequest = false;
          blockedReason = `Your previous request was rejected. You can apply again in ${cooldownDaysRemaining} day${cooldownDaysRemaining === 1 ? '' : 's'}.`;
        }
      }
    }

    return res.json({
      isVerified,
      canRequest,
      blockedReason,
      cooldownDaysRemaining,
      nextEligibleAt,
      latestRequest: formatVerificationRequestRow(latestRow),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to check verification status' });
  }
});

app.post('/api/verification-request', requireAuth, verificationRateLimiter, async (req, res) => {
  try {
    const userId = (req as any).authUserId as string;
    const liveRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
    const profile = getProfileById(userId);

    if (
      !liveRow ||
      liveRow.status === 'suspended' ||
      liveRow.status === 'disabled' ||
      liveRow.status === 'deactivated' ||
      findPermanentBanByIdentifier({ email: liveRow.email, phone: liveRow.phone })
    ) {
      return res.status(403).json({ error: 'Banned or suspended users cannot request verification.' });
    }

    if (Boolean(liveRow.is_verified || profile?.is_verified)) {
      return res.status(400).json({ error: 'Your account is already verified.' });
    }

    const pendingRow = db
      .prepare("SELECT id FROM verification_requests WHERE user_id = ? AND status = 'pending' LIMIT 1")
      .get(userId) as { id: string } | undefined;
    if (pendingRow) {
      return res.status(409).json({ error: 'You already have a pending verification request.' });
    }

    const latestRejected = db
      .prepare("SELECT reviewed_at, updated_at, created_at FROM verification_requests WHERE user_id = ? AND status = 'rejected' ORDER BY created_at DESC LIMIT 1")
      .get(userId) as any;
    if (latestRejected) {
      const refMs = Date.parse(latestRejected.reviewed_at || latestRejected.updated_at || latestRejected.created_at);
      if (Number.isFinite(refMs)) {
        const eligibleMs = refMs + VERIFICATION_COOLDOWN_MS;
        if (Date.now() < eligibleMs) {
          const daysLeft = Math.max(1, Math.ceil((eligibleMs - Date.now()) / (24 * 60 * 60 * 1000)));
          return res.status(429).json({
            error: `You can apply again only after 14 days (${daysLeft} day${daysLeft === 1 ? '' : 's'} remaining).`,
            cooldownDaysRemaining: daysLeft,
            nextEligibleAt: new Date(eligibleMs).toISOString(),
          });
        }
      }
    }

    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const rawLink = typeof req.body?.link === 'string' ? req.body.link.trim() : '';

    if (fullName.length < 2 || fullName.length > 100) {
      return res.status(400).json({ error: 'Full name must be between 2 and 100 characters.' });
    }
    if (reason.length < 10 || reason.length > 600) {
      return res.status(400).json({ error: 'Please provide a short reason (10 to 600 characters).' });
    }
    if (rawLink) {
      if (rawLink.length > 500 || !isSafeHttpUrl(rawLink)) {
        return res.status(400).json({ error: 'Optional link must be a valid http:// or https:// URL (max 500 chars).' });
      }
    }

    const requestId = `vreq_${generateId().replace(/-/g, '').slice(0, 20)}`;
    const nowIso = new Date().toISOString();
    const linkVal = rawLink || null;

    db.prepare(`
      INSERT INTO verification_requests (
        id, user_id, full_name, reason, link, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)
    `).run(requestId, userId, fullName, reason, linkVal, nowIso, nowIso);

    const bearer = extractBearerToken(req);
    if (bearer && bearer.split('.').length === 3) {
      await fsRestSetOrPatchDoc(
        bearer,
        `verification_requests/${requestId}`,
        {
          id: requestId,
          userId,
          fullName,
          reason,
          ...(linkVal ? { link: linkVal } : {}),
          status: 'pending',
        },
        { serverTimestampKeys: ['createdAt', 'updatedAt'] }
      ).catch(() => false);
    }

    const createdRow = db.prepare('SELECT * FROM verification_requests WHERE id = ? LIMIT 1').get(requestId);
    return res.status(201).json({
      success: true,
      request: formatVerificationRequestRow(createdRow),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to submit verification request' });
  }
});

// Mount Account & Security Routes (Parts A, B, C, D)
app.use(
  '/api',
  createSecurityRouter({
    requireAuth,
    verifyFirebaseClaims,
    getFirebaseWebApiKey: () => getFirebaseWebApiKey() || '',
    isSmtpConfigured,
    isDailySmtpOtpExhausted,
    getDailySmtpOtpStatusSummary,
    sendOtpCodeForPurpose,
    verifyOtpCodeForPurpose,
    issueLoginSessionPayload,
    checkSlidingRateLimit,
    authRateMap,
    getClientIp,
    getRequestDeviceId,
    readEnvSetting,
    serverProfilesStore,
    resolveLiveUserRow,
    syncProfileCacheAfterModeration,
    formatRuleLabel,
    ensureFirebaseUserRowSynced,
    hydrateFirebaseProfileFromFirestore,
  })
);

// Digital Asset Links for Android Passkeys (direct HTTP 200 JSON before SPA fallback)
app.get('/.well-known/assetlinks.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json(buildAssetLinksPayload(readEnvSetting));
});

// Serve static .well-known files (e.g., microsoft-identity-association.json) in dev & prod
app.use(
  '/.well-known',
  express.static(path.resolve(process.cwd(), 'public', '.well-known'), {
    dotfiles: 'allow',
    maxAge: '5m',
  })
);

function resolvePwaPublicFile(filename: string, isProd: boolean, distPath?: string): string {
  if (isProd && distPath) {
    const distCandidate = path.join(distPath, filename);
    if (fs.existsSync(distCandidate)) return distCandidate;
  }
  return path.resolve(process.cwd(), 'public', filename);
}

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    database: 'sqlite',
    timestamp: new Date().toISOString(),
  });
});

app.get('/favicon.ico', (_req, res) => {
  res.redirect(302, '/icons/favicon-32x32.png');
});

// Dedicated isolated ad-frame endpoint with its own route-scoped CSP.
// Existing app-wide security headers remain untouched.
app.get('/ad-frame', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const slot = req.query?.slot === 'mobile' ? 'mobile' : 'desktop';
  const snippet = (slot === 'mobile' ? ADS_BANNER_HTML_MOBILE : ADS_BANNER_HTML_DESKTOP).trim();

  if (!ADS_ENABLED || !snippet) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
    return res.status(204).end();
  }

  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "script-src 'unsafe-inline' https:",
      "img-src https: data: blob:",
      "frame-src https:",
      "connect-src https:",
      "style-src 'unsafe-inline' https:",
      "font-src https: data:",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
    ].join('; ')
  );
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(
    `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;display:flex;align-items:center;justify-content:center;}</style></head><body>${snippet}</body></html>`
  );
});

async function startServer() {
  logSecurityEnvWarnings(readEnvSetting);
  getSessionSigningSecret();
  const isProd = process.env.NODE_ENV === 'production';

  // Restore SQLite from Firestore _sqlite_mirror BEFORE starting schedulers or listening on PORT.
  // Throws and aborts startup if restore fails (or if FIREBASE_SERVICE_ACCOUNT is missing in production).
  await initCloudMirrorBeforeListen(db);
  // One-time idempotent cleanup so old saved admin/moderation/support notices never expose admin identity.
  // Runs after cloud mirror init so triggers mirror cleaned rows automatically to _sqlite_mirror.
  const sanitizedCounts = sanitizeLegacyAdminNotifications(db);
  if (sanitizedCounts.systemUpdated > 0 || sanitizedCounts.supportUpdated > 0) {
    console.log(
      `[Notifications] Sanitized legacy admin notices (system=${sanitizedCounts.systemUpdated}, support=${sanitizedCounts.supportUpdated}).`
    );
  }

  const baseDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
  const cwdDist = path.resolve(process.cwd(), 'dist');
  const localDist = path.resolve(baseDir, 'dist');
  const parentDist = path.resolve(baseDir, '..', 'dist');
  const distPath = fs.existsSync(cwdDist)
    ? cwdDist
    : fs.existsSync(parentDist)
      ? parentDist
      : localDist;

  // Serve PWA manifest & service worker with explicit headers in both dev and prod
  app.get('/manifest.webmanifest', (_req, res) => {
    const filePath = resolvePwaPublicFile('manifest.webmanifest', isProd, distPath);
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.sendFile(filePath);
  });

  app.get('/sw.js', (_req, res) => {
    const filePath = resolvePwaPublicFile('sw.js', isProd, distPath);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    return res.sendFile(filePath);
  });

  // Public standalone legal HTML pages (readable without JS for Google Play, Microsoft Store & Uptodown crawlers)
  const serveLegalPage = (filename: string) => (_req: express.Request, res: express.Response) => {
    const filePath = resolvePwaPublicFile(filename, isProd, distPath);
    if (!fs.existsSync(filePath)) {
      return res.status(404).send('Policy page not found.');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.sendFile(filePath);
  };
  app.get(['/privacy', '/privacy.html', '/privacy-policy'], serveLegalPage('privacy.html'));
  app.get(['/terms', '/terms.html', '/terms-of-use'], serveLegalPage('terms.html'));
  app.get(['/delete-account', '/delete-account.html', '/app/help/delete-account'], serveLegalPage('delete-account.html'));
  app.get(['/child-safety', '/child-safety.html', '/safety-standards'], serveLegalPage('child-safety.html'));

  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;
  if (!isProd) {
    viteServer = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    app.use(
      express.static(distPath, {
        dotfiles: 'allow',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(`${path.sep}index.html`) || filePath === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=300');
          } else if (filePath.endsWith(`${path.sep}sw.js`)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (req.path === '/api' || req.path.startsWith('/api/') || req.path.startsWith('/assets/')) {
        return res.status(404).end();
      }
      const indexPath = path.join(distPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexPath);
      } else {
        res.status(404).send('App build not found. Please run npm run build.');
      }
    });
  }

  startModerationScheduler(syncProfileCacheAfterModeration);
  purgeExpiredMessages();
  const cleanupTimer = setInterval(() => {
    purgeExpiredMessages();
  }, 60_000);
  cleanupTimer.unref?.();

  // Hourly cleanup for old chat media copies on Cloudinary/disk (default 30 days; text & local cache stay intact)
  const initialCloudCleanupTimer = setTimeout(() => {
    purgeExpiredCloudMedia();
  }, 10_000);
  initialCloudCleanupTimer.unref?.();
  const cloudMediaCleanupTimer = setInterval(() => {
    purgeExpiredCloudMedia();
  }, 60 * 60 * 1000);
  cloudMediaCleanupTimer.unref?.();

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    const startupLimit = getDailySmtpOtpLimit();
    const startupUsage = getDailySmtpOtpUsage();
    console.log(
      `LiveConnect server listening on http://0.0.0.0:${PORT} | [OTP Quota] dailyLimit=${startupLimit}, smtpConfigured=${isSmtpConfigured()}, dailyUsed=${startupUsage.count}, mode=${startupUsage.exhausted ? 'verification_link' : 'otp'}`
    );
  });

  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
    process.exit(1);
  });

  let shutdownStarted = false;
  const shutdown = (signal?: string) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    console.log(`[Server] Received ${signal || 'shutdown signal'} — draining pending cloud mirror writes...`);
    clearInterval(cleanupTimer);
    clearTimeout(initialCloudCleanupTimer);
    clearInterval(cloudMediaCleanupTimer);

    const forceExitTimer = setTimeout(() => {
      console.error('[Server] Forced exit after shutdown timeout.');
      process.exit(1);
    }, 18_000);
    forceExitTimer.unref?.();

    const closeHttp = () =>
      new Promise<void>((resolve) => {
        const done = () => resolve();
        if (viteServer) {
          viteServer
            .close()
            .catch(() => {})
            .finally(() => {
              httpServer.close(done);
            });
        } else {
          httpServer.close(done);
        }
        setTimeout(done, 2000).unref?.();
      });

    closeHttp()
      .then(() => flushCloudMirrorOnShutdown())
      .catch((err) => {
        console.error('[Server] Error flushing cloud mirror on shutdown:', err?.message || err);
      })
      .finally(() => {
        clearTimeout(forceExitTimer);
        process.exit(0);
      });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

export default app;
