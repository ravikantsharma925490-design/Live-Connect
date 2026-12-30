import crypto from 'crypto';
import path from 'path';
import { createRequire } from 'module';
import type express from 'express';
import nodemailer from 'nodemailer';
import dns from 'dns';
import {
  db,
  generateId,
  getAppSetting,
  setAppSetting,
  getDeterministicProjectSecret,
  SUPER_ADMIN_EMAIL,
} from './db';
import { getClientIpFromRequest, lookupIpGeo } from './friendsHelpers';
import { fsRestGetDocWithStatus, fsRestSetOrPatchDoc } from './firestoreRest';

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

export type TwoStepMethod = 'google' | 'email' | 'password' | 'totp';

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
  cachedSecurityHmacSecret = getDeterministicProjectSecret('liveconnect-security-hmac-v1');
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
    if (
      parsed.method !== 'google' &&
      parsed.method !== 'email' &&
      parsed.method !== 'password' &&
      parsed.method !== 'totp'
    ) {
      return null;
    }
    return { userId: parsed.uid, method: parsed.method };
  } catch {
    return null;
  }
}

// ---------- RFC 6238 TOTP & AES-256-GCM Encryption ----------

export function isTotpKeyConfigured(_readEnv: ReadEnvFn): boolean {
  return true;
}

function getDeterministicTotpKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(getDeterministicProjectSecret('liveconnect-totp-enc-v1'), 'utf8')
    .digest();
}

function getTotpEncryptionKey(readEnv?: ReadEnvFn): Buffer {
  const raw = (
    (readEnv ? readEnv('TWO_STEP_ENC_KEY') : '') ||
    process.env.TWO_STEP_ENC_KEY ||
    ''
  ).trim();
  if (raw.length >= 16) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  return getDeterministicTotpKey();
}

export function encryptTotpSecret(secretBase32: string, readEnv: ReadEnvFn): string {
  const key = getTotpEncryptionKey(readEnv);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptTotpSecret(encryptedPayload: string | null | undefined, readEnv: ReadEnvFn): string | null {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') return null;
  const parts = encryptedPayload.split('.');
  if (parts.length !== 3) return null;

  const primaryKey = getTotpEncryptionKey(readEnv);
  const fallbackKey = getDeterministicTotpKey();
  const keysToTry = primaryKey.equals(fallbackKey) ? [primaryKey] : [primaryKey, fallbackKey];

  for (const key of keysToTry) {
    try {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const ciphertext = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plain.toString('utf8');
    } catch {}
  }
  return null;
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

function getDeterministicBackupCodeCipherKey(): Buffer {
  return crypto
    .createHmac('sha256', getDeterministicProjectSecret('liveconnect-security-hmac-v1'))
    .update('liveconnect-backup-code-enc-v1')
    .digest();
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
  const parts = encryptedPayload.split('.');
  if (parts.length !== 3) return null;
  const primaryKey = getBackupCodeCipherKey(readEnv);
  const fallbackKey = getDeterministicBackupCodeCipherKey();
  const keys = primaryKey.equals(fallbackKey) ? [primaryKey] : [primaryKey, fallbackKey];
  for (const key of keys) {
    try {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const ciphertext = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plain.toString('utf8');
    } catch {}
  }
  return null;
}

export function encryptBackupCodesList(codes: string[], readEnv?: ReadEnvFn): string | null {
  try {
    const clean = codes
      .filter((c) => typeof c === 'string' && c.trim().length > 0)
      .map((c) => c.trim())
      .slice(0, 10);
    if (clean.length === 0) return null;
    const key = getBackupCodeCipherKey(readEnv);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(clean), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
    return payload.length <= 2048 ? payload : null;
  } catch {
    return null;
  }
}

export function decryptBackupCodesList(blob: string | null | undefined, readEnv?: ReadEnvFn): string[] {
  if (!blob || typeof blob !== 'string') return [];
  const parts = blob.split('.');
  if (parts.length !== 3) return [];
  const primaryKey = getBackupCodeCipherKey(readEnv);
  const fallbackKey = getDeterministicBackupCodeCipherKey();
  const keys = primaryKey.equals(fallbackKey) ? [primaryKey] : [primaryKey, fallbackKey];
  for (const key of keys) {
    try {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const ciphertext = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain);
      if (Array.isArray(parsed)) {
        return parsed.filter((c): c is string => typeof c === 'string' && c.trim().length >= 4).slice(0, 10);
      }
    } catch {}
  }
  return [];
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

  const nowIso = new Date().toISOString();
  const info = db
    .prepare('UPDATE backup_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .run(nowIso, matchedRowId);
  const consumed = Number(info?.changes || 0) === 1;
  if (consumed) {
    try {
      db.prepare('UPDATE user_security SET updated_at = ? WHERE user_id = ?').run(nowIso, userId);
    } catch {}
  }
  return consumed;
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
      JSON.stringify({ id: 'system', username: 'system', display_name: 'System', avatar_url: null }),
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

export function buildTwoStepFirestorePayload(
  userId: string,
  fbUid: string,
  readEnv?: ReadEnvFn
): {
  userId: string;
  enabled: boolean;
  method: string | null;
  totpSecretEnc: string | null;
  backupCodeHashes: string[];
  backupCodesEnc: string | null;
} {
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
  const unusedPlainCodes = enabled ? getUnusedBackupCodesForUser(userId, readEnv) : [];
  const backupCodesEnc = enabled && unusedPlainCodes.length > 0 ? encryptBackupCodesList(unusedPlainCodes, readEnv) : null;

  return {
    userId: fbUid,
    enabled,
    method,
    totpSecretEnc,
    backupCodeHashes,
    backupCodesEnc,
  };
}

export function restoreUserTwoStepFromFsRecord(
  userId: string,
  fsDoc: Record<string, any> | null | undefined,
  readEnv?: ReadEnvFn
): boolean {
  if (!fsDoc || typeof fsDoc !== 'object' || typeof fsDoc.enabled !== 'boolean') {
    return false;
  }

  const existing = db
    .prepare('SELECT user_id, two_step_enabled, updated_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { user_id?: string; two_step_enabled?: number; updated_at?: string | null } | undefined;

  const fsUpdatedMs = fsDoc.updatedAt ? Date.parse(String(fsDoc.updatedAt)) : 0;
  const localUpdatedMs = existing?.updated_at ? Date.parse(String(existing.updated_at)) : 0;
  const fsEnabled = Boolean(fsDoc.enabled);

  if (existing?.user_id) {
    const localEnabled = Boolean(existing.two_step_enabled);
    if (localEnabled === fsEnabled) {
      // Same state: still backfill backup codes if SQLite has 2-step ON with 0 unused codes
      if (fsEnabled && getUnusedBackupCodesCount(userId) === 0 && Array.isArray(fsDoc.backupCodeHashes) && fsDoc.backupCodeHashes.length > 0) {
        const decryptedPlainCodes = decryptBackupCodesList(fsDoc.backupCodesEnc, readEnv);
        const plainByHash = new Map<string, string>();
        for (const plain of decryptedPlainCodes) {
          const norm = normalizeBackupCodeInput(plain);
          if (norm.length === 8) plainByHash.set(hashBackupCode(userId, norm, readEnv), plain);
        }
        const iso = Number.isFinite(fsUpdatedMs) && fsUpdatedMs > 0 ? new Date(fsUpdatedMs).toISOString() : new Date().toISOString();
        const insertBackup = db.prepare(
          'INSERT INTO backup_codes (id, user_id, code_hash, code_enc, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
        );
        for (const h of fsDoc.backupCodeHashes.filter((x): x is string => typeof x === 'string' && x.trim().length >= 16 && x.trim().length <= 128).slice(0, 10)) {
          const codeHash = h.trim();
          const matchedPlain = plainByHash.get(codeHash) || null;
          insertBackup.run(generateId(), userId, codeHash, matchedPlain ? encryptBackupCode(matchedPlain, readEnv) : null, iso);
        }
        return true;
      }
      return false;
    }

    const fsIsNewer =
      Number.isFinite(fsUpdatedMs) &&
      fsUpdatedMs > 0 &&
      (!Number.isFinite(localUpdatedMs) || localUpdatedMs <= 0 || fsUpdatedMs > localUpdatedMs);
    if (!fsIsNewer) {
      return false;
    }
  }

  const enabled = fsEnabled;
  const rawMethod = typeof fsDoc.method === 'string' ? fsDoc.method : null;
  const method: TwoStepMethod | null =
    enabled &&
    (rawMethod === 'google' || rawMethod === 'email' || rawMethod === 'password' || rawMethod === 'totp')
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

  const decryptedPlainCodes = decryptBackupCodesList(fsDoc.backupCodesEnc, readEnv);
  const plainByHash = new Map<string, string>();
  for (const plain of decryptedPlainCodes) {
    const norm = normalizeBackupCodeInput(plain);
    if (norm.length === 8) {
      plainByHash.set(hashBackupCode(userId, norm, readEnv), plain);
    }
  }

  const effectiveIso =
    Number.isFinite(fsUpdatedMs) && fsUpdatedMs > 0
      ? new Date(fsUpdatedMs).toISOString()
      : new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at, cloud_synced_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         two_step_enabled = excluded.two_step_enabled,
         two_step_method = excluded.two_step_method,
         totp_secret_enc = excluded.totp_secret_enc,
         updated_at = excluded.updated_at,
         cloud_synced_at = excluded.cloud_synced_at`
    ).run(userId, enabled ? 1 : 0, method, totpSecretEnc, effectiveIso, effectiveIso);

    if (!enabled) {
      db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);
    } else if (backupHashes.length > 0) {
      db.prepare('DELETE FROM backup_codes WHERE user_id = ? AND used_at IS NULL').run(userId);
      const insertBackup = db.prepare(
        'INSERT INTO backup_codes (id, user_id, code_hash, code_enc, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
      );
      for (let i = 0; i < backupHashes.length; i++) {
        const codeHash = backupHashes[i];
        const matchedPlain = plainByHash.get(codeHash) || null;
        const codeEnc = matchedPlain ? encryptBackupCode(matchedPlain, readEnv) : null;
        insertBackup.run(generateId(), userId, codeHash, codeEnc, effectiveIso);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  twoStepRestoreCheckedAt.delete(userId);
  return enabled;
}

const twoStepRestoreCheckedAt = new Map<string, number>();
const twoStepCloudVerifiedAt = new Map<string, number>();

export function hasRecentTwoStepCloudVerification(userId: string): boolean {
  const ts = twoStepCloudVerifiedAt.get(userId) || 0;
  return ts > 0 && Date.now() - ts < 30 * 60 * 1000;
}

export function markTwoStepCloudSynced(userId: string, syncedAtIso?: string): void {
  const now = Date.now();
  twoStepRestoreCheckedAt.set(userId, now);
  twoStepCloudVerifiedAt.set(userId, now);
  try {
    const row = db
      .prepare('SELECT updated_at FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userId) as { updated_at?: string | null } | undefined;
    const effectiveSyncIso = syncedAtIso || row?.updated_at || new Date(now).toISOString();
    db.prepare('UPDATE user_security SET cloud_synced_at = ? WHERE user_id = ?').run(effectiveSyncIso, userId);
  } catch {}
}

export function isTwoStepCloudSyncedForCurrentVersion(userId: string): boolean {
  if (hasRecentTwoStepCloudVerification(userId)) return true;
  try {
    const row = db
      .prepare('SELECT two_step_enabled, updated_at, cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userId) as { two_step_enabled?: number; updated_at?: string | null; cloud_synced_at?: string | null } | undefined;
    if (!row?.two_step_enabled) return true;
    if (!row.cloud_synced_at) return false;
    const syncedMs = Date.parse(String(row.cloud_synced_at));
    const updatedMs = row.updated_at ? Date.parse(String(row.updated_at)) : 0;
    if (!Number.isFinite(syncedMs) || syncedMs <= 0) return false;
    if (!Number.isFinite(updatedMs) || updatedMs <= 0) return true;
    return syncedMs >= updatedMs - 2000;
  } catch {
    return false;
  }
}

export async function syncTwoStepToFirestoreIfPossible(
  req: express.Request,
  userId: string,
  fbTokenOverride?: string | null,
  fbUidOverride?: string | null,
  readEnv?: ReadEnvFn
): Promise<boolean> {
  const fbToken = fbTokenOverride || ((req as any).firebaseAuthToken as string | undefined);
  const fbUid = fbUidOverride || ((req as any).firebaseUid as string | undefined);
  if (!fbToken || !fbUid) return false;

  try {
    const docPayload = buildTwoStepFirestorePayload(userId, fbUid, readEnv);

    const attemptWrite = () =>
      Promise.race<boolean>([
        fsRestSetOrPatchDoc(
          fbToken,
          `users/${fbUid}/security/two_step`,
          docPayload,
          { serverTimestampKeys: ['updatedAt'] }
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
      ]);

    const ok = await attemptWrite();
    if (ok) {
      markTwoStepCloudSynced(userId);
      return true;
    }
    // Brief retry once on transient failure
    const retryOk = await attemptWrite();
    if (retryOk) {
      markTwoStepCloudSynced(userId);
      return true;
    }
    twoStepCloudVerifiedAt.delete(userId);
    return false;
  } catch {
    twoStepCloudVerifiedAt.delete(userId);
    return false;
  }
}

export async function restoreTwoStepFromFirestoreIfMissing(
  req: express.Request,
  userId: string,
  fbTokenOverride?: string | null,
  fbUidOverride?: string | null,
  readEnv?: ReadEnvFn
): Promise<boolean> {
  const existing = db
    .prepare('SELECT user_id, two_step_enabled, updated_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { user_id?: string; two_step_enabled?: number; updated_at?: string | null } | undefined;

  const fbToken = fbTokenOverride || ((req as any).firebaseAuthToken as string | undefined);
  const fbUid = fbUidOverride || ((req as any).firebaseUid as string | undefined);
  if (!fbToken || !fbUid) return false;

  if (!fbTokenOverride && existing?.user_id) {
    const lastCheck = twoStepRestoreCheckedAt.get(userId) || 0;
    if (Date.now() - lastCheck < 15_000) {
      return false;
    }
  }

  try {
    const fsRes = await Promise.race<{
      ok: boolean;
      notFound: boolean;
      status: number;
      data: Record<string, any> | null;
    }>([
      fsRestGetDocWithStatus(fbToken, `users/${fbUid}/security/two_step`),
      new Promise<{ ok: false; notFound: false; status: 0; data: null }>((resolve) =>
        setTimeout(() => resolve({ ok: false, notFound: false, status: 0, data: null }), 8000)
      ),
    ]);

    // Only cache throttle timestamp if Firestore actually answered cleanly (200 or 404)
    if (fsRes.ok || fsRes.notFound) {
      twoStepRestoreCheckedAt.set(userId, Date.now());
    }

    if (!fsRes.ok || !fsRes.data) {
      // Backfill Firestore immediately (awaited) if document truly didn't exist (404) and SQLite has 2-step enabled
      if (fsRes.notFound && existing?.two_step_enabled) {
        await syncTwoStepToFirestoreIfPossible(req, userId, fbToken, fbUid, readEnv);
      }
      return false;
    }

    const fsDoc = fsRes.data;
    const restored = restoreUserTwoStepFromFsRecord(userId, fsDoc, readEnv);

    // IMPORTANT: Never overwrite an enabled Firestore 2-step config from a passive middleware read
    // when local SQLite has two_step_enabled = 0 (prevents stale snapshots / clock skew from disabling cloud 2SV).
    if (!restored && existing?.user_id && existing.two_step_enabled) {
      const fsUpdatedMs = fsDoc.updatedAt ? Date.parse(String(fsDoc.updatedAt)) : 0;
      const localUpdatedMs = existing.updated_at ? Date.parse(String(existing.updated_at)) : 0;
      if (
        !fsDoc.enabled &&
        Number.isFinite(localUpdatedMs) &&
        localUpdatedMs > 0 &&
        (!Number.isFinite(fsUpdatedMs) || localUpdatedMs > fsUpdatedMs + 2000)
      ) {
        await syncTwoStepToFirestoreIfPossible(req, userId, fbToken, fbUid, readEnv);
        return false;
      }
    }

    markTwoStepCloudSynced(userId, typeof fsDoc.updatedAt === 'string' ? fsDoc.updatedAt : undefined);
    return restored;
  } catch {
    return false;
  }
}

// ---------- Firestore Credentials (Password & Passkeys) + Passkey Vault Helpers ----------

function getDeterministicCredentialsCipherKey(): Buffer {
  return crypto
    .createHmac('sha256', getDeterministicProjectSecret('liveconnect-security-hmac-v1'))
    .update('liveconnect-credentials-enc-v1')
    .digest();
}

function getCredentialsCipherKey(readEnv?: ReadEnvFn): Buffer {
  const rawEncKey = (
    (readEnv ? readEnv('TWO_STEP_ENC_KEY') : '') ||
    process.env.TWO_STEP_ENC_KEY ||
    ''
  ).trim();
  if (rawEncKey.length >= 16) {
    return crypto
      .createHmac('sha256', rawEncKey)
      .update('liveconnect-credentials-enc-v1')
      .digest();
  }
  return crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update('liveconnect-credentials-enc-v1')
    .digest();
}

export function encryptCredentialsText(plainText: string, readEnv?: ReadEnvFn): string {
  const key = getCredentialsCipherKey(readEnv);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptCredentialsText(encryptedPayload: string | null | undefined, readEnv?: ReadEnvFn): string | null {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') return null;
  const parts = encryptedPayload.split('.');
  if (parts.length !== 3) return null;
  const primaryKey = getCredentialsCipherKey(readEnv);
  const fallbackKey = getDeterministicCredentialsCipherKey();
  const keys = primaryKey.equals(fallbackKey) ? [primaryKey] : [primaryKey, fallbackKey];
  for (const key of keys) {
    try {
      const iv = Buffer.from(parts[0], 'base64url');
      const tag = Buffer.from(parts[1], 'base64url');
      const ciphertext = Buffer.from(parts[2], 'base64url');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plain.toString('utf8');
    } catch {}
  }
  return null;
}

export function touchUserPasswordUpdatedAt(userId: string, nowIso?: string): string {
  const ts = nowIso || new Date().toISOString();
  db.prepare(
    `INSERT INTO user_security (user_id, two_step_enabled, updated_at, password_updated_at, credentials_cloud_synced_at)
     VALUES (?, 0, ?, ?, NULL)
     ON CONFLICT(user_id) DO UPDATE SET
       password_updated_at = excluded.password_updated_at,
       credentials_cloud_synced_at = NULL`
  ).run(userId, ts, ts);
  credentialsCloudVerifiedAt.delete(userId);
  return ts;
}

export function touchUserPasskeysUpdatedAt(userId: string, nowIso?: string): string {
  const ts = nowIso || new Date().toISOString();
  db.prepare(
    `INSERT INTO user_security (user_id, two_step_enabled, updated_at, passkeys_updated_at, credentials_cloud_synced_at)
     VALUES (?, 0, ?, ?, NULL)
     ON CONFLICT(user_id) DO UPDATE SET
       passkeys_updated_at = excluded.passkeys_updated_at,
       credentials_cloud_synced_at = NULL`
  ).run(userId, ts, ts);
  credentialsCloudVerifiedAt.delete(userId);
  return ts;
}

export interface PasskeyBackupRecord {
  id: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string | null;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface UserCredentialsFirestorePayload {
  userId: string;
  passwordHashEnc: string | null;
  passwordUpdatedAt: string | null;
  passkeysEnc: string | null;
  passkeysCount: number;
}

export function buildCredentialsFirestorePayload(
  userId: string,
  fbUid: string,
  readEnv?: ReadEnvFn
): UserCredentialsFirestorePayload {
  const userRow = db
    .prepare('SELECT password_hash, updated_at FROM users WHERE id = ? LIMIT 1')
    .get(userId) as { password_hash?: string | null; updated_at?: string | null } | undefined;

  const secRow = db
    .prepare('SELECT password_updated_at, passkeys_updated_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { password_updated_at?: string | null; passkeys_updated_at?: string | null } | undefined;

  const pkRows = db
    .prepare(
      'SELECT id, credential_id, public_key, counter, transports, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC LIMIT 20'
    )
    .all(userId) as Array<{
    id: string;
    credential_id: string;
    public_key: string;
    counter: number;
    transports?: string | null;
    name: string;
    created_at: string;
    last_used_at?: string | null;
  }>;

  const passwordHash =
    typeof userRow?.password_hash === 'string' && userRow.password_hash.trim().length >= 20
      ? userRow.password_hash.trim()
      : null;

  let passwordHashEnc: string | null = null;
  if (passwordHash) {
    const encPw = encryptCredentialsText(passwordHash, readEnv);
    if (encPw.length <= 1024) {
      passwordHashEnc = encPw;
    }
  }
  const passwordUpdatedAt = passwordHashEnc
    ? String(secRow?.password_updated_at || userRow?.updated_at || new Date().toISOString()).slice(0, 64)
    : secRow?.password_updated_at
      ? String(secRow.password_updated_at).slice(0, 64)
      : null;

  const passkeyItems: PasskeyBackupRecord[] = pkRows.map((r) => ({
    id: String(r.id),
    credentialId: String(r.credential_id),
    publicKey: String(r.public_key),
    counter: Number(r.counter || 0),
    transports: r.transports ? String(r.transports).slice(0, 256) : null,
    name: String(r.name || 'Passkey').slice(0, 64),
    createdAt: String(r.created_at || new Date().toISOString()),
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
  }));

  const passkeysUpdatedAt = secRow?.passkeys_updated_at || (passkeyItems.length > 0 ? passkeyItems[0].createdAt : null);
  let passkeysEnc: string | null = null;
  if (passkeyItems.length > 0 || passkeysUpdatedAt) {
    let itemsToEncode = [...passkeyItems];
    while (itemsToEncode.length >= 0) {
      const candidate = encryptCredentialsText(
        JSON.stringify({
          updatedAt: passkeysUpdatedAt || new Date().toISOString(),
          items: itemsToEncode,
        }),
        readEnv
      );
      if (candidate.length <= 16384) {
        passkeysEnc = candidate;
        break;
      }
      if (itemsToEncode.length === 0) break;
      itemsToEncode.pop();
    }
  }

  return {
    userId: fbUid,
    passwordHashEnc,
    passwordUpdatedAt,
    passkeysEnc,
    passkeysCount: Math.min(20, passkeyItems.length),
  };
}

export function restoreUserCredentialsFromFsRecord(
  userId: string,
  fsDoc: Record<string, any> | null | undefined,
  readEnv?: ReadEnvFn
): boolean {
  if (!fsDoc || typeof fsDoc !== 'object') return false;

  const existingUser = db
    .prepare('SELECT id, password_hash FROM users WHERE id = ? LIMIT 1')
    .get(userId) as { id?: string; password_hash?: string | null } | undefined;
  if (!existingUser?.id) return false;

  const existingSec = db
    .prepare('SELECT user_id, password_updated_at, passkeys_updated_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as
    | { user_id?: string; password_updated_at?: string | null; passkeys_updated_at?: string | null }
    | undefined;

  const nowIso = new Date().toISOString();
  let changed = false;

  if (typeof fsDoc.passwordHashEnc === 'string' && fsDoc.passwordHashEnc.trim()) {
    const plainHash = decryptCredentialsText(fsDoc.passwordHashEnc.trim(), readEnv);
    if (plainHash && plainHash.trim().length >= 20) {
      const fsPwIso =
        typeof fsDoc.passwordUpdatedAt === 'string' && fsDoc.passwordUpdatedAt.trim()
          ? fsDoc.passwordUpdatedAt.trim()
          : typeof fsDoc.updatedAt === 'string' && fsDoc.updatedAt.trim()
            ? fsDoc.updatedAt.trim()
            : nowIso;
      const fsPwMs = Date.parse(fsPwIso);
      const localPwMs = existingSec?.password_updated_at ? Date.parse(String(existingSec.password_updated_at)) : 0;

      const shouldRestorePw =
        !existingUser.password_hash ||
        (Number.isFinite(fsPwMs) &&
          fsPwMs > 0 &&
          (!Number.isFinite(localPwMs) || localPwMs <= 0 || fsPwMs > localPwMs + 500));

      if (shouldRestorePw) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(plainHash.trim(), userId);
        db.prepare(
          `INSERT INTO user_security (user_id, two_step_enabled, updated_at, password_updated_at)
           VALUES (?, 0, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             password_updated_at = excluded.password_updated_at`
        ).run(userId, nowIso, fsPwIso);
        changed = true;
      }
    }
  }

  if (typeof fsDoc.passkeysEnc === 'string' && fsDoc.passkeysEnc.trim()) {
    const plainJson = decryptCredentialsText(fsDoc.passkeysEnc.trim(), readEnv);
    if (plainJson) {
      try {
        const parsed = JSON.parse(plainJson) as { updatedAt?: string; items?: PasskeyBackupRecord[] } | PasskeyBackupRecord[];
        const envelopeUpdatedAt = Array.isArray(parsed)
          ? typeof fsDoc.updatedAt === 'string'
            ? fsDoc.updatedAt
            : nowIso
          : typeof parsed?.updatedAt === 'string' && parsed.updatedAt.trim()
            ? parsed.updatedAt.trim()
            : typeof fsDoc.updatedAt === 'string'
              ? fsDoc.updatedAt
              : nowIso;
        const rawItems = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
        const items = rawItems.filter(
          (item): item is PasskeyBackupRecord =>
            Boolean(item && typeof item.credentialId === 'string' && typeof item.publicKey === 'string' && item.credentialId && item.publicKey)
        );

        const localPkRows = db
          .prepare('SELECT id, credential_id, counter, last_used_at FROM passkeys WHERE user_id = ?')
          .all(userId) as Array<{ id: string; credential_id: string; counter: number; last_used_at?: string | null }>;

        const fsPkMs = Date.parse(envelopeUpdatedAt);
        const localPkMs = existingSec?.passkeys_updated_at ? Date.parse(String(existingSec.passkeys_updated_at)) : 0;

        let shouldApply = false;
        if (items.length > 0 && localPkRows.length === 0 && !existingSec?.passkeys_updated_at) {
          shouldApply = true;
        } else if (
          Number.isFinite(fsPkMs) &&
          fsPkMs > 0 &&
          (!Number.isFinite(localPkMs) || localPkMs <= 0 || fsPkMs > localPkMs + 1000)
        ) {
          shouldApply = items.length > 0 || fsPkMs > localPkMs + 1500;
        }

        if (shouldApply) {
          const existingByCred = new Map(localPkRows.map((r) => [r.credential_id, r]));
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId);
            const insertPk = db.prepare(
              `INSERT OR REPLACE INTO passkeys (id, user_id, credential_id, public_key, counter, transports, name, created_at, last_used_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );
            for (const pk of items.slice(0, 20)) {
              const prev = existingByCred.get(pk.credentialId);
              const counter = Math.max(Number(pk.counter || 0), Number(prev?.counter || 0));
              const lastUsedAt = pk.lastUsedAt || prev?.last_used_at || null;
              insertPk.run(
                pk.id || `pk_${generateId().replace(/-/g, '').slice(0, 20)}`,
                userId,
                pk.credentialId,
                pk.publicKey,
                counter,
                pk.transports || null,
                String(pk.name || 'Passkey').slice(0, 64),
                pk.createdAt || envelopeUpdatedAt,
                lastUsedAt
              );
            }
            db.prepare(
              `INSERT INTO user_security (user_id, two_step_enabled, updated_at, passkeys_updated_at)
               VALUES (?, 0, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 passkeys_updated_at = excluded.passkeys_updated_at`
            ).run(userId, nowIso, envelopeUpdatedAt);
            db.exec('COMMIT');
            changed = true;
          } catch {
            try {
              db.exec('ROLLBACK');
            } catch {}
          }
        }
      } catch {}
    }
  }

  credentialsRestoreCheckedAt.delete(userId);
  return changed;
}

const credentialsRestoreCheckedAt = new Map<string, number>();
const credentialsCloudVerifiedAt = new Map<string, number>();

export function hasRecentCredentialsCloudVerification(userId: string): boolean {
  const ts = credentialsCloudVerifiedAt.get(userId) || 0;
  return ts > 0 && Date.now() - ts < 30 * 60 * 1000;
}

export function markCredentialsCloudSynced(userId: string, syncedAtIso?: string): void {
  const now = Date.now();
  credentialsRestoreCheckedAt.set(userId, now);
  credentialsCloudVerifiedAt.set(userId, now);
  try {
    const row = db
      .prepare('SELECT updated_at, password_updated_at, passkeys_updated_at FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userId) as
      | { updated_at?: string | null; password_updated_at?: string | null; passkeys_updated_at?: string | null }
      | undefined;
    const effectiveSyncIso =
      syncedAtIso || row?.passkeys_updated_at || row?.password_updated_at || row?.updated_at || new Date(now).toISOString();
    db.prepare(
      `INSERT INTO user_security (user_id, two_step_enabled, updated_at, credentials_cloud_synced_at)
       VALUES (?, 0, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         credentials_cloud_synced_at = excluded.credentials_cloud_synced_at`
    ).run(userId, effectiveSyncIso, effectiveSyncIso);
  } catch {}
}

export function isCredentialsCloudSyncedForCurrentVersion(userId: string): boolean {
  if (hasRecentCredentialsCloudVerification(userId)) return true;
  try {
    const userRow = db
      .prepare('SELECT password_hash FROM users WHERE id = ? LIMIT 1')
      .get(userId) as { password_hash?: string | null } | undefined;
    const pkCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?')
      .get(userId) as { cnt?: number } | undefined;
    const hasPw = Boolean(userRow?.password_hash);
    const pkCount = Number(pkCountRow?.cnt || 0);
    if (!hasPw && pkCount === 0) return true;

    const secRow = db
      .prepare(
        'SELECT password_updated_at, passkeys_updated_at, credentials_cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1'
      )
      .get(userId) as
      | { password_updated_at?: string | null; passkeys_updated_at?: string | null; credentials_cloud_synced_at?: string | null }
      | undefined;
    if (!secRow?.credentials_cloud_synced_at) return false;

    const syncedMs = Date.parse(String(secRow.credentials_cloud_synced_at));
    if (!Number.isFinite(syncedMs) || syncedMs <= 0) return false;
    const pwMs = secRow.password_updated_at ? Date.parse(String(secRow.password_updated_at)) : 0;
    const pkMs = secRow.passkeys_updated_at ? Date.parse(String(secRow.passkeys_updated_at)) : 0;
    const latestCredMs = Math.max(
      Number.isFinite(pwMs) ? pwMs : 0,
      Number.isFinite(pkMs) ? pkMs : 0
    );
    if (latestCredMs <= 0) return true;
    return syncedMs >= latestCredMs - 2000;
  } catch {
    return false;
  }
}

export async function syncCredentialsToFirestoreIfPossible(
  req: express.Request,
  userId: string,
  fbTokenOverride?: string | null,
  fbUidOverride?: string | null,
  readEnv?: ReadEnvFn
): Promise<boolean> {
  const fbToken = fbTokenOverride || ((req as any).firebaseAuthToken as string | undefined);
  const fbUid = fbUidOverride || ((req as any).firebaseUid as string | undefined);
  if (!fbToken || !fbUid) return false;

  try {
    const docPayload = buildCredentialsFirestorePayload(userId, fbUid, readEnv);

    const attemptWrite = () =>
      Promise.race<boolean>([
        fsRestSetOrPatchDoc(
          fbToken,
          `users/${fbUid}/security/credentials`,
          docPayload,
          { serverTimestampKeys: ['updatedAt'] }
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
      ]);

    const ok = await attemptWrite();
    if (ok) {
      markCredentialsCloudSynced(userId);
      return true;
    }
    const retryOk = await attemptWrite();
    if (retryOk) {
      markCredentialsCloudSynced(userId);
      return true;
    }
    credentialsCloudVerifiedAt.delete(userId);
    return false;
  } catch {
    credentialsCloudVerifiedAt.delete(userId);
    return false;
  }
}

export async function restoreCredentialsFromFirestoreIfMissing(
  req: express.Request,
  userId: string,
  fbTokenOverride?: string | null,
  fbUidOverride?: string | null,
  readEnv?: ReadEnvFn
): Promise<boolean> {
  const fbToken = fbTokenOverride || ((req as any).firebaseAuthToken as string | undefined);
  const fbUid = fbUidOverride || ((req as any).firebaseUid as string | undefined);
  if (!fbToken || !fbUid) return false;

  const localUser = db
    .prepare('SELECT password_hash FROM users WHERE id = ? LIMIT 1')
    .get(userId) as { password_hash?: string | null } | undefined;
  const localPkCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?')
    .get(userId) as { cnt?: number } | undefined;
  const localPkCount = Number(localPkCountRow?.cnt || 0);
  const existingSec = db
    .prepare('SELECT password_updated_at, passkeys_updated_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as { password_updated_at?: string | null; passkeys_updated_at?: string | null } | undefined;

  if (!fbTokenOverride && (localUser?.password_hash || localPkCount > 0)) {
    const lastCheck = credentialsRestoreCheckedAt.get(userId) || 0;
    if (Date.now() - lastCheck < 15_000) {
      return false;
    }
  }

  try {
    const fsRes = await Promise.race<{
      ok: boolean;
      notFound: boolean;
      status: number;
      data: Record<string, any> | null;
    }>([
      fsRestGetDocWithStatus(fbToken, `users/${fbUid}/security/credentials`),
      new Promise<{ ok: false; notFound: false; status: 0; data: null }>((resolve) =>
        setTimeout(() => resolve({ ok: false, notFound: false, status: 0, data: null }), 8000)
      ),
    ]);

    if (fsRes.ok || fsRes.notFound) {
      credentialsRestoreCheckedAt.set(userId, Date.now());
    }

    if (!fsRes.ok || !fsRes.data) {
      if (fsRes.notFound && (localUser?.password_hash || localPkCount > 0)) {
        await syncCredentialsToFirestoreIfPossible(req, userId, fbToken, fbUid, readEnv);
      }
      return false;
    }

    const fsDoc = fsRes.data;
    const restored = restoreUserCredentialsFromFsRecord(userId, fsDoc, readEnv);

    // Backfill local password/passkeys to Firestore if local has newer/missing data in cloud
    const fsHasPw = Boolean(typeof fsDoc.passwordHashEnc === 'string' && fsDoc.passwordHashEnc.trim());
    const fsPkCount = Number(fsDoc.passkeysCount || 0);
    const localPwMs = existingSec?.password_updated_at ? Date.parse(String(existingSec.password_updated_at)) : 0;
    const fsPwMs = fsDoc.passwordUpdatedAt ? Date.parse(String(fsDoc.passwordUpdatedAt)) : 0;
    const localPkMs = existingSec?.passkeys_updated_at ? Date.parse(String(existingSec.passkeys_updated_at)) : 0;
    const fsDocUpdatedMs = fsDoc.updatedAt ? Date.parse(String(fsDoc.updatedAt)) : 0;

    const needsBackfill =
      (!fsHasPw && Boolean(localUser?.password_hash)) ||
      (fsPkCount === 0 && localPkCount > 0 && !fsDoc.passkeysEnc) ||
      (Boolean(localUser?.password_hash) && Number.isFinite(localPwMs) && localPwMs > (Number.isFinite(fsPwMs) ? fsPwMs : 0) + 2000) ||
      (Number.isFinite(localPkMs) && localPkMs > (Number.isFinite(fsDocUpdatedMs) ? fsDocUpdatedMs : 0) + 2000);

    if (needsBackfill) {
      await syncCredentialsToFirestoreIfPossible(req, userId, fbToken, fbUid, readEnv);
      return restored;
    }

    markCredentialsCloudSynced(userId, typeof fsDoc.updatedAt === 'string' ? fsDoc.updatedAt : undefined);
    return restored;
  } catch {
    return false;
  }
}

export interface PasskeyVaultPayload {
  v: 1;
  uid: string;
  em: string | null;
  ec: number;
  un: string | null;
  dn: string | null;
  av: string | null;
  rl: string;
  ar: string;
  iv: number;
  pk: {
    id: string;
    cid: string;
    pub: string;
    cnt: number;
    tr: string | null;
    nm: string;
    ca: string;
  };
}

export interface PasskeyVaultEntry {
  credentialId: string;
  vaultToken: string;
}

export function sealPasskeyVaultEntry(
  userId: string,
  pkRow: {
    id: string;
    credential_id: string;
    public_key: string;
    counter: number;
    transports?: string | null;
    name: string;
    created_at: string;
  },
  readEnv?: ReadEnvFn
): PasskeyVaultEntry | null {
  try {
    const userRow = db
      .prepare('SELECT id, email, email_confirmed, role, admin_role, is_verified FROM users WHERE id = ? LIMIT 1')
      .get(userId) as
      | {
          id?: string;
          email?: string | null;
          email_confirmed?: number;
          role?: string | null;
          admin_role?: string | null;
          is_verified?: number;
        }
      | undefined;
    if (!userRow?.id) return null;

    const profRow = db
      .prepare('SELECT username, display_name, avatar_url, is_verified FROM profiles WHERE id = ? LIMIT 1')
      .get(userId) as
      | { username?: string | null; display_name?: string | null; avatar_url?: string | null; is_verified?: number }
      | undefined;

    const payload: PasskeyVaultPayload = {
      v: 1,
      uid: userId,
      em: userRow.email || null,
      ec: userRow.email_confirmed ? 1 : 0,
      un: profRow?.username || null,
      dn: profRow?.display_name || profRow?.username || null,
      av: profRow?.avatar_url || null,
      rl: userRow.role || 'user',
      ar: userRow.admin_role || 'none',
      iv: userRow.is_verified || profRow?.is_verified ? 1 : 0,
      pk: {
        id: String(pkRow.id),
        cid: String(pkRow.credential_id),
        pub: String(pkRow.public_key),
        cnt: Number(pkRow.counter || 0),
        tr: pkRow.transports || null,
        nm: String(pkRow.name || 'Passkey').slice(0, 64),
        ca: String(pkRow.created_at || new Date().toISOString()),
      },
    };
    const vaultToken = encryptCredentialsText(JSON.stringify(payload), readEnv);
    return {
      credentialId: String(pkRow.credential_id),
      vaultToken,
    };
  } catch {
    return null;
  }
}

export function listPasskeyVaultEntriesForUser(userId: string, readEnv?: ReadEnvFn): PasskeyVaultEntry[] {
  const pkRows = db
    .prepare(
      'SELECT id, credential_id, public_key, counter, transports, name, created_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC LIMIT 20'
    )
    .all(userId) as Array<{
    id: string;
    credential_id: string;
    public_key: string;
    counter: number;
    transports?: string | null;
    name: string;
    created_at: string;
  }>;

  const out: PasskeyVaultEntry[] = [];
  for (const pk of pkRows) {
    const entry = sealPasskeyVaultEntry(userId, pk, readEnv);
    if (entry) out.push(entry);
  }
  return out;
}

export function unsealPasskeyVaultEntry(
  vaultToken: string | null | undefined,
  readEnv?: ReadEnvFn
): PasskeyVaultPayload | null {
  const plain = decryptCredentialsText(vaultToken, readEnv);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as PasskeyVaultPayload;
    if (
      !parsed ||
      parsed.v !== 1 ||
      !parsed.uid ||
      !parsed.pk?.cid ||
      !parsed.pk?.pub
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function hydratePasskeyVaultUserAndRow(vault: PasskeyVaultPayload): boolean {
  try {
    const nowIso = new Date().toISOString();
    let userRow = db
      .prepare('SELECT id FROM users WHERE id = ? LIMIT 1')
      .get(vault.uid) as { id?: string } | undefined;

    if (!userRow?.id) {
      const cleanEmail = (vault.em || `${vault.uid}@restored.liveconnect.local`).trim().toLowerCase();
      const isSuperAdmin = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(vault.ec);
      const assignedRole = isSuperAdmin ? 'admin' : vault.rl || 'user';
      const assignedAdminRole = isSuperAdmin ? 'super_admin' : vault.ar || 'none';
      const metaObj = {
        full_name: vault.dn || vault.un || cleanEmail.split('@')[0],
        display_name: vault.dn || vault.un || cleanEmail.split('@')[0],
        ...(vault.av ? { avatar_url: vault.av } : {}),
      };
      db.prepare(
        `INSERT OR IGNORE INTO users (
          id, email, password_hash, email_confirmed, user_metadata, role, admin_role, is_verified, last_active_at, created_at, updated_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        vault.uid,
        cleanEmail,
        vault.ec ? 1 : 0,
        JSON.stringify(metaObj),
        assignedRole,
        assignedAdminRole,
        vault.iv ? 1 : 0,
        nowIso,
        vault.pk.ca || nowIso,
        nowIso
      );
      userRow = db.prepare('SELECT id FROM users WHERE id = ? LIMIT 1').get(vault.uid) as { id?: string } | undefined;
    }

    if (userRow?.id && vault.un) {
      const existingProf = db
        .prepare('SELECT id FROM profiles WHERE id = ? LIMIT 1')
        .get(userRow.id) as { id?: string } | undefined;
      if (!existingProf) {
        let safeUsername = vault.un;
        const taken = db
          .prepare('SELECT id FROM profiles WHERE LOWER(username) = LOWER(?) LIMIT 1')
          .get(safeUsername) as { id?: string } | undefined;
        if (taken && taken.id !== userRow.id) {
          safeUsername = `${vault.un}_${userRow.id.slice(0, 4)}`.slice(0, 32);
        }
        try {
          db.prepare(
            `INSERT OR IGNORE INTO profiles (
              id, username, display_name, avatar_url, bio, email, is_verified, is_online, last_seen, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
          ).run(
            userRow.id,
            safeUsername,
            vault.dn || vault.un,
            vault.av || null,
            'Hey there! I am using LiveConnect.',
            vault.em || null,
            vault.iv ? 1 : 0,
            nowIso,
            vault.pk.ca || nowIso,
            nowIso
          );
        } catch {}
      }
    }

    const effectiveUserId = userRow?.id || vault.uid;
    db.prepare(
      `INSERT OR IGNORE INTO passkeys (id, user_id, credential_id, public_key, counter, transports, name, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      vault.pk.id || `pk_${generateId().replace(/-/g, '').slice(0, 20)}`,
      effectiveUserId,
      vault.pk.cid,
      vault.pk.pub,
      Number(vault.pk.cnt || 0),
      vault.pk.tr || null,
      String(vault.pk.nm || 'Passkey').slice(0, 64),
      vault.pk.ca || nowIso
    );
    return true;
  } catch {
    return false;
  }
}

// ---------- Shared Email Verification Link Helpers (Step-Up & Login 2-Step) ----------

export function maskEmailAddress(email: string | null | undefined): string | null {
  const clean = String(email || '').trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean || null;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx);
  if (local.length <= 2) return `${local[0] || '*'}*${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, local.length - 2))}${domain}`;
}

function escapeHtmlText(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hashStepUpLinkSecret(challengeId: string, linkSecret: string, readEnv: ReadEnvFn): string {
  return crypto
    .createHmac('sha256', getSecurityHmacSecret(readEnv))
    .update(`stepup_link:${challengeId}:${linkSecret}`)
    .digest('hex');
}

export function getCandidatePublicOrigins(req: express.Request, readEnv: ReadEnvFn): string[] {
  const candidates: string[] = [];
  const addOrigin = (rawOrigin: string) => {
    try {
      const parsed = new URL(rawOrigin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        if (!candidates.includes(parsed.origin)) {
          candidates.push(parsed.origin);
        }
      }
    } catch {}
  };

  const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();

  if (forwardedHost) {
    const cleanHostOnly = forwardedHost.split(':')[0].toLowerCase();
    const isLoopback = cleanHostOnly === 'localhost' || cleanHostOnly === '127.0.0.1';
    if (!isLoopback) {
      addOrigin(`${forwardedProto === 'http' ? 'http' : 'https'}://${forwardedHost}`);
    }
  }

  const appUrlRaw = readEnv('APP_URL').trim();
  if (appUrlRaw) {
    addOrigin(appUrlRaw);
  }

  if (forwardedHost) {
    addOrigin(`${forwardedProto === 'http' ? 'http' : 'https'}://${forwardedHost}`);
  }

  return candidates;
}

export function renderEmailLinkLandingHtml(params: {
  ok: boolean;
  title: string;
  message: string;
  detail?: string;
}): string {
  const safeTitle = escapeHtmlText(params.title);
  const safeMessage = escapeHtmlText(params.message);
  const safeDetail = params.detail ? escapeHtmlText(params.detail) : '';
  const iconBg = params.ok ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.16)';
  const iconColor = params.ok ? '#34d399' : '#f87171';
  const iconSymbol = params.ok ? '&#10003;' : '!';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} - LiveConnect</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #09090b; color: #f4f4f5; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; }
    .card { width: 100%; max-width: 420px; background: #18181b; border: 1px solid #27272a; border-radius: 24px; padding: 28px 24px; text-align: center; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
    .badge { width: 64px; height: 64px; border-radius: 20px; margin: 0 auto 16px; display: flex; align-items: center; justify-content: center; font-size: 30px; font-weight: 800; background: ${iconBg}; color: ${iconColor}; }
    h1 { margin: 0 0 10px; font-size: 20px; font-weight: 800; }
    p { margin: 0 0 14px; font-size: 14px; line-height: 1.55; color: #a1a1aa; }
    .sub { font-size: 12px; color: #71717a; margin-bottom: 20px; }
    .btn { display: inline-block; width: 100%; box-sizing: border-box; padding: 12px 18px; border-radius: 14px; border: 0; background: #2563eb; color: #ffffff; font-size: 14px; font-weight: 700; text-decoration: none; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${iconSymbol}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    ${safeDetail ? `<p class="sub">${safeDetail}</p>` : ''}
    <button class="btn" onclick="try{window.close();}catch(e){}">Return to LiveConnect</button>
  </div>
</body>
</html>`;
}

export async function dispatchEmailLinkChallenge(params: {
  req: express.Request;
  userId: string;
  email: string;
  purpose: string;
  landingPath: '/api/auth/step-up/link-landing' | '/api/auth/two-step/link-landing';
  readEnv: ReadEnvFn;
  firebaseWebApiKey: string;
  forceNew?: boolean;
}): Promise<{
  ok: boolean;
  status?: number;
  alreadyActive?: boolean;
  challengeId?: string;
  expiresInSeconds?: number;
  retryAfterSeconds?: number;
  cooldownSeconds?: number;
  emailHint?: string | null;
  reason?: string;
  message?: string;
}> {
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  const cleanPurpose = String(params.purpose || '*').trim() || '*';
  const emailHint = maskEmailAddress(cleanEmail);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  db.prepare('DELETE FROM step_up_link_challenges WHERE expires_at < ?').run(nowIso);

  const activeRow = db
    .prepare(
      `SELECT id, expires_at, created_at
       FROM step_up_link_challenges
       WHERE user_id = ? AND purpose = ? AND verified = 0 AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(params.userId, cleanPurpose, nowIso) as
    | { id: string; expires_at: string; created_at: string }
    | undefined;

  if (activeRow) {
    const createdMs = Date.parse(activeRow.created_at);
    const expiresMs = Date.parse(activeRow.expires_at);
    const elapsedSec = Number.isFinite(createdMs) ? Math.floor((now - createdMs) / 1000) : 999;
    if (elapsedSec < 60) {
      const waitSec = Math.max(1, 60 - elapsedSec);
      if (params.forceNew) {
        return {
          ok: false,
          status: 429,
          retryAfterSeconds: waitSec,
          reason: 'cooldown',
          message: `Please wait ${waitSec}s before requesting another verification link.`,
        };
      }
      return {
        ok: true,
        alreadyActive: true,
        challengeId: activeRow.id,
        expiresInSeconds: Number.isFinite(expiresMs)
          ? Math.max(1, Math.ceil((expiresMs - now) / 1000))
          : 600,
        cooldownSeconds: waitSec,
        emailHint,
      };
    }
  }

  const fbApiKey = String(params.firebaseWebApiKey || '').trim();
  if (!fbApiKey) {
    return {
      ok: false,
      reason: 'firebase_key_missing',
      message: 'Email verification link is unavailable right now. Please use Google or a backup code.',
    };
  }

  const originCandidates = getCandidatePublicOrigins(params.req, params.readEnv);
  if (originCandidates.length === 0) {
    return {
      ok: false,
      reason: 'no_public_origin',
      message: 'Server URL is unavailable for email link verification.',
    };
  }

  const challengeId = generateId();
  const linkSecret = crypto.randomBytes(24).toString('base64url');
  const secretHash = hashStepUpLinkSecret(challengeId, linkSecret, params.readEnv);
  const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();

  let sentOk = false;
  let lastFbErr = '';
  for (const origin of originCandidates) {
    const continueUrl = `${origin}${params.landingPath}?c=${encodeURIComponent(
      challengeId
    )}&s=${encodeURIComponent(linkSecret)}`;
    try {
      const fbRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(fbApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestType: 'EMAIL_SIGNIN',
            email: cleanEmail,
            continueUrl,
            canHandleCodeInApp: true,
          }),
        }
      );
      if (fbRes.ok) {
        sentOk = true;
        break;
      }
      const errBody = (await fbRes.json().catch(() => ({}))) as any;
      lastFbErr = String(errBody?.error?.message || '');
      if (/UNAUTHORIZED_DOMAIN|INVALID_CONTINUE_URI/i.test(lastFbErr)) {
        continue;
      }
      break;
    } catch (err: any) {
      lastFbErr = String(err?.message || 'network_error');
    }
  }

  if (!sentOk) {
    if (/OPERATION_NOT_ALLOWED/i.test(lastFbErr)) {
      return {
        ok: false,
        reason: 'email_link_disabled',
        message:
          'Daily OTP limit reached. Enable Email link (passwordless sign-in) in Firebase Authentication, or use a backup code.',
      };
    }
    if (/UNAUTHORIZED_DOMAIN|INVALID_CONTINUE_URI/i.test(lastFbErr)) {
      return {
        ok: false,
        reason: 'unauthorized_domain',
        message:
          'Daily OTP limit reached. Add your app domain to Firebase Authorized Domains for email links, or use a backup code.',
      };
    }
    if (/TOO_MANY_ATTEMPTS/i.test(lastFbErr)) {
      return {
        ok: false,
        status: 429,
        reason: 'rate_limited',
        message: 'Too many link requests right now. Please wait a minute.',
      };
    }
    return {
      ok: false,
      reason: 'send_failed',
      message: 'Could not send verification link right now. Please try again or use a backup code.',
    };
  }

  db.prepare('DELETE FROM step_up_link_challenges WHERE user_id = ? AND purpose = ?').run(
    params.userId,
    cleanPurpose
  );
  db.prepare(
    `INSERT INTO step_up_link_challenges
     (id, user_id, purpose, email, secret_hash, verified, verified_at, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`
  ).run(challengeId, params.userId, cleanPurpose, cleanEmail, secretHash, expiresAt, nowIso);

  return {
    ok: true,
    alreadyActive: false,
    challengeId,
    expiresInSeconds: 600,
    cooldownSeconds: 60,
    emailHint,
  };
}
