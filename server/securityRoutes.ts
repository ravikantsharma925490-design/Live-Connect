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
  revokeSingleSession,
  isSessionTokenRevoked,
  createSessionForUser,
  refreshSessionTokenForUserProfile,
  formatAuthUser,
  resolveEffectiveAdminRole,
  DbUserRow,
  DbProfileRow,
  SUPER_ADMIN_EMAIL,
  deleteAccountCompletely,
  isAccountDeleted,
  recordDeletedAccountTombstone,
} from './db';
import { fsRestGetDoc, getFirebaseJwtExpMs, isUsableFirebaseIdToken } from './firestoreRest';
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
  verifyTwoStepChallengeToken,
  isTotpKeyConfigured,
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecretBase32,
  buildOtpAuthUri,
  verifyTotpCode,
  generateBackupCodesForUser,
  getUnusedBackupCodesForUser,
  getUnusedBackupCodesCount,
  verifyAndConsumeBackupCode,
  getSimpleWebAuthn,
  getWebAuthnRpInfo,
  recordSecurityAlert,
  getUnreadSecurityAlertsCount,
  syncTwoStepToFirestoreIfPossible,
  restoreTwoStepFromFirestoreIfMissing,
  hasRecentTwoStepCloudVerification,
  isTwoStepCloudSyncedForCurrentVersion,
  markTwoStepCloudSynced,
  buildTwoStepFirestorePayload,
  touchUserPasswordUpdatedAt,
  touchUserPasskeysUpdatedAt,
  buildCredentialsFirestorePayload,
  syncCredentialsToFirestoreIfPossible,
  restoreCredentialsFromFirestoreIfMissing,
  hasRecentCredentialsCloudVerification,
  isCredentialsCloudSyncedForCurrentVersion,
  markCredentialsCloudSynced,
  sealPasskeyVaultEntry,
  listPasskeyVaultEntriesForUser,
  unsealPasskeyVaultEntry,
  hydratePasskeyVaultUserAndRow,
  timingSafeEqualStr,
  maskEmailAddress,
  hashStepUpLinkSecret,
  renderEmailLinkLandingHtml,
  dispatchEmailLinkChallenge,
} from './securityService';

export interface DailySmtpOtpStatusSummary {
  dailyUsed: number;
  dailyLimit: number;
  remaining: number;
  exhausted: boolean;
  smtpConfigured: boolean;
  mode: 'otp' | 'verification_link';
}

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
    signInProvider?: string;
  } | null>;
  getFirebaseWebApiKey: () => string;
  isSmtpConfigured: () => boolean;
  isDailySmtpOtpExhausted: () => boolean;
  getDailySmtpOtpStatusSummary: () => DailySmtpOtpStatusSummary;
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
    options?: { skipTwoStep?: boolean; isNewSignup?: boolean; suppressNewDeviceAlert?: boolean }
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
  hydrateFirebaseProfileFromFirestore: (
    firebaseIdToken: string,
    userId: string,
    firestoreUid?: string | null,
    headerSessionToken?: string | null
  ) => Promise<DbProfileRow | null>;
}

function hashSessionTokenForUi(token: string): string {
  return crypto.createHash('sha256').update(`sess_ui:${token}`).digest('hex').slice(0, 24);
}

const recentGoogleStepUpTokens = new Map<string, { idToken: string; uid: string; expMs: number }>();

export function cacheUserFirebaseToken(userId: string, idToken: string, uid: string): void {
  if (!userId || !idToken || !uid) return;
  const now = Date.now();
  const jwtExpMs = getFirebaseJwtExpMs(idToken);
  if (!jwtExpMs || jwtExpMs <= now + 5000) return;
  if (recentGoogleStepUpTokens.size > 400) {
    for (const [k, v] of recentGoogleStepUpTokens.entries()) {
      if (v.expMs <= now) recentGoogleStepUpTokens.delete(k);
    }
  }
  recentGoogleStepUpTokens.set(userId, {
    idToken,
    uid,
    expMs: Math.min(now + 45 * 60 * 1000, jwtExpMs - 5000),
  });
}

function cacheGoogleStepUpToken(userId: string, idToken: string, uid: string): void {
  cacheUserFirebaseToken(userId, idToken, uid);
}

function getCachedGoogleStepUpToken(userId: string): { idToken: string; uid: string } | null {
  const entry = recentGoogleStepUpTokens.get(userId);
  if (!entry) return null;
  if (entry.expMs <= Date.now() || !isUsableFirebaseIdToken(entry.idToken)) {
    recentGoogleStepUpTokens.delete(userId);
    return null;
  }
  return { idToken: entry.idToken, uid: entry.uid };
}

export function getCachedUserFirebaseToken(userId: string): { idToken: string; uid: string } | null {
  return getCachedGoogleStepUpToken(userId);
}

export function createSecurityRouter(deps: SecurityRouterDeps): express.Router {
  const router = express.Router();

  function resolveRequestFirebaseCredentials(
    req: express.Request,
    userId: string
  ): { token: string | null; uid: string | null } {
    const reqToken = (req as any).firebaseAuthToken as string | undefined;
    const reqUid = (req as any).firebaseUid as string | undefined;
    if (reqToken && reqUid) {
      return { token: reqToken, uid: reqUid };
    }
    const cached = getCachedGoogleStepUpToken(userId);
    if (cached) {
      return { token: cached.idToken, uid: cached.uid };
    }
    return { token: null, uid: null };
  }

  function refreshAndAttachSessionSnapshot(
    req: express.Request,
    res: express.Response,
    userId: string,
    createIfMissing = true
  ): string | null {
    const candidateTok =
      ((req as any).currentSessionToken as string | undefined) ||
      (typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '');
    const deviceInfo = parseDeviceInfoFromRequest(req);
    const refreshed = refreshSessionTokenForUserProfile(candidateTok || null, userId, {
      createIfMissing,
      deviceId: deps.getRequestDeviceId(req),
      meta: deviceInfo,
    });
    if (refreshed && refreshed !== candidateTok) {
      res.setHeader('X-Refreshed-Session-Token', refreshed);
    }
    return refreshed || candidateTok || null;
  }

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

      if (
        claims.email.toLowerCase() !== String(userRow.email || '').trim().toLowerCase() ||
        claims.signInProvider !== 'google.com'
      ) {
        return res.status(403).json({
          error:
            claims.signInProvider !== 'google.com'
              ? 'Please confirm using Google sign-in.'
              : 'Please confirm using the same Google email registered to this LiveConnect account.',
        });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const authTimeSec = claims.authTime || claims.iat || 0;
      if (!authTimeSec || nowSec - authTimeSec > 300) {
        return res.status(401).json({
          error: 'Your Google sign-in confirmation is older than 5 minutes. Please tap Continue with Google again.',
        });
      }

      cacheGoogleStepUpToken(userId, idToken, claims.uid);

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

  async function dispatchStepUpVerificationLink(params: {
    req: express.Request;
    userId: string;
    email: string;
    purpose: string;
    forceNew?: boolean;
  }) {
    return dispatchEmailLinkChallenge({
      req: params.req,
      userId: params.userId,
      email: params.email,
      purpose: params.purpose,
      landingPath: '/api/auth/step-up/link-landing',
      readEnv: deps.readEnvSetting,
      firebaseWebApiKey: deps.getFirebaseWebApiKey(),
      forceNew: params.forceNew,
    });
  }

  router.get('/auth/step-up/status', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      const quota = deps.getDailySmtpOtpStatusSummary();
      return res.json({
        ...quota,
        emailHint: maskEmailAddress(userRow?.email),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to check verification status.' });
    }
  });

  router.post('/auth/step-up/send-otp', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      const purpose = String(req.body?.purpose || '*').trim() || '*';
      const quota = deps.getDailySmtpOtpStatusSummary();

      if (!userRow || !userRow.email) {
        return res.status(400).json({
          available: false,
          ...quota,
          message: 'Email codes are unavailable right now, use Google',
        });
      }

      if (quota.smtpConfigured && !quota.exhausted) {
        const sendRes = await deps.sendOtpCodeForPurpose(
          userRow.email,
          'step_up',
          'Confirm your identity',
          'Enter this 6-digit security code in LiveConnect to confirm your identity. Never share this code with anyone.'
        );

        if (sendRes.ok) {
          const freshQuota = deps.getDailySmtpOtpStatusSummary();
          return res.json({
            success: true,
            available: true,
            mode: 'otp',
            alreadyActive: Boolean(sendRes.alreadyActive),
            remainingSeconds: sendRes.remainingSeconds || 600,
            emailHint: maskEmailAddress(userRow.email),
            ...freshQuota,
          });
        }

        if (sendRes.unavailableReason === 'cooldown') {
          return res.status(429).json({
            available: true,
            mode: 'otp',
            retryAfterSeconds: sendRes.retryAfterSeconds,
            error: `Please wait ${sendRes.retryAfterSeconds || 60}s before requesting another code.`,
            ...quota,
          });
        }

        if (sendRes.unavailableReason !== 'quota_exceeded' && sendRes.unavailableReason !== 'smtp_unconfigured') {
          return res.json({
            success: false,
            available: false,
            mode: 'otp',
            reason: sendRes.unavailableReason || 'send_failed',
            message: 'Email codes are unavailable right now, use Google',
            ...quota,
          });
        }
      }

      // Daily 250 SMTP OTP limit reached (or SMTP unavailable) -> automatic Email Link confirmation
      const linkRes = await dispatchStepUpVerificationLink({
        req,
        userId,
        email: userRow.email,
        purpose,
      });
      const updatedQuota = deps.getDailySmtpOtpStatusSummary();

      if (!linkRes.ok) {
        if (linkRes.status === 429) {
          return res.status(429).json({
            success: false,
            available: false,
            mode: 'verification_link',
            retryAfterSeconds: linkRes.retryAfterSeconds,
            error: linkRes.message,
            ...updatedQuota,
          });
        }
        return res.json({
          success: false,
          available: false,
          mode: 'verification_link',
          linkSent: false,
          reason: linkRes.reason || 'daily_limit_or_smtp',
          message: linkRes.message || 'Email verification link is unavailable right now, use Google',
          ...updatedQuota,
        });
      }

      return res.json({
        success: true,
        available: false,
        mode: 'verification_link',
        linkSent: true,
        alreadyActive: Boolean(linkRes.alreadyActive),
        challengeId: linkRes.challengeId,
        expiresInSeconds: linkRes.expiresInSeconds || 600,
        cooldownSeconds: linkRes.cooldownSeconds || 60,
        emailHint: linkRes.emailHint,
        reason: updatedQuota.exhausted ? 'daily_limit_reached' : 'smtp_unconfigured',
        ...updatedQuota,
      });
    } catch {
      const quota = deps.getDailySmtpOtpStatusSummary();
      return res.json({
        success: false,
        available: false,
        mode: quota.mode,
        message: 'Email confirmation is unavailable right now, use Google',
        ...quota,
      });
    }
  });

  router.post('/auth/step-up/link/start', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      const quota = deps.getDailySmtpOtpStatusSummary();
      if (!userRow?.email) {
        return res.status(400).json({ error: 'Account email not found.' });
      }
      const purpose = String(req.body?.purpose || '*').trim() || '*';
      const forceNew = Boolean(req.body?.forceNew);

      const linkRes = await dispatchStepUpVerificationLink({
        req,
        userId,
        email: userRow.email,
        purpose,
        forceNew,
      });

      if (!linkRes.ok) {
        return res.status(linkRes.status || 400).json({
          success: false,
          mode: 'verification_link',
          linkSent: false,
          retryAfterSeconds: linkRes.retryAfterSeconds,
          reason: linkRes.reason,
          error: linkRes.message || 'Failed to send verification link.',
          ...quota,
        });
      }

      return res.json({
        success: true,
        mode: 'verification_link',
        linkSent: true,
        alreadyActive: Boolean(linkRes.alreadyActive),
        challengeId: linkRes.challengeId,
        expiresInSeconds: linkRes.expiresInSeconds || 600,
        cooldownSeconds: linkRes.cooldownSeconds || 60,
        emailHint: linkRes.emailHint,
        ...quota,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send verification link.' });
    }
  });

  router.get('/auth/step-up/link/status', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const challengeId = String(req.query?.challengeId || '').trim();
      const purpose = String(req.query?.purpose || '*').trim() || '*';
      if (!challengeId) {
        return res.status(400).json({ error: 'challengeId is required.' });
      }

      const row = db
        .prepare('SELECT * FROM step_up_link_challenges WHERE id = ? AND user_id = ? LIMIT 1')
        .get(challengeId, userId) as any;

      if (!row) {
        return res.json({ verified: false, expired: true });
      }

      const expiresMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        db.prepare('DELETE FROM step_up_link_challenges WHERE id = ?').run(row.id);
        return res.json({ verified: false, expired: true });
      }

      if (Number(row.verified) !== 1) {
        return res.json({ verified: false, expired: false });
      }

      if (row.purpose !== '*' && purpose !== '*' && row.purpose !== purpose) {
        return res.status(403).json({ error: 'Verification link does not match this action.' });
      }

      db.prepare('DELETE FROM step_up_link_challenges WHERE id = ?').run(row.id);
      const stepUpToken = signStepUpToken(
        userId,
        purpose !== '*' ? purpose : String(row.purpose || '*'),
        5 * 60 * 1000,
        deps.readEnvSetting
      );
      return res.json({ verified: true, stepUpToken });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to check verification link status.' });
    }
  });

  router.get('/auth/step-up/link-landing', async (req, res) => {
    if (req.method === 'HEAD') {
      return res.status(200).end();
    }
    const prefetchHeader = String(req.headers.purpose || req.headers['sec-purpose'] || '').toLowerCase();
    if (prefetchHeader.includes('prefetch')) {
      return res.status(200).end();
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');

    try {
      const challengeId = String(req.query?.c || '').trim();
      const linkSecret = String(req.query?.s || '').trim();
      const oobCode = String(req.query?.oobCode || '').trim();

      if (!challengeId || !linkSecret) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Confirmation Link',
            message: 'This verification link is incomplete. Please request a fresh link inside LiveConnect.',
          })
        );
      }

      const row = db
        .prepare("SELECT * FROM step_up_link_challenges WHERE id = ? AND purpose != 'login_two_step' LIMIT 1")
        .get(challengeId) as any;

      if (!row) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired or Used',
            message: 'This confirmation link is no longer active. Please request a new link in LiveConnect.',
          })
        );
      }

      const expectedHash = hashStepUpLinkSecret(challengeId, linkSecret, deps.readEnvSetting);
      if (!timingSafeEqualStr(String(row.secret_hash || ''), expectedHash)) {
        return res.status(403).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Confirmation Link',
            message: 'This verification link could not be validated.',
          })
        );
      }

      if (Number(row.verified) === 1) {
        return res.status(200).send(
          renderEmailLinkLandingHtml({
            ok: true,
            title: 'Already Confirmed',
            message: 'Your identity is already confirmed.',
            detail: 'Switch back to LiveConnect to continue your action.',
          })
        );
      }

      const expiresMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        db.prepare('DELETE FROM step_up_link_challenges WHERE id = ?').run(row.id);
        return res.status(410).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired',
            message: 'This verification link expired after 10 minutes. Request a new link inside LiveConnect.',
          })
        );
      }

      if (!oobCode) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Confirmation Link',
            message: 'Missing verification code. Please open the full link directly from your email.',
          })
        );
      }

      const fbApiKey = deps.getFirebaseWebApiKey();
      if (!fbApiKey) {
        return res.status(503).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Verification Unavailable',
            message: 'Server configuration is missing Firebase credentials. Please confirm with Google inside LiveConnect.',
          })
        );
      }

      const verifyRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithEmailLink?key=${encodeURIComponent(fbApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: row.email,
            oobCode,
          }),
        }
      );
      const verifyData = (await verifyRes.json().catch(() => ({}))) as any;

      if (
        !verifyRes.ok ||
        String(verifyData?.email || '').trim().toLowerCase() !== String(row.email).trim().toLowerCase()
      ) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired or Already Used',
            message: 'This email confirmation link is invalid or already used. Please request a fresh link inside LiveConnect.',
          })
        );
      }

      db.prepare('UPDATE step_up_link_challenges SET verified = 1, verified_at = ? WHERE id = ? AND verified = 0').run(
        new Date().toISOString(),
        row.id
      );

      return res.status(200).send(
        renderEmailLinkLandingHtml({
          ok: true,
          title: 'Identity Confirmed',
          message: 'Your email confirmation succeeded for LiveConnect.',
          detail: 'You can now switch back to the LiveConnect app or tab — it will continue automatically.',
        })
      );
    } catch {
      return res.status(500).send(
        renderEmailLinkLandingHtml({
          ok: false,
          title: 'Something Went Wrong',
          message: 'Could not complete verification right now. Please try again inside LiveConnect.',
        })
      );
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
  router.get('/account/security-state', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const [restoredTwoStep, restoredCreds] = await Promise.all([
        restoreTwoStepFromFirestoreIfMissing(
          req,
          userId,
          fbCreds.token,
          fbCreds.uid,
          deps.readEnvSetting
        ),
        restoreCredentialsFromFirestoreIfMissing(
          req,
          userId,
          fbCreds.token,
          fbCreds.uid,
          deps.readEnvSetting
        ),
      ]);
      if (restoredTwoStep || restoredCreds) {
        refreshAndAttachSessionSnapshot(req, res, userId, false);
      }

      const liveUserRow = findUserById(userId) || userRow;

      const prof = db
        .prepare('SELECT phone_number FROM profiles WHERE id = ? LIMIT 1')
        .get(userId) as { phone_number?: string | null } | undefined;

      const secRow = db
        .prepare('SELECT two_step_enabled, two_step_method FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userId) as { two_step_enabled?: number; two_step_method?: string | null } | undefined;

      const pkCountRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?')
        .get(userId) as { cnt?: number } | undefined;
      const hasAnyCreds = Boolean(liveUserRow.password_hash) || Number(pkCountRow?.cnt || 0) > 0;

      let credentialsSynced = true;
      let credentialsPayload: ReturnType<typeof buildCredentialsFirestorePayload> | undefined;
      if (hasAnyCreds) {
        if (fbCreds.token && fbCreds.uid && !isCredentialsCloudSyncedForCurrentVersion(userId)) {
          credentialsSynced = await syncCredentialsToFirestoreIfPossible(
            req,
            userId,
            fbCreds.token,
            fbCreds.uid,
            deps.readEnvSetting
          ).catch(() => false);
        } else {
          credentialsSynced = isCredentialsCloudSyncedForCurrentVersion(userId);
        }
        if (!credentialsSynced) {
          credentialsPayload = buildCredentialsFirestorePayload(
            userId,
            fbCreds.uid || userId,
            deps.readEnvSetting
          );
        }
      }

      const passkeyAvailability = getSimpleWebAuthn();
      const adminRole = resolveEffectiveAdminRole(liveUserRow);

      const emailOtpReady = deps.isSmtpConfigured() && !deps.isDailySmtpOtpExhausted();
      const emailAvailable =
        Boolean(liveUserRow.email) && (deps.isSmtpConfigured() || Boolean(deps.getFirebaseWebApiKey()));
      const emailMode: 'otp' | 'verification_link' = emailOtpReady ? 'otp' : 'verification_link';

      return res.json({
        email: liveUserRow.email || '',
        maskedPhone: prof?.phone_number ? maskPhoneNumber(prof.phone_number) : null,
        hasPhoneNumber: Boolean(prof?.phone_number),
        hasPassword: Boolean(liveUserRow.password_hash),
        twoStepEnabled: Boolean(secRow?.two_step_enabled),
        twoStepMethod: secRow?.two_step_enabled ? ((secRow.two_step_method || 'email') as TwoStepMethod) : null,
        totpAvailable: isTotpKeyConfigured(deps.readEnvSetting),
        passkeysAvailable: passkeyAvailability.ok,
        unreadAlertsCount: getUnreadSecurityAlertsCount(userId),
        unusedBackupCodesCount: getUnusedBackupCodesCount(userId),
        smtpAvailable: emailOtpReady,
        emailAvailable,
        emailMode,
        googleAvailable: Boolean(liveUserRow.email),
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
        isSuperAdmin: adminRole === 'super_admin',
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

      const headerSessionToken =
        typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';
      const refreshedSessionToken = refreshSessionTokenForUserProfile(
        (req as any).currentSessionToken || headerSessionToken || null,
        userId
      );

      return res.json({
        success: true,
        maskedPhone: maskPhoneNumber(e164Phone),
        phoneHash: phoneClaimKey,
        previousPhoneHash,
        e164PhoneForSync: e164Phone,
        ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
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
      touchUserPasswordUpdatedAt(userId, nowIso);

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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const credentialsSynced = await syncCredentialsToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const credentialsPayload = !credentialsSynced
        ? buildCredentialsFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        message: 'Password changed. Other devices were logged out.',
        sessionToken: refreshedToken || undefined,
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to change password.' });
    }
  });

  router.post('/account/password/set', deps.requireAuth, async (req, res) => {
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
      touchUserPasswordUpdatedAt(userId, nowIso);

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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const credentialsSynced = await syncCredentialsToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const credentialsPayload = !credentialsSynced
        ? buildCredentialsFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        message: 'Password set. Other devices were logged out.',
        sessionToken: refreshedToken || undefined,
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to set password.' });
    }
  });

  // ====================================================================
  // PART B: PASSKEYS (WEBAUTHN - WEB & ANDROID CAPACITOR)
  // ====================================================================
  router.get('/passkeys', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const restored = await restoreCredentialsFromFirestoreIfMissing(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      if (restored) {
        refreshAndAttachSessionSnapshot(req, res, userId, false);
      }

      const rows = db
        .prepare('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC')
        .all(userId) as Array<{
        id: string;
        name: string;
        created_at: string;
        last_used_at: string | null;
      }>;

      let credentialsSynced = true;
      let credentialsPayload: ReturnType<typeof buildCredentialsFirestorePayload> | undefined;
      if (rows.length > 0) {
        if (fbCreds.token && fbCreds.uid && !isCredentialsCloudSyncedForCurrentVersion(userId)) {
          credentialsSynced = await syncCredentialsToFirestoreIfPossible(
            req,
            userId,
            fbCreds.token,
            fbCreds.uid,
            deps.readEnvSetting
          ).catch(() => false);
        } else {
          credentialsSynced = isCredentialsCloudSyncedForCurrentVersion(userId);
        }
        if (!credentialsSynced) {
          credentialsPayload = buildCredentialsFirestorePayload(
            userId,
            fbCreds.uid || userId,
            deps.readEnvSetting
          );
        }
      }

      const sw = getSimpleWebAuthn();
      const vaultEntries = listPasskeyVaultEntriesForUser(userId, deps.readEnvSetting);
      return res.json({
        available: sw.ok,
        passkeys: rows.map((r) => ({
          id: r.id,
          name: r.name,
          createdAt: r.created_at,
          lastUsedAt: r.last_used_at,
        })),
        vaultEntries,
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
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
      touchUserPasskeysUpdatedAt(userId, nowIso);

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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const credentialsSynced = await syncCredentialsToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const credentialsPayload = !credentialsSynced
        ? buildCredentialsFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;
      const vaultEntry = sealPasskeyVaultEntry(
        userId,
        {
          id: passkeyId,
          credential_id: credentialId,
          public_key: publicKeyB64,
          counter,
          transports: transportsJson,
          name: cleanName,
          created_at: nowIso,
        },
        deps.readEnvSetting
      );

      return res.json({
        success: true,
        passkey: {
          id: passkeyId,
          name: cleanName,
          createdAt: nowIso,
          lastUsedAt: null,
        },
        ...(vaultEntry ? { vaultEntry } : {}),
        sessionToken: refreshedToken || undefined,
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
      });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to register passkey.' });
    }
  });

  router.delete('/passkeys/:id', deps.requireAuth, async (req, res) => {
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
        .prepare('SELECT id, name, credential_id FROM passkeys WHERE id = ? AND user_id = ? LIMIT 1')
        .get(passkeyId, userId) as { id: string; name: string; credential_id: string } | undefined;

      if (!existing) {
        return res.status(404).json({ error: 'Passkey not found.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(passkeyId, userId);
      touchUserPasskeysUpdatedAt(userId, nowIso);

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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const credentialsSynced = await syncCredentialsToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const credentialsPayload = !credentialsSynced
        ? buildCredentialsFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        deletedCredentialId: existing.credential_id,
        sessionToken: refreshedToken || undefined,
        credentialsSynced,
        ...(credentialsPayload ? { credentialsPayload } : {}),
      });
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

      const { challengeId, response, vaultToken } = req.body || {};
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

      let pkRow = db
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

      if (!pkRow && typeof vaultToken === 'string' && vaultToken.trim()) {
        const unsealed = unsealPasskeyVaultEntry(vaultToken.trim(), deps.readEnvSetting);
        if (unsealed && unsealed.pk.cid === String(response.id)) {
          hydratePasskeyVaultUserAndRow(unsealed);
          pkRow = db
            .prepare('SELECT * FROM passkeys WHERE credential_id = ? LIMIT 1')
            .get(String(response.id)) as typeof pkRow;
        }
      }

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

      revokeSingleSession(userId, target.token);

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
  router.get('/security/two-step', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const restored = await restoreTwoStepFromFirestoreIfMissing(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      if (restored) {
        refreshAndAttachSessionSnapshot(req, res, userId, false);
      }
      const secRow = db
        .prepare('SELECT two_step_enabled, two_step_method FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userId) as { two_step_enabled?: number; two_step_method?: string | null } | undefined;

      const enabled = Boolean(secRow?.two_step_enabled);
      let firestoreSynced = true;
      let firestorePayload: ReturnType<typeof buildTwoStepFirestorePayload> | undefined;
      if (enabled) {
        if (fbCreds.token && fbCreds.uid) {
          firestoreSynced = await syncTwoStepToFirestoreIfPossible(
            req,
            userId,
            fbCreds.token,
            fbCreds.uid,
            deps.readEnvSetting
          ).catch(() => false);
        } else {
          firestoreSynced = isTwoStepCloudSyncedForCurrentVersion(userId);
        }
        if (!firestoreSynced) {
          firestorePayload = buildTwoStepFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting);
        }
      }

      const emailOtpReady = deps.isSmtpConfigured() && !deps.isDailySmtpOtpExhausted();
      const emailAvailable =
        Boolean(userRow?.email) && (deps.isSmtpConfigured() || Boolean(deps.getFirebaseWebApiKey()));
      const emailMode: 'otp' | 'verification_link' = emailOtpReady ? 'otp' : 'verification_link';

      return res.json({
        enabled,
        method: enabled ? ((secRow?.two_step_method || 'email') as TwoStepMethod) : null,
        totpAvailable: isTotpKeyConfigured(deps.readEnvSetting),
        smtpAvailable: emailOtpReady,
        emailAvailable,
        emailMode,
        googleAvailable: Boolean(userRow?.email),
        hasPassword: Boolean(userRow?.password_hash),
        unusedBackupCodesCount: getUnusedBackupCodesCount(userId),
        firestoreSynced,
        ...(firestorePayload ? { firestorePayload } : {}),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load 2-step status.' });
    }
  });

  router.post('/security/two-step/sync-cloud', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { idToken, clientSynced, credentialsClientSynced } = req.body || {};
      let tokenToUse: string | null = null;
      let uidToUse: string | null = null;

      if (typeof idToken === 'string' && idToken.trim()) {
        const claims = await deps.verifyFirebaseClaims(idToken.trim());
        if (!claims?.uid || !claims?.email) {
          return res.status(401).json({ error: 'Could not verify your Google confirmation. Please try again.' });
        }
        const emailMatches =
          claims.email.toLowerCase() === String(userRow.email || '').trim().toLowerCase();
        const uidMatches = claims.uid === userId;
        if (!emailMatches && !uidMatches) {
          return res.status(403).json({
            error: 'Please select the same Google account registered to this LiveConnect account.',
          });
        }
        if (claims.signInProvider !== 'google.com' && !claims.emailVerified && !uidMatches) {
          return res.status(403).json({
            error: 'Please confirm using a verified Google account.',
          });
        }
        tokenToUse = idToken.trim();
        uidToUse = claims.uid;
        cacheUserFirebaseToken(userId, tokenToUse, uidToUse);
      } else {
        const fbCreds = resolveRequestFirebaseCredentials(req, userId);
        tokenToUse = fbCreds.token;
        uidToUse = fbCreds.uid;
      }

      if (!tokenToUse || !uidToUse) {
        return res.status(400).json({
          error: 'Google confirmation is required to verify cloud backup.',
          code: 'FIREBASE_TOKEN_REQUIRED',
        });
      }

      await Promise.all([
        restoreTwoStepFromFirestoreIfMissing(
          req,
          userId,
          tokenToUse,
          uidToUse,
          deps.readEnvSetting
        ).catch(() => false),
        restoreCredentialsFromFirestoreIfMissing(
          req,
          userId,
          tokenToUse,
          uidToUse,
          deps.readEnvSetting
        ).catch(() => false),
      ]);

      let firestoreSynced = await syncTwoStepToFirestoreIfPossible(
        req,
        userId,
        tokenToUse,
        uidToUse,
        deps.readEnvSetting
      ).catch(() => false);

      let credentialsSynced = await syncCredentialsToFirestoreIfPossible(
        req,
        userId,
        tokenToUse,
        uidToUse,
        deps.readEnvSetting
      ).catch(() => false);

      if (!firestoreSynced && clientSynced === true) {
        markTwoStepCloudSynced(userId);
        firestoreSynced = true;
      }
      if (!credentialsSynced && credentialsClientSynced === true) {
        markCredentialsCloudSynced(userId);
        credentialsSynced = true;
      }

      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const firestorePayload = !firestoreSynced
        ? buildTwoStepFirestorePayload(userId, uidToUse, deps.readEnvSetting)
        : undefined;
      const credentialsPayload = !credentialsSynced
        ? buildCredentialsFirestorePayload(userId, uidToUse, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        firestoreSynced,
        credentialsSynced,
        ...(firestorePayload ? { firestorePayload } : {}),
        ...(credentialsPayload ? { credentialsPayload } : {}),
        sessionToken: refreshedToken || undefined,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to verify cloud backup.' });
    }
  });

  router.post('/security/two-step/totp-setup', deps.requireAuth, (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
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

  router.post('/security/two-step/enable', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken, method, setupToken, totpCode } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'two_step_on', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to enable 2-step verification.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      if (method !== 'google' && method !== 'email' && method !== 'password' && method !== 'totp') {
        return res.status(400).json({ error: 'Please select a valid 2-step method.' });
      }

      if (method === 'password' && !userRow.password_hash) {
        return res.status(400).json({
          error: 'Set a password in Account > Password before using Password as your second step.',
        });
      }

      if (method === 'google' && !userRow.email) {
        return res.status(400).json({
          error: 'A registered email is required to use Google 2-step verification.',
        });
      }

      if (method === 'email' && (!userRow.email || (!deps.isSmtpConfigured() && !deps.getFirebaseWebApiKey()))) {
        return res.status(400).json({
          error: 'Email verification is unavailable right now.',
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

      const prevSecRow = db
        .prepare('SELECT two_step_enabled FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userId) as { two_step_enabled?: number } | undefined;
      const wasEnabled = Boolean(prevSecRow?.two_step_enabled);

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at, cloud_synced_at)
         VALUES (?, 1, ?, ?, ?, NULL)
         ON CONFLICT(user_id) DO UPDATE SET
           two_step_enabled = 1,
           two_step_method = excluded.two_step_method,
           totp_secret_enc = excluded.totp_secret_enc,
           updated_at = excluded.updated_at,
           cloud_synced_at = NULL`
      ).run(userId, method, storedTotpEnc, nowIso);

      const existingUnusedCount = getUnusedBackupCodesCount(userId);
      const keepExistingCodes = wasEnabled && existingUnusedCount > 0;
      const backupCodes = keepExistingCodes ? [] : generateBackupCodesForUser(userId, deps.readEnvSetting);
      const totalUnusedAfter = keepExistingCodes ? existingUnusedCount : backupCodes.length;
      const deviceInfo = parseDeviceInfoFromRequest(req);
      const methodLabel =
        method === 'google'
          ? 'Google account'
          : method === 'totp'
            ? 'Authenticator app'
            : method === 'password'
              ? 'Password'
              : 'Email verification';

      recordSecurityAlert({
        userId,
        userEmail: userRow.email,
        type: 'two_step_on',
        title: wasEnabled ? '2-step verification updated' : '2-step verification enabled',
        detail: `2-step verification is active using ${methodLabel}.`,
        deviceLabel: deviceInfo.deviceName,
        city: deviceInfo.city,
        readEnv: deps.readEnvSetting,
      });

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const firestoreSynced = await syncTwoStepToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const firestorePayload = !firestoreSynced
        ? buildTwoStepFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        enabled: true,
        method,
        backupCodes,
        changedMethodOnly: keepExistingCodes,
        unusedBackupCodesCount: totalUnusedAfter,
        sessionToken: refreshedToken || undefined,
        firestoreSynced,
        firestorePayload,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to enable 2-step verification.' });
    }
  });

  router.post('/security/two-step/disable', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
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
        `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at, cloud_synced_at)
         VALUES (?, 0, NULL, NULL, ?, NULL)
         ON CONFLICT(user_id) DO UPDATE SET
           two_step_enabled = 0,
           two_step_method = NULL,
           totp_secret_enc = NULL,
           updated_at = excluded.updated_at,
           cloud_synced_at = NULL`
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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const firestoreSynced = await syncTwoStepToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const firestorePayload = !firestoreSynced
        ? buildTwoStepFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        enabled: false,
        sessionToken: refreshedToken || undefined,
        firestoreSynced,
        firestorePayload,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to disable 2-step verification.' });
    }
  });

  router.get('/security/backup-codes', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const restored = await restoreTwoStepFromFirestoreIfMissing(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      if (restored) {
        refreshAndAttachSessionSnapshot(req, res, userId, false);
      }
      const totalRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM backup_codes WHERE user_id = ?')
        .get(userId) as { cnt?: number } | undefined;
      const codes = getUnusedBackupCodesForUser(userId, deps.readEnvSetting);
      return res.json({
        unusedCount: getUnusedBackupCodesCount(userId),
        totalCount: Number(totalRow?.cnt || 0),
        codes,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load backup code status.' });
    }
  });

  router.post('/security/backup-codes/regenerate', deps.requireAuth, async (req, res) => {
    try {
      const userId = (req as any).authUserId as string;
      const userRow = ((req as any).authUserRow as DbUserRow | undefined) || findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'Account not found.' });

      const { stepUpToken } = req.body || {};
      if (!verifyStepUpToken(stepUpToken, userId, 'backup_codes_regen', deps.readEnvSetting)) {
        return res.status(403).json({
          error: 'Identity confirmation is required to regenerate backup codes.',
          code: 'STEP_UP_REQUIRED',
        });
      }

      const backupCodes = generateBackupCodesForUser(userId, deps.readEnvSetting);
      try {
        db.prepare('UPDATE user_security SET updated_at = ?, cloud_synced_at = NULL WHERE user_id = ?').run(
          new Date().toISOString(),
          userId
        );
      } catch {}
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

      const fbCreds = resolveRequestFirebaseCredentials(req, userId);
      const firestoreSynced = await syncTwoStepToFirestoreIfPossible(
        req,
        userId,
        fbCreds.token,
        fbCreds.uid,
        deps.readEnvSetting
      );
      const refreshedToken = refreshAndAttachSessionSnapshot(req, res, userId, true);
      const firestorePayload = !firestoreSynced
        ? buildTwoStepFirestorePayload(userId, fbCreds.uid || userId, deps.readEnvSetting)
        : undefined;

      return res.json({
        success: true,
        backupCodes,
        sessionToken: refreshedToken || undefined,
        firestoreSynced,
        firestorePayload,
      });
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

      if (deps.isSmtpConfigured() && !deps.isDailySmtpOtpExhausted()) {
        const sendRes = await deps.sendOtpCodeForPurpose(
          userRow.email,
          'two_step',
          '2-Step Verification Code',
          'Enter this 6-digit security code to finish signing in to your LiveConnect account.'
        );

        if (sendRes.ok) {
          return res.json({
            success: true,
            mode: 'otp',
            alreadyActive: Boolean(sendRes.alreadyActive),
            remainingSeconds: sendRes.remainingSeconds || 600,
          });
        }

        if (sendRes.unavailableReason === 'cooldown') {
          return res.status(429).json({
            error: `Please wait ${sendRes.retryAfterSeconds || 60}s before requesting another code.`,
            retryAfterSeconds: sendRes.retryAfterSeconds,
          });
        }

        if (
          sendRes.unavailableReason !== 'quota_exceeded' &&
          sendRes.unavailableReason !== 'smtp_unconfigured'
        ) {
          return res.status(503).json({
            error: 'Email codes are unavailable right now. You can use a backup code instead.',
          });
        }
      }

      const linkRes = await dispatchEmailLinkChallenge({
        req,
        userId: userRow.id,
        email: userRow.email,
        purpose: 'login_two_step',
        landingPath: '/api/auth/two-step/link-landing',
        readEnv: deps.readEnvSetting,
        firebaseWebApiKey: deps.getFirebaseWebApiKey(),
      });

      if (!linkRes.ok) {
        return res.status(linkRes.status || 503).json({
          error: linkRes.message || 'Email verification link is unavailable right now. Use a backup code instead.',
          retryAfterSeconds: linkRes.retryAfterSeconds,
        });
      }

      return res.json({
        success: true,
        mode: 'verification_link',
        linkSent: true,
        alreadyActive: Boolean(linkRes.alreadyActive),
        linkChallengeId: linkRes.challengeId,
        cooldownSeconds: linkRes.cooldownSeconds || 60,
        emailHint: linkRes.emailHint,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Could not resend verification.' });
    }
  });

  router.post('/auth/two-step/verify-google', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `2step:${clientIp}`, 25, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many verification attempts. Please try again later.' });
      }

      const { challengeToken, idToken } = req.body || {};
      const parsed = verifyTwoStepChallengeToken(challengeToken, deps.readEnvSetting);
      if (!parsed || parsed.method !== 'google') {
        return res.status(401).json({ error: 'Your 2-step verification session expired. Please log in again.' });
      }

      if (!idToken || typeof idToken !== 'string') {
        return res.status(400).json({ error: 'Google confirmation token is required.' });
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

      const claims = await deps.verifyFirebaseClaims(idToken);
      if (!claims || !claims.email) {
        return res.status(401).json({ error: 'Could not verify your Google confirmation. Please try again.' });
      }

      const nowSec = Math.floor(nowMs / 1000);
      const authTimeSec = claims.authTime || claims.iat || 0;
      if (!authTimeSec || nowSec - authTimeSec > 300) {
        return res.status(401).json({
          error: 'Your Google sign-in confirmation expired. Please tap Continue with Google again.',
        });
      }

      const emailMatches =
        claims.email.toLowerCase() === String(userRow.email || '').trim().toLowerCase();
      const providerMatches = claims.signInProvider === 'google.com';

      if (!emailMatches || !providerMatches) {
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
        return res.status(403).json({
          error: !emailMatches
            ? 'Please select the same Google account registered to this LiveConnect account.'
            : 'Please confirm using Google sign-in.',
        });
      }

      db.prepare('UPDATE users SET two_step_failed_attempts = 0, two_step_locked_until = NULL WHERE id = ?').run(
        userRow.id
      );

      cacheUserFirebaseToken(userRow.id, idToken, claims.uid);
      await Promise.all([
        restoreTwoStepFromFirestoreIfMissing(
          req,
          userRow.id,
          idToken,
          claims.uid,
          deps.readEnvSetting
        ).catch(() => false),
        restoreCredentialsFromFirestoreIfMissing(
          req,
          userRow.id,
          idToken,
          claims.uid,
          deps.readEnvSetting
        ).catch(() => false),
      ]);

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
      return res.status(500).json({ error: err?.message || 'Google 2-step verification failed.' });
    }
  });

  router.get('/auth/two-step/link-landing', async (req, res) => {
    if (req.method === 'HEAD') {
      return res.status(200).end();
    }
    const prefetchHeader = String(req.headers.purpose || req.headers['sec-purpose'] || '').toLowerCase();
    if (prefetchHeader.includes('prefetch')) {
      return res.status(200).end();
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');

    try {
      const challengeId = String(req.query?.c || '').trim();
      const linkSecret = String(req.query?.s || '').trim();
      const oobCode = String(req.query?.oobCode || '').trim();

      if (!challengeId || !linkSecret) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Sign-In Link',
            message: 'This verification link is incomplete. Please request a fresh link inside LiveConnect.',
          })
        );
      }

      const row = db
        .prepare("SELECT * FROM step_up_link_challenges WHERE id = ? AND purpose = 'login_two_step' LIMIT 1")
        .get(challengeId) as any;

      if (!row) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired or Used',
            message: 'This login link is no longer active. Please request a new link on the sign-in screen.',
          })
        );
      }

      const expectedHash = hashStepUpLinkSecret(challengeId, linkSecret, deps.readEnvSetting);
      if (!timingSafeEqualStr(String(row.secret_hash || ''), expectedHash)) {
        return res.status(403).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Sign-In Link',
            message: 'This verification link could not be validated.',
          })
        );
      }

      if (Number(row.verified) === 1) {
        return res.status(200).send(
          renderEmailLinkLandingHtml({
            ok: true,
            title: 'Already Confirmed',
            message: 'Your sign-in has already been verified.',
            detail: 'Switch back to LiveConnect to finish logging in.',
          })
        );
      }

      const expiresMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        db.prepare('DELETE FROM step_up_link_challenges WHERE id = ?').run(row.id);
        return res.status(410).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired',
            message: 'This login verification link expired after 10 minutes. Request a new one in LiveConnect.',
          })
        );
      }

      if (!oobCode) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Invalid Sign-In Link',
            message: 'Missing verification code. Please open the full link directly from your email.',
          })
        );
      }

      const fbApiKey = deps.getFirebaseWebApiKey();
      if (!fbApiKey) {
        return res.status(503).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Verification Unavailable',
            message: 'Email link verification is temporarily unavailable. Use a backup code inside LiveConnect.',
          })
        );
      }

      const verifyRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithEmailLink?key=${encodeURIComponent(fbApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: row.email,
            oobCode,
          }),
        }
      );
      const verifyData = (await verifyRes.json().catch(() => ({}))) as any;

      if (
        !verifyRes.ok ||
        String(verifyData?.email || '').trim().toLowerCase() !== String(row.email).trim().toLowerCase()
      ) {
        return res.status(400).send(
          renderEmailLinkLandingHtml({
            ok: false,
            title: 'Link Expired or Already Used',
            message: 'This email sign-in link is invalid or already used. Please request a fresh link inside LiveConnect.',
          })
        );
      }

      db.prepare('UPDATE step_up_link_challenges SET verified = 1, verified_at = ? WHERE id = ? AND verified = 0').run(
        new Date().toISOString(),
        row.id
      );

      return res.status(200).send(
        renderEmailLinkLandingHtml({
          ok: true,
          title: 'Login Confirmed',
          message: 'Your email verification succeeded for LiveConnect.',
          detail: 'You can return to the LiveConnect app or tab — your account will log in automatically.',
        })
      );
    } catch {
      return res.status(500).send(
        renderEmailLinkLandingHtml({
          ok: false,
          title: 'Something Went Wrong',
          message: 'Could not complete verification right now. Please try again inside LiveConnect.',
        })
      );
    }
  });

  router.post('/auth/two-step/link/resend', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `2step-link-resend:${clientIp}`, 15, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many link requests. Please wait a minute and try again.' });
      }

      const { challengeToken } = req.body || {};
      const parsed = verifyTwoStepChallengeToken(challengeToken, deps.readEnvSetting);
      if (!parsed || parsed.method !== 'email') {
        return res.status(401).json({ error: 'Your 2-step verification session expired. Please log in again.' });
      }

      const userRow = findUserById(parsed.userId);
      if (!userRow?.email) {
        return res.status(400).json({ error: 'Account email not found.' });
      }

      if (userRow.two_step_locked_until) {
        const lockMs = Date.parse(userRow.two_step_locked_until);
        if (Number.isFinite(lockMs) && lockMs > Date.now()) {
          const mins = Math.max(1, Math.ceil((lockMs - Date.now()) / 60000));
          return res.status(429).json({
            error: `Too many wrong 2-step attempts. Please wait ${mins} minute${mins === 1 ? '' : 's'} before trying again.`,
          });
        }
      }

      const linkRes = await dispatchEmailLinkChallenge({
        req,
        userId: userRow.id,
        email: userRow.email,
        purpose: 'login_two_step',
        landingPath: '/api/auth/two-step/link-landing',
        readEnv: deps.readEnvSetting,
        firebaseWebApiKey: deps.getFirebaseWebApiKey(),
        forceNew: true,
      });

      if (!linkRes.ok) {
        return res.status(linkRes.status || 400).json({
          success: false,
          error: linkRes.message || 'Could not resend verification link.',
          retryAfterSeconds: linkRes.retryAfterSeconds,
        });
      }

      return res.json({
        success: true,
        mode: 'verification_link',
        linkSent: true,
        linkChallengeId: linkRes.challengeId,
        cooldownSeconds: linkRes.cooldownSeconds || 60,
        emailHint: linkRes.emailHint,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to resend verification link.' });
    }
  });

  router.post('/auth/two-step/link/status', async (req, res) => {
    try {
      const clientIp = deps.getClientIp(req);
      if (!deps.checkSlidingRateLimit(deps.authRateMap, `2step-link-poll:${clientIp}`, 300, 15 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many status checks. Please wait a moment and try again.' });
      }

      const { challengeToken, challengeId } = req.body || {};
      const parsed = verifyTwoStepChallengeToken(challengeToken, deps.readEnvSetting);
      if (!parsed || parsed.method !== 'email') {
        return res.status(401).json({ error: 'Your 2-step verification session expired. Please log in again.' });
      }

      const cleanChallengeId = String(challengeId || '').trim();
      if (!cleanChallengeId) {
        return res.status(400).json({ error: 'challengeId is required.' });
      }

      const row = db
        .prepare("SELECT * FROM step_up_link_challenges WHERE id = ? AND user_id = ? AND purpose = 'login_two_step' LIMIT 1")
        .get(cleanChallengeId, parsed.userId) as any;

      if (!row) {
        return res.json({ verified: false, expired: true });
      }

      const expiresMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        db.prepare('DELETE FROM step_up_link_challenges WHERE id = ?').run(row.id);
        return res.json({ verified: false, expired: true });
      }

      if (Number(row.verified) !== 1) {
        return res.json({ verified: false, expired: false });
      }

      const delInfo = db
        .prepare('DELETE FROM step_up_link_challenges WHERE id = ? AND verified = 1')
        .run(row.id);
      if (Number(delInfo?.changes || 0) !== 1) {
        return res.json({ verified: false, expired: true });
      }

      let userRow = await deps.resolveLiveUserRow(parsed.userId, deps.syncProfileCacheAfterModeration);
      userRow = userRow || findUserById(parsed.userId);
      if (!userRow) {
        return res.status(404).json({ error: 'Account not found.' });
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
      return res.status(issued.status).json({ verified: true, ...issued.body });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to check verification link status.' });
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
        verified = Boolean(userRow.password_hash && verifyPassword(submitted, userRow.password_hash));
        if (!verified && !userRow.password_hash && userRow.email) {
          const fbKey = deps.getFirebaseWebApiKey();
          if (fbKey) {
            try {
              const fbRes = await fetch(
                `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(fbKey)}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    email: userRow.email,
                    password: submitted,
                    returnSecureToken: false,
                  }),
                }
              );
              if (fbRes.ok) {
                verified = true;
                db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
                  hashPassword(submitted),
                  new Date().toISOString(),
                  userRow.id
                );
              }
            } catch {}
          }
        }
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
      } else if (parsed.method === 'google') {
        return res.status(400).json({
          error: 'Please confirm using Continue with Google or enter a backup code.',
        });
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

      const deletedLocally = isAccountDeleted(claims.uid);
      const deletedTombstone = deletedLocally
        ? { userId: claims.uid }
        : await fsRestGetDoc(bearer, `deleted_accounts/${claims.uid}`).catch(() => null);
      if (deletedTombstone) {
        recordDeletedAccountTombstone({
          userId: claims.uid,
          email: claims.email || null,
          deletedBy: String((deletedTombstone as any).deletedBy || claims.uid),
          reason: (deletedTombstone as any).reason || 'Account permanently deleted',
          deletedAt: (deletedTombstone as any).deletedAt || new Date().toISOString(),
        });
        try {
          deleteAccountCompletely(claims.uid, false);
        } catch {}
        return res.status(403).json({
          error: 'This account has been permanently deleted.',
          code: 'ACCOUNT_DELETED',
        });
      }

      let isBrandNewUser = false;
      let userRow = await deps.resolveLiveUserRow(claims.uid, deps.syncProfileCacheAfterModeration);
      userRow = userRow || findUserById(claims.uid);
      if (!userRow) {
        const hadByEmail = Boolean(
          claims.email &&
            db
              .prepare('SELECT 1 FROM users WHERE lower(email) = lower(?) LIMIT 1')
              .get(claims.email.trim().toLowerCase())
        );
        userRow = deps.ensureFirebaseUserRowSynced(claims);
        if (userRow && userRow.id !== claims.uid) {
          userRow = (await deps.resolveLiveUserRow(userRow.id, deps.syncProfileCacheAfterModeration)) || userRow;
        }
        isBrandNewUser = Boolean(userRow && !hadByEmail);
      }
      if (!userRow) {
        return res.json({ success: true, needsOnboarding: true });
      }

      cacheUserFirebaseToken(userRow.id, bearer, claims.uid);

      const [restoredTwoStep, restoredCreds] = await Promise.all([
        restoreTwoStepFromFirestoreIfMissing(
          req,
          userRow.id,
          bearer,
          claims.uid,
          deps.readEnvSetting
        ),
        restoreCredentialsFromFirestoreIfMissing(
          req,
          userRow.id,
          bearer,
          claims.uid,
          deps.readEnvSetting
        ),
      ]);
      if (restoredTwoStep || restoredCreds) {
        isBrandNewUser = false;
      }

      const interactiveLogin = Boolean(req.body?.interactiveLogin);
      const existingSessTok =
        typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'].trim() : '';

      const hydratedProfile = await deps
        .hydrateFirebaseProfileFromFirestore(bearer, userRow.id, claims.uid, existingSessTok || null)
        .catch(() => null);
      if (hydratedProfile) {
        isBrandNewUser = false;
      }

      // If hydrateFirebaseProfileFromFirestore restored user_security or credentials from lcs1. token AFTER the initial check,
      // make sure Firestore users/{uid}/security/{two_step,credentials} are verified and backfilled before returning.
      const postHydrateSec = db
        .prepare('SELECT two_step_enabled FROM user_security WHERE user_id = ? LIMIT 1')
        .get(userRow.id) as { two_step_enabled?: number } | undefined;
      if (postHydrateSec?.two_step_enabled && !hasRecentTwoStepCloudVerification(userRow.id)) {
        await restoreTwoStepFromFirestoreIfMissing(
          req,
          userRow.id,
          bearer,
          claims.uid,
          deps.readEnvSetting
        ).catch(() => false);
      }
      const postHydrateUser = db
        .prepare('SELECT password_hash FROM users WHERE id = ? LIMIT 1')
        .get(userRow.id) as { password_hash?: string | null } | undefined;
      const postHydratePk = db
        .prepare('SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?')
        .get(userRow.id) as { cnt?: number } | undefined;
      if (
        (postHydrateUser?.password_hash || Number(postHydratePk?.cnt || 0) > 0) &&
        !hasRecentCredentialsCloudVerification(userRow.id)
      ) {
        await restoreCredentialsFromFirestoreIfMissing(
          req,
          userRow.id,
          bearer,
          claims.uid,
          deps.readEnvSetting
        ).catch(() => false);
      }

      let upgradedLegacyToken = false;
      const fbAuthTimeMs = claims.authTime ? claims.authTime * 1000 : undefined;
      const fbIssuedMs = fbAuthTimeMs || (claims.iat ? claims.iat * 1000 : undefined);

      if (existingSessTok) {
        if (
          !interactiveLogin &&
          isSessionTokenRevoked(
            existingSessTok,
            userRow.id,
            fbIssuedMs,
            fbAuthTimeMs
          )
        ) {
          return res.status(401).json({
            error: 'Your session has ended. Please sign in again.',
            code: 'FORCE_LOGOUT',
          });
        }

        const existingRow = db
          .prepare('SELECT token, user_id, expires_at FROM sessions WHERE token = ? AND user_id = ? AND expires_at > ? LIMIT 1')
          .get(existingSessTok, userRow.id, new Date().toISOString()) as
          | { token: string; user_id: string; expires_at: string }
          | undefined;

        if (!interactiveLogin && existingRow && existingSessTok.startsWith('lcs1.')) {
          const refreshedToken =
            refreshSessionTokenForUserProfile(existingRow.token, userRow.id, {
              deviceId: deps.getRequestDeviceId(req),
            }) || existingRow.token;
          return res.json({
            success: true,
            alreadyActive: refreshedToken === existingRow.token,
            session: {
              access_token: refreshedToken,
              expires_at: existingRow.expires_at,
              user_id: userRow.id,
            },
          });
        }

        if (existingRow && !existingSessTok.startsWith('lcs1.')) {
          // Silently replace legacy pre-update opaque lc_ session with a durable lcs1. token
          db.prepare('DELETE FROM sessions WHERE token = ? AND user_id = ?').run(existingSessTok, userRow.id);
          upgradedLegacyToken = true;
        } else if (!existingRow && !interactiveLogin) {
          upgradedLegacyToken = true;
        }
      }

      const isGoogleProvider = claims.signInProvider === 'google.com';
      if (isGoogleProvider && !userRow.email_confirmed) {
        try {
          db.prepare('UPDATE users SET email_confirmed = 1 WHERE id = ?').run(userRow.id);
          userRow = { ...userRow, email_confirmed: 1 };
        } catch {}
      }

      const issued = await deps.issueLoginSessionPayload(req, userRow, {
        // 2-step applies only to email logins; Google sign-in/signup skips both email verification and 2-step
        skipTwoStep: !interactiveLogin || isBrandNewUser || isGoogleProvider,
        isNewSignup: isBrandNewUser,
        suppressNewDeviceAlert: !interactiveLogin || upgradedLegacyToken,
      });
      return res.status(issued.status).json(issued.body);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to register Firebase session.' });
    }
  });

  return router;
}
