import express from 'express';
import crypto from 'crypto';
import {
  db,
  generateId,
  hashPassword,
  verifyPassword,
  findUserById,
  findOtherUserByPhone,
  findPermanentBanByIdentifier,
  getProfileById,
  getProfileByUsername,
  upsertProfile,
  revokeOtherSessionsForUser,
  revokeAllSessionsForUser,
  createSessionForUser,
  formatAuthUser,
  resolveEffectiveAdminRole,
  DbUserRow,
  DbProfileRow,
  SUPER_ADMIN_EMAIL,
} from './db';
import {
  normalizePhoneToE164,
  computePhoneHash,
  computePhoneClaimKey,
  maskPhoneNumber,
} from './friendsHelpers';
import {
  ReadEnvFn,
  TwoStepMethod,
  parseDeviceInfoFromRequest,
  signStepUpToken,
  verifyStepUpToken,
  signTwoStepChallengeToken,
  verifyTwoStepChallengeToken,
  isTotpKeyConfigured,
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecretBase32,
  buildOtpAuthUri,
  verifyTotpCode,
  generateBackupCodesForUser,
  getUnusedBackupCodesCount,
  verifyAndConsumeBackupCode,
  getSimpleWebAuthn,
  getWebAuthnRpInfo,
  recordSecurityAlert,
  getUnreadSecurityAlertsCount,
  timingSafeEqualStr,
} from './securityService';

export interface SecurityRouterDeps {
  requireAuth: express.RequestHandler;
  verifyFirebaseClaims: (token: string) => Promise<{
    uid: string;
    email?: string;
    emailVerified?: boolean;
    authTime?: number;
    iat?: number;
    name?: string;
    picture?: string;
  } | null>;
  getFirebaseWebApiKey: () => string;
  isSmtpConfigured: () => boolean;
  isDailySmtpOtpExhausted: () => boolean;
  sendOtpCodeForPurpose: (
    email: string,
    purpose: string,
    title: string,
    subtitle: string
  ) => Promise<{
    ok: boolean;
    unavailableReason?: 'smtp_unconfigured' | 'quota_exceeded' | 'cooldown' | 'send_failed';
    retryAfterSeconds?: number;
    alreadyActive?: boolean;
    remainingSeconds?: number;
  }>;
  verifyOtpCodeForPurpose: (
    email: string,
    purpose: string,
    code: string
  ) => { ok: boolean; error?: string; status?: number };
  issueLoginSessionPayload: (
    req: express.Request,
    userRow: DbUserRow,
    options?: { skipTwoStep?: boolean; isNewSignup?: boolean }
  ) => Promise<{ status: number; body: any }>;
  checkSlidingRateLimit: (
    bucketMap: Map<string, number[]>,
    key: string,
    limit: number,
    windowMs: number
  ) => boolean;
  authRateMap: Map<string, number[]>;
  getClientIp: (req: express.Request) => string;
  getRequestDeviceId: (req: express.Request) => string | null;
  readEnvSetting: ReadEnvFn;
  serverProfilesStore: Map<string, any>;
  resolveLiveUserRow: (userId: string, syncCb?: any) => Promise<DbUserRow | undefined>;
  syncProfileCacheAfterModeration: (userId: string, status: any) => void;
  formatRuleLabel: (rule?: string | null) => string;
  ensureFirebaseUserRowSynced: (claims: any) => DbUserRow | undefined;
}

function hashSessionTokenForUi(token: string): string {
  return crypto.createHash('sha256').update(`sess_ui:${token}`).digest('hex').slice(0, 24);
}

function maskEmailAddress(email: string | null | undefined): string | null {
  const clean = String(email || '').trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean || null;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx);
  if (local.length <= 2) return `${local[0] || '*'}*${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, local.length - 2))}${domain}`;
}

export function createSecurityRouter(deps: SecurityRouterDeps): express.Router {
  const router = express.Router();

  // ====================================================================
  // PART A3: STEP-UP CONFIRMATION (GOOGLE OR EMAIL OTP)
  // ====================================================================
  router.post('/auth/step-up/google', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { idToken, purpose } = req.body || {};
      if (!idToken || typeof idToken !== 'string') {
        return res.status(400).json({ error: 'Fresh Google sign-in token is required.' });
      }

      const claims = await deps.verifyFirebaseClaims(idToken);
      if (!claims || !claims.email) {
        return res.status(401).json({ error: 'Could not verify your Google confirmation. Please try again.' });
      }

      if (claims.email.toLowerCase() !== String(userRow.email || '').trim().toLowerCase()) {
        return res.status(403).json({
          error: 'Please confirm using the same Google email registered to this LiveConnect account.',
        });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const authTimeSec = claims.authTime || claims.iat || 0;
      if (!authTimeSec || nowSec - authTimeSec > 300) {
        return res.status(401).json({
          error: 'Your Google sign-in confirmation is older than 5 minutes. Please tap Continue with Google again.',
        });
      }

      const stepUpToken = signStepUpToken(
        userId,
        String(purpose || '*'),
        5 * 60 * 1000,
        deps.readEnvSetting
      );
      return res.json({ success: true, stepUpToken });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Google step-up verification failed.' });
    }
  });

  router.post('/auth/step-up/send-otp', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow || !userRow.email) {
        return res.status(400).json({
          available: false,
          message: 'Email codes are unavailable right now, use Google',
        });
      }

      if (!deps.isSmtpConfigured() || deps.isDailySmtpOtpExhausted()) {
        return res.json({
          success: false,
          available: false,
          reason: 'daily_limit_or_smtp',
          message: 'Email codes are unavailable right now, use Google',
        });
      }

      const sendRes = await deps.sendOtpCodeForPurpose(
        userRow.email,
        'step_up',
        'Confirm your identity',
        'Enter this 6-digit security code in LiveConnect to confirm your identity. Never share this code with anyone.'
      );

      if (!sendRes.ok) {
        if (sendRes.unavailableReason === 'cooldown') {
          return res.status(429).json({
            available: true,
            retryAfterSeconds: sendRes.retryAfterSeconds,
            error: `Please wait ${sendRes.retryAfterSeconds || 60}s before requesting another code.`,
          });
        }
        return res.json({
          success: false,
          available: false,
          reason: sendRes.unavailableReason || 'send_failed',
          message: 'Email codes are unavailable right now, use Google',
        });
      }

      return res.json({
        success: true,
        available: true,
        alreadyActive: Boolean(sendRes.alreadyActive),
        remainingSeconds: sendRes.remainingSeconds || 600,
        emailHint: maskEmailAddress(userRow.email),
      });
    } catch {
      return res.json({
        success: false,
        available: false,
        message: 'Email codes are unavailable right now, use Google',
      });
    }
  });

  router.post('/auth/step-up/verify-otp', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow?.email) return res.status(400).json({ error: 'Account email not found.' });

      const { code, purpose } = req.body || {};
      const verifyRes = deps.verifyOtpCodeForPurpose(userRow.email, 'step_up', String(code || ''));
      if (!verifyRes.ok) {
        return res.status(verifyRes.status || 400).json({ error: verifyRes.error || 'Invalid verification code.' });
      }

      const stepUpToken = signStepUpToken(
        userId,
        String(purpose || '*'),
        5 * 60 * 1000,
        deps.readEnvSetting
      );
      return res.json({ success: true, stepUpToken });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to verify email code.' });
    }
  });

  // ====================================================================
  // PART A1 & A2: ACCOUNT INFORMATION & PASSWORD
  // ====================================================================
  router.get('/account/security-state', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const prof = db
        .prepare('SELECT phone_number FROM profiles WHERE id = ? LIMIT 1')
        .get(userId) as { phone_number?: string | null } | undefined;

      const secRow = db
        .prepare('SELECT two_step_enabled, two_step_method FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userId) as { two_step_enabled?: number; two_step_method?: string | null } | undefined;

      const passkeyAvailability = getSimpleWebAuthn();
      const adminRole = resolveEffectiveAdminRole(userRow);

      return res.json({
        email: userRow.email || '',
        maskedPhone: prof?.phone_number ? maskPhoneNumber(prof.phone_number) : null,
        hasPhoneNumber: Boolean(prof?.phone_number),
        hasPassword: Boolean(userRow.password_hash),
        twoStepEnabled: Boolean(secRow?.two_step_enabled),
        twoStepMethod: secRow?.two_step_enabled ? ((secRow.two_step_method || 'email') as TwoStepMethod) : null,
        totpAvailable: isTotpKeyConfigured(deps.readEnvSetting),
        passkeysAvailable: passkeyAvailability.ok,
        unreadAlertsCount: getUnreadSecurityAlertsCount(userId),
        unusedBackupCodesCount: getUnusedBackupCodesCount(userId),
        smtpAvailable: deps.isSmtpConfigured() && !deps.isDailySmtpOtpExhausted(),
        isSuperAdmin:
          adminRole === 'super_admin' ||
          String(userRow.email || '').trim().toLowerCase() === SUPER_ADMIN_EMAIL,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load account security state.' });
    }
  });

  router.put('/account/phone', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { phoneNumber, countryDialCode } = req.body || {};
      const e164Phone = normalizePhoneToE164(phoneNumber, countryDialCode || '+91');
      if (!e164Phone) {
        return res.status(400).json({ error: 'Please enter a valid phone number with country code.' });
      }

      const permanentBan = findPermanentBanByIdentifier({ phone: e164Phone });
      if (permanentBan && permanentBan.user_id !== userId) {
        return res.status(403).json({
          error: 'This phone number is associated with a permanently disabled account.',
          code: 'PERMANENT_BAN_BLOCK',
        });
      }

      const phoneHash = computePhoneHash(e164Phone);
      const phoneClaimKey = computePhoneClaimKey(e164Phone);
      const existingOwner = findOtherUserByPhone(phoneHash, e164Phone, userId);
      if (existingOwner) {
        return res.status(409).json({
          error: 'This phone number is already registered with another LiveConnect account.',
          code: 'PHONE_ALREADY_IN_USE',
        });
      }

      const existingProfile = db
        .prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1')
        .get(userId) as unknown as DbProfileRow | undefined;
      const previousPhoneHash = existingProfile?.phone_number
        ? computePhoneClaimKey(existingProfile.phone_number)
        : null;

      const fallbackBase =
        existingProfile?.username ||
        (String(userRow.email?.split('@')[0] || `user_${userId.slice(0, 8)}`)
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, '') || `user_${userId.slice(0, 6)}`);
      let safeUsername = fallbackBase;
      if (!existingProfile) {
        let suffix = 1;
        while (getProfileByUsername(safeUsername)) {
          safeUsername = `${fallbackBase}_${suffix++}`;
        }
      }

      let updated;
      try {
        updated = upsertProfile({
          id: userId,
          username: safeUsername,
          display_name: existingProfile?.display_name || safeUsername,
          email: existingProfile?.email ?? userRow.email ?? null,
          phone_number: e164Phone,
          phone_hash: phoneHash,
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

      deps.serverProfilesStore.set(userId, updated);

      return res.json({
        success: true,
        maskedPhone: maskPhoneNumber(e164Phone),
        phoneHash: phoneClaimKey,
        previousPhoneHash,
        e164PhoneForSync: e164Phone,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update phone number.' });
    }
  });

  router.post('/account/password/change', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      if (!userRow.password_hash) {
        return res.status(400).json({
          error: 'Your account currently signs in with Google. Use Set password instead.',
        });
      }

      const nowMs = Date.now();
      if (userRow.password_locked_until) {
        const lockMs = Date.parse(userRow.password_locked_until);
        if (Number.isFinite(lockMs) && lockMs > nowMs) {
          const mins = Math.max(1, Math.ceil((lockMs - nowMs) / 60000));
          return res.status(429).json({
            error: `Too many wrong password attempts. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
          });
        }
      }

      const { currentPassword, newPassword } = req.body || {};
      const curr = String(currentPassword || '');
      const next = String(newPassword || '');
      if (!curr || !next) {
        return res.status(400).json({ error: 'Current password and new password are required.' });
      }
      if (next.length < 8) {
        return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      }
      if (curr === next) {
        return res.status(400).json({ error: 'New password must be different from your current password.' });
      }

      let currentValid = verifyPassword(curr, userRow.password_hash);
      if (!currentValid) {
        // Fallback: check Firebase Auth REST in case user reset password via Firebase Reset link recently
        const fbKey = deps.getFirebaseWebApiKey();
        if (fbKey && userRow.email) {
          try {
            const fbRes = await fetch(
              `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(fbKey)}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: userRow.email, password: curr, returnSecureToken: false }),
              }
            );
            if (fbRes.ok) {
              currentValid = true;
            }
          } catch {}
        }
      }

      if (!currentValid) {
        const failed = Number(userRow.password_failed_attempts || 0) + 1;
        if (failed >= 5) {
          const lockUntil = new Date(nowMs + 15 * 60 * 1000).toISOString();
          db.prepare('UPDATE users SET password_failed_attempts = 0, password_locked_until = ? WHERE id = ?').run(
            lockUntil,
            userId
          );
          return res.status(429).json({
            error: 'Too many wrong password attempts. Password changes are locked for 15 minutes.',
          });
        }
        db.prepare('UPDATE users SET password_failed_attempts = ? WHERE id = ?').run(failed, userId);
        const remaining = 5 - failed;
        return res.status(401).json({
          error: `Current password is incorrect. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        });
      }

      const newHash = hashPassword(next);
      const nowIso = new Date(nowMs).toISOString();
      db.prepare(
        'UPDATE users SET password_hash = ?, password_failed_attempts = 0, password_locked_until = NULL, updated_at = ? WHERE id = ?'
      ).run(newHash, nowIso, userId);

      const currentSessionToken = (req as any).currentSessionToken as string | null | undefined;
      revokeOtherSessionsForUser(userId, currentSessionToken);

      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'password_changed',
        title: 'Password changed',
        detail: 'Your account password was changed and other devices were logged out.',
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({
        success: true,
        message: 'Password changed. Other devices were logged out.',
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to change password.' });
    }
  });

  router.post('/account/password/set', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      if (userRow.password_hash) {
        return res.status(400).json({
          error: 'A password is already set on this account. Use Change password instead.',
        });
      }

      const { stepUpToken, newPassword } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'set_password', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required before setting a password.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const next = String(newPassword || '');
      if (next.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      }

      const newHash = hashPassword(next);
      const nowIso = new Date().toISOString();
      db.prepare(
        'UPDATE users SET password_hash = ?, password_failed_attempts = 0, password_locked_until = NULL, updated_at = ? WHERE id = ?'
      ).run(newHash, nowIso, userId);

      const currentSessionToken = (req as any).currentSessionToken as string | null | undefined;
      revokeOtherSessionsForUser(userId, currentSessionToken);

      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'password_set',
        title: 'Password set',
        detail: 'A password was added to your account and other devices were logged out.',
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({
        success: true,
        message: 'Password set. Other devices were logged out.',
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to set password.' });
    }
  });

  // ====================================================================
  // PART B: PASSKEYS (WEBAUTHN - WEB & ANDROID CAPACITOR)
  // ====================================================================
  router.get('/passkeys', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const rows = db
        .prepare('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC')
        .all(userId) as Array<{
        id: string;
        name: string;
        created_at: string;
        last_used_at: string | null;
      }>;
      const sw = getSimpleWebAuthn();
      return res.json({
        available: sw.ok,
        passkeys: rows.map((r) => ({
          id: r.id,
          name: r.name,
          createdAt: r.created_at,
          lastUsedAt: r.last_used_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load passkeys.' });
    }
  });

  router.post('/passkeys/register/options', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'passkey_add', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to create a passkey.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const sw = getSimpleWebAuthn();
      if (!sw.ok || !sw.mod?.generateRegistrationOptions) {
        return res.status(501).json({ error: 'Passkeys are not supported on this server right now.' });
      }

      const { rpName, rpID } = getWebAuthnRpInfo(req, deps.readEnvSetting);
      const prof = getProfileById(userId);
      const existingRows = db
        .prepare('SELECT credential_id, transports FROM passkeys WHERE user_id = ?')
        .all(userId) as Array<{ credential_id: string; transports?: string | null }>;

      const excludeCredentials = existingRows.map((r) => {
        let transports: string[] | undefined;
        try {
          if (r.transports) transports = JSON.parse(r.transports);
        } catch {}
        return {
          id: r.credential_id,
          transports,
        };
      });

      const options = await sw.mod.generateRegistrationOptions({
        rpName,
        rpID,
        userID: Buffer.from(userId, 'utf8'),
        userName: userRow.email || prof?.username || userId,
        userDisplayName: prof?.display_name || prof?.username || userRow.email || 'LiveConnect User',
        attestationType: 'none',
        excludeCredentials,
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'preferred',
        },
        timeout: 120000,
      });

      const challengeId = `wac_${generateId().replace(/-/g, '')}`;
      const nowIso = new Date().toISOString();
      const expiresIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').run(nowIso);
      db.prepare(
        'INSERT INTO webauthn_challenges (id, user_id, challenge, type, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(challengeId, userId, options.challenge, 'registration', expiresIso, nowIso);

      return res.json({ challengeId, options });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Could not start passkey setup.' });
    }
  });

  router.post('/passkeys/register/verify', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken, challengeId, response, name } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'passkey_add', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation expired. Please confirm your identity again.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      if (!challengeId || !response) {
        return res.status(400).json({ error: 'Challenge id and passkey response are required.' });
      }

      const sw = getSimpleWebAuthn();
      if (!sw.ok || !sw.mod?.verifyRegistrationResponse) {
        return res.status(501).json({ error: 'Passkeys are not supported on this server right now.' });
      }

      const chRow = db
        .prepare("SELECT * FROM webauthn_challenges WHERE id = ? AND user_id = ? AND type = 'registration' LIMIT 1")
        .get(String(challengeId), userId) as
        | { id: string; challenge: string; expires_at: string }
        | undefined;

      if (!chRow) {
        return res.status(400).json({ error: 'Passkey challenge not found or already used.' });
      }
      // Single-use challenge: consume immediately
      db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(chRow.id);

      if (Date.parse(chRow.expires_at) < Date.now()) {
        return res.status(400).json({ error: 'Passkey setup timed out. Please try again.' });
      }

      const { rpID, expectedOrigins } = getWebAuthnRpInfo(req, deps.readEnvSetting);
      const verification = await sw.mod.verifyRegistrationResponse({
        response,
        expectedChallenge: chRow.challenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
        requireUserVerification: false,
      });

      if (!verification?.verified || !verification.registrationInfo?.credential) {
        return res.status(400).json({ error: 'Could not verify the passkey.' });
      }

      const cred = verification.registrationInfo.credential;
      const credentialId = String(cred.id);
      const publicKeyB64 = Buffer.from(cred.publicKey).toString('base64url');
      const counter = Number(cred.counter || 0);
      const transportsJson = cred.transports ? JSON.stringify(cred.transports) : null;

      const deviceInfo = parseDeviceInfoFromRequest(req);
      const cleanName = String(name || `${deviceInfo.deviceName} Passkey`).trim().slice(0, 64) || 'Passkey';
      const passkeyId = `pk_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO passkeys (id, user_id, credential_id, public_key, counter, transports, name, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      ).run(passkeyId, userId, credentialId, publicKeyB64, counter, transportsJson, cleanName, nowIso);

      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'passkey_added',
        title: 'Passkey added',
        detail: `A new passkey ("${cleanName}") was added to your account.`,
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({
        success: true,
        passkey: {
          id: passkeyId,
          name: cleanName,
          createdAt: nowIso,
          lastUsedAt: null,
        },
      });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to register passkey.' });
    }
  });

  router.delete('/passkeys/:id', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      const passkeyId = String(req.params.id || '').trim();
      const stepUpToken = String(
        req.body?.stepUpToken || req.headers['x-step-up-token'] || ''
      ).trim();

      if (!verifyStepUpToken(stepUpToken, userId, 'passkey_remove', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to delete a passkey.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const existing = db
        .prepare('SELECT id, name FROM passkeys WHERE id = ? AND user_id = ? LIMIT 1')
        .get(passkeyId, userId) as { id: string; name: string } | undefined;

      if (!existing) {
        return res.status(404).json({ error: 'Passkey not found.' });
      }

      db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(passkeyId, userId);

      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow?.email,
        type: 'passkey_removed',
        title: 'Passkey removed',
        detail: `Passkey "${existing.name}" was removed from your account.`,
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete passkey.' });
    }
  });

  router.post('/passkeys/login/options', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `passkey-opt:${clientIp}`, 30, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many attempts. Please wait a moment and try again.' });
      }

      const sw = getSimpleWebAuthn();
      if (!sw.ok || !sw.mod?.generateAuthenticationOptions) {
        return res.status(501).json({ error: 'Passkeys are not supported on this device or server.' });
      }

      const { rpID } = getWebAuthnRpInfo(req, deps.readEnvSetting);
      const options = await sw.mod.generateAuthenticationOptions({
        rpID,
        userVerification: 'preferred',
        timeout: 120000,
      });

      const challengeId = `wal_${generateId().replace(/-/g, '')}`;
      const nowIso = new Date().toISOString();
      const expiresIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').run(nowIso);
      db.prepare(
        'INSERT INTO webauthn_challenges (id, user_id, challenge, type, expires_at, created_at) VALUES (?, NULL, ?, ?, ?, ?)'
      ).run(challengeId, options.challenge, 'authentication', expiresIso, nowIso);

      return res.json({ challengeId, options });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Could not start passkey sign-in.' });
    }
  });

  router.post('/passkeys/login/verify', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `passkey-ver:${clientIp}`, 30, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many sign-in attempts. Please try again later.' });
      }

      const { challengeId, response } = req.body || {};
      if (!challengeId || !response?.id) {
        return res.status(400).json({ error: 'Challenge id and passkey response are required.' });
      }

      const sw = getSimpleWebAuthn();
      if (!sw.ok || !sw.mod?.verifyAuthenticationResponse) {
        return res.status(501).json({ error: 'Passkeys are not supported on this server.' });
      }

      const chRow = db
        .prepare("SELECT * FROM webauthn_challenges WHERE id = ? AND type = 'authentication' LIMIT 1")
        .get(String(challengeId)) as { id: string; challenge: string; expires_at: string } | undefined;

      if (!chRow) {
        return res.status(400).json({ error: 'Passkey sign-in challenge expired or already used.' });
      }
      db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(chRow.id);

      if (Date.parse(chRow.expires_at) < Date.now()) {
        return res.status(400).json({ error: 'Passkey sign-in timed out. Please try again.' });
      }

      const pkRow = db
        .prepare('SELECT * FROM passkeys WHERE credential_id = ? LIMIT 1')
        .get(String(response.id)) as
        | {
            id: string;
            user_id: string;
            credential_id: string;
            public_key: string;
            counter: number;
            transports?: string | null;
          }
        | undefined;

      if (!pkRow) {
        return res.status(401).json({ error: 'This passkey is not linked to any active LiveConnect account.' });
      }

      let transports: string[] | undefined;
      try {
        if (pkRow.transports) transports = JSON.parse(pkRow.transports);
      } catch {}

      const { rpID, expectedOrigins } = getWebAuthnRpInfo(req, deps.readEnvSetting);
      const verification = await sw.mod.verifyAuthenticationResponse({
        response,
        expectedChallenge: chRow.challenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
        credential: {
          id: pkRow.credential_id,
          publicKey: new Uint8Array(Buffer.from(pkRow.public_key, 'base64url')),
          counter: Number(pkRow.counter || 0),
          transports,
        },
        requireUserVerification: false,
      });

      if (!verification?.verified) {
        return res.status(401).json({ error: 'Passkey verification failed.' });
      }

      const newCounter = Number(verification.authenticationInfo?.newCounter ?? pkRow.counter);
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(
        newCounter,
        nowIso,
        pkRow.id
      );

      let userRow = await deps.resolveLiveUserRow(pkRow.user_id, deps.syncProfileCacheAfterModeration);
      userRow = userRow || findUserById(pkRow.user_id);
      if (!userRow) {
        return res.status(401).json({ error: 'Account no longer exists.' });
      }

      if (userRow.status === 'suspended' || userRow.status === 'disabled') {
        revokeAllSessionsForUser(userRow.id);
        const appealSession = createSessionForUser(userRow.id, 7, 'appeal_only', deps.getRequestDeviceId(req));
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
          ruleLabel: deps.formatRuleLabel(userRow.rule_broken || latestBan?.rule_broken),
          banUntil: userRow.ban_until || userRow.banned_until || null,
          bannedUntil: userRow.ban_until || userRow.banned_until || null,
          scheduledDeletionAt: userRow.scheduled_deletion_at || null,
          strikeCount: Number(userRow.strike_count || 0),
          appealSession,
          user: formatAuthUser(userRow),
        });
      }

      // Passkey sign-in is cryptographic user-verified auth, so PART B specifies it skips 2-step verification
      const issued = await deps.issueLoginSessionPayload(req, userRow, { skipTwoStep: true });
      return res.status(issued.status).json(issued.body);
    } catch (err: any) {
      return res.status(401).json({ error: err?.message || 'Passkey sign-in failed.' });
    }
  });

  // ====================================================================
  // PART C: SECURITY ALERTS & YOUR DEVICES
  // ====================================================================
  router.get('/security/alerts', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const rows = db
        .prepare(
          'SELECT id, type, title, detail, device_label, city, created_at, read_at FROM security_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
        )
        .all(userId) as Array<{
        id: string;
        type: string;
        title: string;
        detail: string | null;
        device_label: string | null;
        city: string | null;
        created_at: string;
        read_at: string | null;
      }>;
      return res.json({
        unreadCount: getUnreadSecurityAlertsCount(userId),
        alerts: rows.map((r) => ({
          id: r.id,
          type: r.type,
          title: r.title,
          detail: r.detail,
          deviceLabel: r.device_label,
          city: r.city,
          createdAt: r.created_at,
          readAt: r.read_at,
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load security alerts.' });
    }
  });

  router.post('/security/alerts/read', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ error: 'Alert id is required.' });
      db.prepare('UPDATE security_alerts SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').run(
        new Date().toISOString(),
        String(id),
        userId
      );
      return res.json({ success: true, unreadCount: getUnreadSecurityAlertsCount(userId) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to mark alert as read.' });
    }
  });

  router.post('/security/alerts/read-all', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      db.prepare('UPDATE security_alerts SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(
        new Date().toISOString(),
        userId
      );
      return res.json({ success: true, unreadCount: 0 });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to mark all alerts as read.' });
    }
  });

  router.get('/security/devices', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const currentSessionToken = (req as any).currentSessionToken as string | null | undefined;
      const nowIso = new Date().toISOString();
      const rows = db
        .prepare(
          `SELECT token, device_id, device_name, platform, city, created_at, last_active_at
           FROM sessions
           WHERE user_id = ? AND expires_at > ? AND COALESCE(token_scope, 'full') = 'full'
           ORDER BY COALESCE(last_active_at, created_at) DESC`
        )
        .all(userId, nowIso) as Array<{
        token: string;
        device_id: string | null;
        device_name: string | null;
        platform: string | null;
        city: string | null;
        created_at: string;
        last_active_at: string | null;
      }>;

      return res.json({
        devices: rows.map((r) => ({
          tokenId: hashSessionTokenForUi(r.token),
          deviceId: r.device_id || null,
          deviceName: r.device_name || (r.platform === 'android' ? 'Android Device' : 'Web Browser'),
          platform: r.platform || 'web',
          city: r.city || null,
          createdAt: r.created_at,
          lastActiveAt: r.last_active_at || r.created_at,
          isCurrent: Boolean(currentSessionToken && r.token === currentSessionToken),
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load signed-in devices.' });
    }
  });

  router.post('/security/devices/revoke', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      const currentSessionToken = (req as any).currentSessionToken as string | null | undefined;
      const { tokenId } = req.body || {};
      if (!tokenId || typeof tokenId !== 'string') {
        return res.status(400).json({ error: 'Device session id is required.' });
      }

      const rows = db
        .prepare('SELECT token, device_name, city FROM sessions WHERE user_id = ?')
        .all(userId) as Array<{ token: string; device_name?: string | null; city?: string | null }>;

      const target = rows.find((r) => timingSafeEqualStr(hashSessionTokenForUi(r.token), tokenId));
      if (!target) {
        return res.status(404).json({ error: 'Device session not found.' });
      }

      db.prepare('DELETE FROM sessions WHERE token = ? AND user_id = ?').run(target.token, userId);

      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow?.email,
        type: 'device_removed',
        title: 'Device logged out',
        detail: `Session on ${target.device_name || 'device'} was signed out.`,
        deviceLabel: target.device_name || deviceInfo.deviceName,
        city: target.city || deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({
        success: true,
        revokedCurrent: Boolean(currentSessionToken && target.token === currentSessionToken),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to log out device.' });
    }
  });

  router.post('/security/devices/revoke-others', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      const currentSessionToken = (req as any).currentSessionToken as string | null | undefined;
      if (!currentSessionToken) {
        return res.status(400).json({ error: 'Current session could not be identified.' });
      }

      const removedCount = revokeOtherSessionsForUser(userId, currentSessionToken);
      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow?.email,
        type: 'logout_all_devices',
        title: 'Logged out of all other devices',
        detail: `${removedCount} other signed-in session${removedCount === 1 ? ' was' : 's were'} logged out.`,
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({ success: true, removedCount });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to log out other devices.' });
    }
  });

  // ====================================================================
  // PART D: 2-STEP VERIFICATION & BACKUP CODES
  // ====================================================================
  router.get('/security/two-step', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      const secRow = db
        .prepare('SELECT two_step_enabled, two_step_method FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userId) as { two_step_enabled?: number; two_step_method?: string | null } | undefined;

      return res.json({
        enabled: Boolean(secRow?.two_step_enabled),
        method: secRow?.two_step_enabled ? ((secRow.two_step_method || 'email') as TwoStepMethod) : null,
        totpAvailable: isTotpKeyConfigured(deps.readEnvSetting),
        smtpAvailable: deps.isSmtpConfigured() && !deps.isDailySmtpOtpExhausted(),
        hasPassword: Boolean(userRow?.password_hash),
        unusedBackupCodesCount: getUnusedBackupCodesCount(userId),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load 2-step status.' });
    }
  });

  router.post('/security/two-step/totp-setup', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'two_step_on', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to set up authenticator verification.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      if (!isTotpKeyConfigured(deps.readEnvSetting)) {
        return res.status(400).json({
          error: 'Authenticator app 2-step verification is unavailable right now.',
        });
      }

      const secret = generateTotpSecretBase32(20);
      const encSecret = encryptTotpSecret(secret, deps.readEnvSetting);
      const otpauthUri = buildOtpAuthUri(userRow.email || userId, secret, 'LiveConnect');

      return res.json({
        success: true,
        otpauthUri,
        manualKey: secret,
        setupToken: encSecret,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to prepare authenticator setup.' });
    }
  });

  router.post('/security/two-step/enable', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken, method, setupToken, totpCode } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'two_step_on', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to enable 2-step verification.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      if (method !== 'email' && method !== 'password' && method !== 'totp') {
        return res.status(400).json({ error: 'Please select a valid 2-step method.' });
      }

      if (method === 'password' && !userRow.password_hash) {
        return res.status(400).json({
          error: 'Set a password in Account > Password before using Password as your second step.',
        });
      }

      if (method === 'email' && (!userRow.email || !deps.isSmtpConfigured())) {
        return res.status(400).json({
          error: 'Email code verification is unavailable right now.',
        });
      }

      let storedTotpEnc: string | null = null;
      if (method === 'totp') {
        if (!isTotpKeyConfigured(deps.readEnvSetting)) {
          return res.status(400).json({
            error: 'Authenticator app verification is unavailable right now.',
          });
        }
        const plainSecret = decryptTotpSecret(String(setupToken || ''), deps.readEnvSetting);
        if (!plainSecret) {
          return res.status(400).json({ error: 'Authenticator setup expired. Please generate a new QR code.' });
        }
        if (!verifyTotpCode(plainSecret, String(totpCode || ''), 1)) {
          return res.status(400).json({ error: 'Incorrect 6-digit code from your authenticator app.' });
        }
        storedTotpEnc = String(setupToken);
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at)
         VALUES (?, 1, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           two_step_enabled = 1,
           two_step_method = excluded.two_step_method,
           totp_secret_enc = excluded.totp_secret_enc,
           updated_at = excluded.updated_at`
      ).run(userId, method, storedTotpEnc, nowIso);

      const backupCodes = generateBackupCodesForUser(userId, deps.readEnvSetting);
      const deviceInfo = parseDeviceInfoFromRequest(req);
      const methodLabel =
        method === 'totp' ? 'Authenticator app' : method === 'password' ? 'Password' : 'Email OTP';

      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'two_step_on',
        title: '2-step verification enabled',
        detail: `2-step verification was turned on using ${methodLabel}.`,
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({
        success: true,
        enabled: true,
        method,
        backupCodes,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to enable 2-step verification.' });
    }
  });

  router.post('/security/two-step/disable', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'two_step_off', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to turn off 2-step verification.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at)
         VALUES (?, 0, NULL, NULL, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           two_step_enabled = 0,
           two_step_method = NULL,
           totp_secret_enc = NULL,
           updated_at = excluded.updated_at`
      ).run(userId, nowIso);
      db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);

      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'two_step_off',
        title: '2-step verification turned off',
        detail: '2-step verification was turned off on your account.',
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({ success: true, enabled: false });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to disable 2-step verification.' });
    }
  });

  router.get('/security/backup-codes', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const totalRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM backup_codes WHERE user_id = ?')
        .get(userId) as { cnt?: number } | undefined;
      return res.json({
        unusedCount: getUnusedBackupCodesCount(userId),
        totalCount: Number(totalRow?.cnt || 0),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load backup code status.' });
    }
  });

  router.post('/security/backup-codes/regenerate', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'backup_codes_regen', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to regenerate backup codes.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const backupCodes = generateBackupCodesForUser(userId, deps.readEnvSetting);
      const deviceInfo = parseDeviceInfoFromRequest(req);
      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'backup_codes_regenerated',
        title: 'Backup codes regenerated',
        detail: 'Your previous backup codes were invalidated and 10 new codes were generated.',
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      return res.json({ success: true, backupCodes });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to regenerate backup codes.' });
    }
  });

  // ====================================================================
  // PART D3: SECOND-STEP LOGIN CHALLENGE VERIFICATION & RESEND OTP
  // ====================================================================
  router.post('/auth/two-step/resend-otp', async (req, res) => {
    try {
      const { challengeToken } = req.body || {};
      const parsed = verifyTwoStepChallengeToken(challengeToken, deps.readEnvSetting);
      if (!parsed || parsed.method !== 'email') {
        return res.status(400).json({ error: 'Invalid or expired 2-step login session.' });
      }
      const userRow = findUserById(parsed.userId);
      if (!userRow?.email) {
        return res.status(400).json({ error: 'Account email not found.' });
      }

      const sendRes = await deps.sendOtpCodeForPurpose(
        userRow.email,
        'two_step',
        '2-Step Verification Code',
        'Enter this 6-digit security code to finish signing in to your LiveConnect account.'
      );

      if (!sendRes.ok) {
        if (sendRes.unavailableReason === 'cooldown') {
          return res.status(429).json({
            error: `Please wait ${sendRes.retryAfterSeconds || 60}s before requesting another code.`,
            retryAfterSeconds: sendRes.retryAfterSeconds,
          });
        }
        return res.status(503).json({
          error: 'Email codes are unavailable right now. You can use a backup code instead.',
        });
      }

      return res.json({
        success: true,
        alreadyActive: Boolean(sendRes.alreadyActive),
        remainingSeconds: sendRes.remainingSeconds || 600,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Could not resend verification code.' });
    }
  });

  router.post('/auth/two-step/verify', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `2step:${clientIp}`, 25, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many verification attempts. Please try again later.' });
      }

      const { challengeToken, code, isBackupCode } = req.body || {};
      const parsed = verifyTwoStepChallengeToken(challengeToken, deps.readEnvSetting);
      if (!parsed) {
        return res.status(401).json({ error: 'Your 2-step verification session expired. Please log in again.' });
      }

      let userRow = await deps.resolveLiveUserRow(parsed.userId, deps.syncProfileCacheAfterModeration);
      userRow = userRow || findUserById(parsed.userId);
      if (!userRow) {
        return res.status(404).json({ error: 'Account not found.' });
      }

      const nowMs = Date.now();
      if (userRow.two_step_locked_until) {
        const lockMs = Date.parse(userRow.two_step_locked_until);
        if (Number.isFinite(lockMs) && lockMs > nowMs) {
          const mins = Math.max(1, Math.ceil((lockMs - nowMs) / 60000));
          return res.status(429).json({
            error: `Too many wrong 2-step attempts. Please wait ${mins} minute${mins === 1 ? '' : 's'} before trying again.`,
          });
        }
      }

      const submitted = String(code || '').trim();
      if (!submitted) {
        return res.status(400).json({ error: 'Please enter a verification code.' });
      }

      let verified = false;
      let errMsg = 'Incorrect verification code.';

      if (isBackupCode) {
        verified = verifyAndConsumeBackupCode(userRow.id, submitted, deps.readEnvSetting);
        if (!verified) errMsg = 'Invalid or already used backup code.';
      } else if (parsed.method === 'email') {
        const otpCheck = deps.verifyOtpCodeForPurpose(userRow.email, 'two_step', submitted);
        verified = otpCheck.ok;
        if (!verified) errMsg = otpCheck.error || 'Incorrect email verification code.';
      } else if (parsed.method === 'password') {
        verified = verifyPassword(submitted, userRow.password_hash);
        if (!verified) errMsg = 'Incorrect account password.';
      } else if (parsed.method === 'totp') {
        const secRow = db
          .prepare('SELECT totp_secret_enc FROM user_security WHERE user_id = ? LIMIT 1')
          .get(userRow.id) as { totp_secret_enc?: string | null } | undefined;
        const secret = decryptTotpSecret(secRow?.totp_secret_enc, deps.readEnvSetting);
        if (!secret) {
          return res.status(500).json({
            error: 'Authenticator verification is unavailable. Please use a backup code.',
          });
        }
        verified = verifyTotpCode(secret, submitted, 1);
        if (!verified) errMsg = 'Incorrect 6-digit authenticator code.';
      }

      if (!verified) {
        const failed = Number(userRow.two_step_failed_attempts || 0) + 1;
        if (failed >= 5) {
          const lockUntil = new Date(nowMs + 15 * 60 * 1000).toISOString();
          db.prepare('UPDATE users SET two_step_failed_attempts = 0, two_step_locked_until = ? WHERE id = ?').run(
            lockUntil,
            userRow.id
          );
          return res.status(429).json({
            error: 'Too many incorrect attempts. 2-step verification is locked for 15 minutes.',
          });
        }
        db.prepare('UPDATE users SET two_step_failed_attempts = ? WHERE id = ?').run(failed, userRow.id);
        return res.status(401).json({ error: errMsg });
      }

      db.prepare('UPDATE users SET two_step_failed_attempts = 0, two_step_locked_until = NULL WHERE id = ?').run(
        userRow.id
      );

      if (userRow.status === 'suspended' || userRow.status === 'disabled') {
        revokeAllSessionsForUser(userRow.id);
        return res.status(403).json({
          error:
            userRow.status === 'disabled'
              ? 'Your account has been permanently disabled.'
              : 'Your account has been suspended.',
          banned: true,
        });
      }

      const issued = await deps.issueLoginSessionPayload(req, userRow, { skipTwoStep: true });
      return res.status(issued.status).json(issued.body);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to complete 2-step verification.' });
    }
  });

  // ====================================================================
  // FIREBASE SESSION ISSUE + 2-STEP CHECK FOR POPUP / REDIRECT / EMAIL LOGIN
  // ====================================================================
  router.post('/auth/firebase-session', async (req, res) => {
    try {
      const bearerHeader = req.headers.authorization;
      const bearer =
        bearerHeader && bearerHeader.startsWith('Bearer ') ? bearerHeader.slice(7).trim() : '';
      if (!bearer) return res.status(401).json({ error: 'Firebase token required.' });

      const claims = await deps.verifyFirebaseClaims(bearer);
      if (!claims?.uid) return res.status(401).json({ error: 'Invalid Firebase token.' });

      let isBrandNewUser = false;
      let userRow = await deps.resolveLiveUserRow(claims.uid, deps.syncProfileCacheAfterModeration);
      userRow = userRow || findUserById(claims.uid);
      if (!userRow) {
        userRow = deps.ensureFirebaseUserRowSynced(claims);
        isBrandNewUser = Boolean(userRow);
      }
      if (!userRow) {
        return res.json({ success: true, needsOnboarding: true });
      }

      // If client already sends a valid tracked SQLite x-session-token for this user, refresh device metadata cleanly
      const existingSessTok =
        typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
      if (existingSessTok) {
        const existingRow = db
          .prepare("SELECT token, user_id, expires_at FROM sessions WHERE token = ? AND user_id = ? AND expires_at > ? LIMIT 1")
          .get(existingSessTok, userRow.id, new Date().toISOString()) as
          | { token: string; user_id: string; expires_at: string }
          | undefined;
        if (existingRow) {
          return res.json({
            success: true,
            alreadyActive: true,
            session: {
              access_token: existingRow.token,
              expires_at: existingRow.expires_at,
              user_id: userRow.id,
            },
          });
        }
      }

      const interactiveLogin = Boolean(req.body?.interactiveLogin);
      const issued = await deps.issueLoginSessionPayload(req, userRow, {
        // Enforce 2-step on interactive logins; skip 2-step on passive page reload or brand-new account creation
        skipTwoStep: !interactiveLogin || isBrandNewUser,
        isNewSignup: isBrandNewUser,
      });
      return res.status(issued.status).json(issued.body);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to register Firebase session.' });
    }
  });

  return router;
}
