import crypto from 'crypto';
import path from 'path';
import { createRequire } from 'module';
import type express from 'express';
import nodemailer from 'nodemailer';
import dns from 'dns';
import { db, generateId, getAppSetting, setAppSetting } from './db';
import { getClientIpFromRequest, lookupIpGeo } from './friendsHelpers';
import { fsRestGetDoc, fsRestSetOrPatchDoc } from './firestoreRest';

export type ReadEnvFn = (key: string) => string;

export interface ParsedDeviceInfo {
  deviceName: string;
  platform: 'android' | 'ios' | 'web';
  userAgent: string;
  ip: string | null;
  city: string | null;
}

export type SecurityAlertType =
  | 'new_device_login'
  | 'password_changed'
  | 'password_set'
  | 'passkey_added'
  | 'passkey_removed'
  | 'two_step_on'
  | 'two_step_off'
  | 'backup_codes_regenerated'
  | 'device_removed'
  | 'logout_all_devices';

export type TwoStepMethod = 'email' | 'password' | 'totp';

const SECURITY_ALERT_EMAIL_TYPES = new Set<string>([
  'new_device_login',
  'password_changed',
  'two_step_off',
]);

const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

let envWarningsLogged = false;
export function logSecurityEnvWarnings(readEnv: ReadEnvFn): void {
  if (envWarningsLogged) return;
  envWarningsLogged = true;

  if (!readEnv('APP_URL')) {
    console.warn(
      '[LiveConnect Security] APP_URL is not set — WebAuthn passkey RP ID will fall back to the request host.'
    );
  }
  if (!readEnv('ANDROID_SHA256_FINGERPRINTS')) {
    console.warn(
      '[LiveConnect Security] ANDROID_SHA256_FINGERPRINTS is not set — /.well-known/assetlinks.json will return [] and Android native passkeys will be disabled until configured.'
    );
  }
  if (!readEnv('TWO_STEP_ENC_KEY')) {
    console.warn(
      '[LiveConnect Security] TWO_STEP_ENC_KEY is not set — Authenticator app (TOTP) 2-step verification will be hidden/disabled.'
    );
  }
  if (!readEnv('SMTP_FROM')) {
    console.warn(
      '[LiveConnect Security] SMTP_FROM is not set — outgoing emails will fall back to SMTP_USER.'
    );
  }
}

export function getFromAddress(label: string, readEnv: ReadEnvFn): string {
  const from = readEnv('SMTP_FROM').trim();
  const user = readEnv('SMTP_USER').trim();
  const addr = from || user;
  if (!addr) return '';
  const safeLabel = String(label || 'LiveConnect').replace(/["\r\n]/g, '').trim() || 'LiveConnect';
  return `"${safeLabel}" <${addr}>`;
}

let cachedSecurityHmacSecret: string | null = null;
export function getSecurityHmacSecret(readEnv?: ReadEnvFn): string {
  if (cachedSecurityHmacSecret) return cachedSecurityHmacSecret;
  const fromEnv = (
    (readEnv ? readEnv('OTP_HMAC_SECRET') || readEnv('PHONE_HASH_SECRET') : '') ||
    process.env.OTP_HMAC_SECRET ||
    process.env.PHONE_HASH_SECRET ||
    ''
  ).trim();
  if (fromEnv) {
    cachedSecurityHmacSecret = fromEnv;
    return cachedSecurityHmacSecret;
  }
  const existing = getAppSetting('otp_hmac_secret', '');
  if (existing && existing.length >= 32) {
    cachedSecurityHmacSecret = existing;
    return cachedSecurityHmacSecret;
  }
  const encKey = (
    (readEnv ? readEnv('TWO_STEP_ENC_KEY') : '') ||
    process.env.TWO_STEP_ENC_KEY ||
    ''
  ).trim();
  if (encKey.length >= 16) {
    cachedSecurityHmacSecret = crypto
      .createHmac('sha256', encKey)
      .update('liveconnect-security-hmac-v1')
      .digest('hex');
    return cachedSecurityHmacSecret;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  setAppSetting('otp_hmac_secret', generated, 'system');
  cachedSecurityHmacSecret = generated;
  return cachedSecurityHmacSecret;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ---------- Device & Location Metadata ----------

export function parseDeviceInfoFromRequest(req: express.Request): ParsedDeviceInfo {
  const rawUa = String(req.headers['user-agent'] || '').slice(0, 500);
  const explicitName = String(req.headers['x-device-name'] || '').trim().slice(0, 100);
  const explicitPlatform = String(req.headers['x-device-platform'] || '').trim().toLowerCase();

  let platform: 'android' | 'ios' | 'web' = 'web';
  if (explicitPlatform === 'android' || /liveconnectandroid|; wv\)|android/i.test(rawUa)) {
    platform = explicitPlatform === 'web' ? 'web' : 'android';
  } else if (explicitPlatform === 'ios' || /iphone|ipad|ipod/i.test(rawUa)) {
    platform = 'ios';
  }

  let deviceName = explicitName;
  if (!deviceName) {
    if (platform === 'android' && explicitPlatform === 'android') {
      deviceName = 'Android App';
    } else {
      let browser = 'Browser';
      if (/edg\//i.test(rawUa)) browser = 'Edge';
      else if (/opr\//i.test(rawUa) || /opera/i.test(rawUa)) browser = 'Opera';
      else if (/chrome|crios/i.test(rawUa)) browser = 'Chrome';
      else if (/firefox|fxios/i.test(rawUa)) browser = 'Firefox';
      else if (/safari/i.test(rawUa)) browser = 'Safari';

      let os = 'Web';
      if (/android/i.test(rawUa)) os = 'Android';
      else if (/iphone/i.test(rawUa)) os = 'iPhone';
      else if (/ipad/i.test(rawUa)) os = 'iPad';
      else if (/windows/i.test(rawUa)) os = 'Windows';
      else if (/macintosh|mac os x/i.test(rawUa)) os = 'Mac';
      else if (/linux/i.test(rawUa)) os = 'Linux';

      deviceName = browser === 'Browser' ? os : `${browser} on ${os}`;
    }
  }

  const ip = getClientIpFromRequest(req);
  const geo = lookupIpGeo(req);
  const city = geo
    ? [geo.city, geo.country].filter(Boolean).join(', ') || geo.region || null
    : null;

  return {
    deviceName: deviceName || 'Unknown Device',
    platform,
    userAgent: rawUa,
    ip,
    city,
  };
}

// ---------- Step-Up & Two-Step Signed Challenge Tokens ----------

export function signStepUpToken(
  userId: string,
  purpose: string,
  ttlMs = 5 * 60 * 1000,
  readEnv?: ReadEnvFn
): string {
  const payload = Buffer.from(
    JSON.stringify({
      typ: 'step_up',
      uid: userId,
      purpose: String(purpose || 'sensitive_action'),
      exp: Date.now() + ttlMs,
      nonce: crypto.randomBytes(8).toString('hex'),
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update(`stepup:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyStepUpToken(
  token: string | undefined | null,
  expectedUserId: string,
  expectedPurpose?: string,
  readEnv?: ReadEnvFn
): boolean {
  try {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSecurityHmacSecret(readEnv))
      .update(`stepup:${payloadB64}`)
      .digest('base64url');
    if (!timingSafeEqualStr(sig, expectedSig)) return false;

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      typ?: string;
      uid?: string;
      purpose?: string;
      exp?: number;
    };
    if (parsed.typ !== 'step_up') return false;
    if (!parsed.exp || parsed.exp < Date.now()) return false;
    if (!parsed.uid || !timingSafeEqualStr(parsed.uid, expectedUserId)) return false;
    if (expectedPurpose && parsed.purpose !== expectedPurpose && parsed.purpose !== '*') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function signTwoStepChallengeToken(
  userId: string,
  method: TwoStepMethod,
  ttlMs = 10 * 60 * 1000,
  readEnv?: ReadEnvFn
): string {
  const payload = Buffer.from(
    JSON.stringify({
      typ: 'two_step',
      uid: userId,
      method,
      exp: Date.now() + ttlMs,
      nonce: crypto.randomBytes(10).toString('hex'),
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update(`twostep:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyTwoStepChallengeToken(
  token: string | undefined | null,
  readEnv?: ReadEnvFn
): { userId: string; method: TwoStepMethod } | null {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSecurityHmacSecret(readEnv))
      .update(`twostep:${payloadB64}`)
      .digest('base64url');
    if (!timingSafeEqualStr(sig, expectedSig)) return null;
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      typ?: string;
      uid?: string;
      method?: TwoStepMethod;
      exp?: number;
    };
    if (parsed.typ !== 'two_step' || !parsed.uid || !parsed.method || !parsed.exp) return null;
    if (parsed.exp < Date.now()) return null;
    if (parsed.method !== 'email' && parsed.method !== 'password' && parsed.method !== 'totp') {
      return null;
    }
    return { userId: parsed.uid, method: parsed.method };
  } catch {
    return null;
  }
}

// ---------- RFC 6238 TOTP & AES-256-GCM Encryption ----------

export function isTotpKeyConfigured(readEnv: ReadEnvFn): boolean {
  return readEnv('TWO_STEP_ENC_KEY').trim().length >= 16;
}

function getTotpEncryptionKey(readEnv: ReadEnvFn): Buffer | null {
  const raw = readEnv('TWO_STEP_ENC_KEY').trim();
  if (raw.length < 16) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptTotpSecret(secretBase32: string, readEnv: ReadEnvFn): string {
  const key = getTotpEncryptionKey(readEnv);
  if (!key) {
    throw new Error('Authenticator app encryption key is not configured on this server.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptTotpSecret(encryptedPayload: string | null | undefined, readEnv: ReadEnvFn): string | null {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') return null;
  const key = getTotpEncryptionKey(readEnv);
  if (!key) return null;
  try {
    const parts = encryptedPayload.split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

const BASE32_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecretBase32(bytesLen = 20): string {
  const bytes = crypto.randomBytes(bytesLen);
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_CHARS[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_CHARS[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(base32: string): Buffer {
  const clean = String(base32 || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_CHARS.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function computeHotp(secretBytes: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    buf[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const hmac = crypto.createHmac('sha1', secretBytes).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

export function buildOtpAuthUri(accountLabel: string, secretBase32: string, issuer = 'LiveConnect'): string {
  const cleanIssuer = encodeURIComponent(issuer);
  const cleanLabel = encodeURIComponent(`${issuer}:${accountLabel || 'user'}`);
  return `otpauth://totp/${cleanLabel}?secret=${encodeURIComponent(secretBase32)}&issuer=${cleanIssuer}&algorithm=SHA1&digits=6&period=30`;
}

export function verifyTotpCode(secretBase32: string, submittedCode: string, windowSteps = 1): boolean {
  const cleanCode = String(submittedCode || '').replace(/\s+/g, '').trim();
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const secretBytes = decodeBase32(secretBase32);
  if (secretBytes.length === 0) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  let matched = false;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidate = computeHotp(secretBytes, step + delta);
    if (timingSafeEqualStr(candidate, cleanCode)) {
      matched = true;
    }
  }
  return matched;
}

// ---------- Backup Codes (CSPRNG + HMAC-SHA256, Single-Use) ----------

function generateSingleBackupCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += BACKUP_CODE_ALPHABET[bytes[i] % BACKUP_CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeBackupCodeInput(rawCode: string): string {
  return String(rawCode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function hashBackupCode(userId: string, normalizedCode: string, readEnv?: ReadEnvFn): string {
  return crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update(`backup:${userId}:${normalizedCode}`)
    .digest('hex');
}

function getBackupCodeCipherKey(readEnv?: ReadEnvFn): Buffer {
  const rawEncKey = (
    (readEnv ? readEnv('TWO_STEP_ENC_KEY') : '') ||
    process.env.TWO_STEP_ENC_KEY ||
    ''
  ).trim();
  if (rawEncKey.length >= 16) {
    return crypto
      .createHmac('sha256', rawEncKey)
      .update('liveconnect-backup-code-enc-v1')
      .digest();
  }
  return crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update('liveconnect-backup-code-enc-v1')
    .digest();
}

function encryptBackupCode(plainCode: string, readEnv?: ReadEnvFn): string {
  const key = getBackupCodeCipherKey(readEnv);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainCode), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptBackupCode(encryptedPayload: string | null | undefined, readEnv?: ReadEnvFn): string | null {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') return null;
  try {
    const parts = encryptedPayload.split('.');
    if (parts.length !== 3) return null;
    const key = getBackupCodeCipherKey(readEnv);
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

export function generateBackupCodesForUser(userId: string, readEnv?: ReadEnvFn): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < 10) {
    const c = generateSingleBackupCode();
    if (!seen.has(c)) {
      seen.add(c);
      codes.push(c);
    }
  }
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);
  const insert = db.prepare(
    'INSERT INTO backup_codes (id, user_id, code_hash, code_enc, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
  );
  for (const code of codes) {
    const normalized = normalizeBackupCodeInput(code);
    insert.run(
      generateId(),
      userId,
      hashBackupCode(userId, normalized, readEnv),
      encryptBackupCode(code, readEnv),
      nowIso
    );
  }
  return codes;
}

export function getUnusedBackupCodesForUser(userId: string, readEnv?: ReadEnvFn): string[] {
  const rows = db
    .prepare(
      'SELECT code_enc FROM backup_codes WHERE user_id = ? AND used_at IS NULL ORDER BY created_at ASC, rowid ASC'
    )
    .all(userId) as Array<{ code_enc?: string | null }>;
  const codes: string[] = [];
  for (const row of rows) {
    const plain = decryptBackupCode(row.code_enc, readEnv);
    if (plain) codes.push(plain);
  }
  return codes;
}

export function getUnusedBackupCodesCount(userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM backup_codes WHERE user_id = ? AND used_at IS NULL')
    .get(userId) as { cnt?: number } | undefined;
  return Number(row?.cnt || 0);
}

export function verifyAndConsumeBackupCode(
  userId: string,
  submittedCode: string,
  readEnv?: ReadEnvFn
): boolean {
  const normalized = normalizeBackupCodeInput(submittedCode);
  if (normalized.length !== 8) return false;
  const candidateHash = hashBackupCode(userId, normalized, readEnv);
  const rows = db
    .prepare('SELECT id, code_hash FROM backup_codes WHERE user_id = ? AND used_at IS NULL')
    .all(userId) as Array<{ id: string; code_hash: string }>;

  let matchedRowId: string | null = null;
  for (const row of rows) {
    if (timingSafeEqualStr(String(row.code_hash), candidateHash)) {
      matchedRowId = row.id;
    }
  }
  if (!matchedRowId) return false;

  const info = db
    .prepare('UPDATE backup_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .run(new Date().toISOString(), matchedRowId);
  return Number(info?.changes || 0) === 1;
}

// ---------- WebAuthn / Passkeys Safe Loader & Origin Config ----------

let simpleWebAuthnChecked = false;
let simpleWebAuthnModule: any = null;
let simpleWebAuthnError: string | null = null;

export function getSimpleWebAuthn(): {
  ok: boolean;
  mod: any;
  error: string | null;
} {
  if (!simpleWebAuthnChecked) {
    simpleWebAuthnChecked = true;
    try {
      const loader =
        typeof require === 'function'
          ? require
          : createRequire(path.join(process.cwd(), 'package.json'));
      simpleWebAuthnModule = loader('@simplewebauthn/server');
    } catch (err: any) {
      simpleWebAuthnModule = null;
      simpleWebAuthnError = err?.message || 'Passkey library unavailable';
      console.warn('[LiveConnect Security] @simplewebauthn/server could not be loaded:', simpleWebAuthnError);
    }
  }
  return {
    ok: Boolean(simpleWebAuthnModule),
    mod: simpleWebAuthnModule,
    error: simpleWebAuthnError,
  };
}

export function parseAndroidSha256Fingerprints(readEnv: ReadEnvFn): string[] {
  const raw = readEnv('ANDROID_SHA256_FINGERPRINTS');
  if (!raw) return [];
  const items = raw
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s) || /^[0-9A-F]{64}$/.test(s))
    .map((s) => {
      if (s.includes(':')) return s;
      return s.match(/.{2}/g)?.join(':') || s;
    });
  return Array.from(new Set(items));
}

export function formatAndroidOriginFromSha256(colonHex: string): string | null {
  try {
    const hex = String(colonHex || '').replace(/:/g, '').trim();
    if (!/^[0-9A-Fa-f]{64}$/.test(hex)) return null;
    const b64url = Buffer.from(hex, 'hex').toString('base64url');
    return `android:apk-key-hash:${b64url}`;
  } catch {
    return null;
  }
}

export function buildAssetLinksPayload(readEnv: ReadEnvFn) {
  const fingerprints = parseAndroidSha256Fingerprints(readEnv);
  if (fingerprints.length === 0) {
    return [];
  }
  return [
    {
      relation: [
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ],
      target: {
        namespace: 'android_app',
        package_name: 'com.liveconnect.app',
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}

export function getWebAuthnRpInfo(req: express.Request, readEnv: ReadEnvFn): {
  rpName: string;
  rpID: string;
  expectedOrigins: string[];
} {
  const rpName = 'LiveConnect';
  const appUrlRaw = readEnv('APP_URL');
  const origins = new Set<string>();
  let rpID = '';

  if (appUrlRaw) {
    try {
      const parsed = new URL(appUrlRaw);
      rpID = parsed.hostname;
      origins.add(parsed.origin);
    } catch {}
  }

  const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();

  if (forwardedHost) {
    const hostWithoutPort = forwardedHost.split(':')[0];
    if (!rpID) rpID = hostWithoutPort;
    origins.add(`${protoHeader === 'http' ? 'http' : 'https'}://${forwardedHost}`);
  }

  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (reqOrigin && /^https?:\/\//i.test(reqOrigin)) {
    try {
      const originHost = new URL(reqOrigin).hostname;
      if (originHost === rpID || originHost === 'localhost') {
        origins.add(reqOrigin);
      }
    } catch {}
  }

  if (!rpID) {
    rpID = 'localhost';
  }

  for (const fp of parseAndroidSha256Fingerprints(readEnv)) {
    const androidOrigin = formatAndroidOriginFromSha256(fp);
    if (androidOrigin) origins.add(androidOrigin);
  }

  return {
    rpName,
    rpID,
    expectedOrigins: Array.from(origins),
  };
}

// ---------- Security Alerts & Conditional Security Emails ----------

async function sendSecurityAlertEmailIfEnabled(
  toEmail: string | null | undefined,
  title: string,
  detail: string,
  deviceLabel: string | null,
  city: string | null,
  readEnv: ReadEnvFn
): Promise<void> {
  if (!toEmail || !toEmail.includes('@')) return;
  if (readEnv('DISABLE_SMTP') === 'true') return;

  const host = readEnv('SMTP_HOST');
  const rawPort = readEnv('SMTP_PORT');
  const port = /^\d+$/.test(rawPort) ? parseInt(rawPort, 10) : NaN;
  const user = readEnv('SMTP_USER');
  const pass = readEnv('SMTP_PASS');
  const fromAddr = getFromAddress('LiveConnect Security', readEnv);
  if (!host || !Number.isFinite(port) || port <= 0 || !user || !pass || !fromAddr) {
    return;
  }

  try {
    const isSecure = port === 465;
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: isSecure,
      requireTLS: !isSecure,
      auth: { user, pass },
      lookup: (hostname: string, _options: any, callback: any) => {
        dns.lookup(hostname, { family: 4 }, callback);
      },
      connectionTimeout: 10000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
    } as any);

    const metaLine = [deviceLabel ? `Device: ${deviceLabel}` : null, city ? `Location: ${city}` : null]
      .filter(Boolean)
      .join(' · ');

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#09090b;margin:0;padding:24px;color:#f4f4f5;">
  <div style="max-width:480px;margin:0 auto;background:#18181b;border:1px solid #27272a;border-radius:16px;padding:28px 24px;">
    <h2 style="margin:0 0 8px 0;font-size:20px;color:#38bdf8;">LiveConnect Security</h2>
    <h3 style="margin:0 0 12px 0;font-size:17px;color:#ffffff;">${title}</h3>
    <p style="margin:0 0 14px 0;font-size:14px;line-height:1.5;color:#d4d4d8;">${detail}</p>
    ${metaLine ? `<p style="margin:0 0 14px 0;font-size:12px;color:#a1a1aa;">${metaLine}</p>` : ''}
    <p style="margin:0;font-size:12px;color:#71717a;">If this wasn't you, open Settings &gt; Security in LiveConnect right away to check your devices and change your password.</p>
  </div>
</body>
</html>`;

    await transporter.sendMail({
      from: fromAddr,
      to: toEmail,
      subject: `LiveConnect Security: ${title}`,
      html,
    });
  } catch (err: any) {
    // Skip silently on SMTP errors or quota limits
    console.warn('[Security Alert Email] Skipped:', err?.message || 'error');
  }
}

export function recordSecurityAlert(params: {
  userId: string;
  userEmail?: string | null;
  type: SecurityAlertType;
  title: string;
  detail: string;
  deviceLabel?: string | null;
  city?: string | null;
  readEnv?: ReadEnvFn;
}) {
  const id = `seca_${generateId().replace(/-/g, '').slice(0, 20)}`;
  const nowIso = new Date().toISOString();
  const deviceLabel = params.deviceLabel || null;
  const city = params.city || null;

  db.prepare(
    `INSERT INTO security_alerts (id, user_id, type, title, detail, device_label, city, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(id, params.userId, params.type, params.title, params.detail, deviceLabel, city, nowIso);

  // Also insert an in-app notification row
  try {
    const notifId = `notif_sec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const notifMessage = [params.detail, deviceLabel, city].filter(Boolean).join(' · ');
    db.prepare(
      `INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
       VALUES (?, ?, 'system', 'security_alert', ?, ?, ?, ?, 0, ?)`
    ).run(
      notifId,
      params.userId,
      params.title,
      notifMessage,
      id,
      JSON.stringify({ id: 'system', display_name: 'LiveConnect Security', username: 'security' }),
      nowIso
    );
  } catch {}

  if (SECURITY_ALERT_EMAIL_TYPES.has(params.type) && params.userEmail && params.readEnv) {
    void sendSecurityAlertEmailIfEnabled(
      params.userEmail,
      params.title,
      params.detail,
      deviceLabel,
      city,
      params.readEnv
    );
  }

  return {
    id,
    type: params.type,
    title: params.title,
    detail: params.detail,
    deviceLabel,
    city,
    createdAt: nowIso,
    readAt: null,
  };
}

export function hasUserSeenDeviceBefore(
  userId: string,
  deviceId: string | null | undefined,
  lastKnownDeviceId: string | null | undefined
): { isNewDevice: boolean } {
  if (!deviceId) return { isNewDevice: false };
  // Check whether user has any prior login footprint at all (skip warning on brand-new signup / first login)
  const existingSessions = db
    .prepare('SELECT device_id FROM sessions WHERE user_id = ?')
    .all(userId) as Array<{ device_id?: string | null }>;

  const hasPriorHistory = existingSessions.length > 0 || Boolean(lastKnownDeviceId);
  if (!hasPriorHistory) {
    return { isNewDevice: false };
  }

  if (lastKnownDeviceId && lastKnownDeviceId === deviceId) {
    return { isNewDevice: false };
  }
  if (existingSessions.some((s) => s.device_id && s.device_id === deviceId)) {
    return { isNewDevice: false };
  }
  const seenAlertRow = db
    .prepare(
      "SELECT id FROM security_alerts WHERE user_id = ? AND type = 'new_device_login' AND detail LIKE ? LIMIT 1"
    )
    .get(userId, `%${deviceId.slice(0, 16)}%`) as { id?: string } | undefined;
  if (seenAlertRow?.id) {
    return { isNewDevice: false };
  }

  return { isNewDevice: true };
}

export function getUnreadSecurityAlertsCount(userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM security_alerts WHERE user_id = ? AND read_at IS NULL')
    .get(userId) as { cnt?: number } | undefined;
  return Number(row?.cnt || 0);
}

// ---------- Firestore 2-Step Verification Durability Helpers ----------

export function getBackupCodeHashesForUser(userId: string): string[] {
  const rows = db
    .prepare('SELECT code_hash FROM backup_codes WHERE user_id = ? AND used_at IS NULL ORDER BY created_at ASC')
    .all(userId) as Array<{ code_hash: string }>;
  return rows
    .map((r) => String(r.code_hash || '').trim())
    .filter((h) => h.length >= 16 && h.length <= 128)
    .slice(0, 10);
}

export function restoreUserTwoStepFromFsRecord(
  userId: string,
  fsDoc: Record<string, any> | null | undefined
): boolean {
  if (!fsDoc || typeof fsDoc !== 'object' || typeof fsDoc.enabled !== 'boolean') {
    return false;
  }

  const existing = db
    .prepare('SELECT user_id FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { user_id?: string } | undefined;
  if (existing?.user_id) {
    return false;
  }

  const enabled = Boolean(fsDoc.enabled);
  const rawMethod = typeof fsDoc.method === 'string' ? fsDoc.method : null;
  const method: TwoStepMethod | null =
    enabled && (rawMethod === 'email' || rawMethod === 'password' || rawMethod === 'totp')
      ? rawMethod
      : enabled
        ? 'email'
        : null;
  const totpSecretEnc =
    enabled && method === 'totp' && typeof fsDoc.totpSecretEnc === 'string' && fsDoc.totpSecretEnc.trim()
      ? fsDoc.totpSecretEnc.trim().slice(0, 512)
      : null;

  const backupHashes = Array.isArray(fsDoc.backupCodeHashes)
    ? fsDoc.backupCodeHashes
        .filter((h): h is string => typeof h === 'string' && h.trim().length >= 16 && h.trim().length <= 128)
        .map((h) => h.trim())
        .slice(0, 10)
    : [];

  const nowIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT OR IGNORE INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(userId, enabled ? 1 : 0, method, totpSecretEnc, nowIso);

    if (enabled && backupHashes.length > 0 && getUnusedBackupCodesCount(userId) === 0) {
      const insertBackup = db.prepare(
        'INSERT INTO backup_codes (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)'
      );
      for (const codeHash of backupHashes) {
        insertBackup.run(generateId(), userId, codeHash, nowIso);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  return enabled;
}

export async function syncTwoStepToFirestoreIfPossible(
  req: express.Request,
  userId: string
): Promise<boolean> {
  const fbToken = (req as any).firebaseAuthToken as string | undefined;
  const fbUid = (req as any).firebaseUid as string | undefined;
  if (!fbToken || !fbUid) return false;

  try {
    const secRow = db
      .prepare('SELECT two_step_enabled, two_step_method, totp_secret_enc FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userId) as
      | { two_step_enabled?: number; two_step_method?: string | null; totp_secret_enc?: string | null }
      | undefined;

    const enabled = Boolean(secRow?.two_step_enabled);
    const method = enabled ? String(secRow?.two_step_method || 'email') : null;
    const totpSecretEnc =
      enabled && method === 'totp' && secRow?.totp_secret_enc ? String(secRow.totp_secret_enc) : null;
    const backupCodeHashes = enabled ? getBackupCodeHashesForUser(userId) : [];

    return await Promise.race<boolean>([
      fsRestSetOrPatchDoc(
        fbToken,
        `users/${fbUid}/security/two_step`,
        {
          userId: fbUid,
          enabled,
          method,
          totpSecretEnc,
          backupCodeHashes,
        },
        { serverTimestampKeys: ['updatedAt'] }
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
    ]);
  } catch {
    return false;
  }
}

const twoStepRestoreCheckedAt = new Map<string, number>();

export async function restoreTwoStepFromFirestoreIfMissing(
  req: express.Request,
  userId: string,
  fbTokenOverride?: string | null,
  fbUidOverride?: string | null
): Promise<boolean> {
  const existing = db
    .prepare('SELECT user_id FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { user_id?: string } | undefined;
  if (existing?.user_id) return false;

  const fbToken = fbTokenOverride || ((req as any).firebaseAuthToken as string | undefined);
  const fbUid = fbUidOverride || ((req as any).firebaseUid as string | undefined);
  if (!fbToken || !fbUid) return false;

  if (!fbTokenOverride) {
    const lastCheck = twoStepRestoreCheckedAt.get(userId) || 0;
    if (Date.now() - lastCheck < 15_000) {
      return false;
    }
    twoStepRestoreCheckedAt.set(userId, Date.now());
  }

  try {
    const fsDoc = await Promise.race<Record<string, any> | null>([
      fsRestGetDoc(fbToken, `users/${fbUid}/security/two_step`),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (!fsDoc) return false;
    return restoreUserTwoStepFromFsRecord(userId, fsDoc);
  } catch {
    return false;
  }
}
