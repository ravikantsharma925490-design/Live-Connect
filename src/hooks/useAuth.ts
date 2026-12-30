import { useState, useEffect, useCallback, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithRedirect,
  getRedirectResult,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile as updateFirebaseProfile,
  deleteUser,
  signOut as firebaseSignOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import {
  isGoogleCancelError,
  isNativeAndroidGoogleAuth,
  signInWithGoogleAuto,
  signOutNativeGoogle,
} from '@/src/lib/googleAuthClient';
import {
  AccountStatus,
  AuthSession,
  AuthUser,
  Profile,
  SavedLoginHint,
  SelfProfileMeta,
  TwoStepChallengePayload,
} from '@/src/types';
import {
  auth,
  db,
  googleProvider,
  isFirebaseSessionActive,
  testConnection,
} from '@/src/lib/firebase/client';
import {
  fetchPublicProfileFs,
  fetchPrivateUserInfoFs,
  checkUsernameAvailabilityFs,
  checkPhoneClaimAvailabilityFs,
  suggestUniqueUsernameFs,
  createOnboardingUserDocsFs,
  updateUserProfileDocsFs,
  claimAndSavePrivatePhoneAgeFs,
} from '@/src/lib/firebase/services';
import {
  fetchSelfProfileMeta,
  preparePhoneForSaveApi,
  completeRequiredProfileApi,
  updatePrivatePhoneAgeApi,
  updateProfilePrivacySettingsApi,
  syncIpLocationApi,
} from '@/src/lib/friendsApi';
import { restGetDocument } from '@/src/lib/firebase/restFallback';
import { getClientDeviceId } from '@/src/lib/deviceId';
import { validateTextAgainstBannedWords } from '@/src/lib/bannedWordsCheck';
import { fetchMyBubbleStyle, saveMyBubbleStyle, setCachedBubbleStyle } from '@/src/lib/bubbleStyleApi';
import { DEFAULT_BUBBLE_ID } from '@/src/lib/chatBubbles';
import {
  authenticatePasskeyClient,
  getCachedDeviceLabel,
  getClientPlatform,
  getPasskeyVaultToken,
} from '@/src/lib/passkeyClient';
import {
  clearSavedLoginHint,
  getSavedLoginHint,
  isSaveLoginInfoEnabled,
  lookupKnownEmailForUsername,
  recordKnownAccountEmail,
  saveLoginHint,
} from '@/src/lib/saveLoginInfo';
import { syncRefreshedSessionToken } from '@/src/lib/authHeader';
import {
  checkTwoStepLinkStatusApi,
  finishPasskeyLoginApi,
  issueFirebaseSessionApi,
  resendTwoStepLinkApi,
  resendTwoStepOtpApi,
  startPasskeyLoginApi,
  verifyTwoStepChallengeApi,
  verifyTwoStepGoogleApi,
} from '@/src/lib/securityApi';
import { clearAccountSecurityCache } from '@/src/components/settings/AccountSecuritySubViews';

export const SESSION_STORAGE_KEY = 'liveconnect_session_token';
export const APPEAL_TOKEN_STORAGE_KEY = 'liveconnect_appeal_token';

export interface SuspensionInfo {
  status: Extract<AccountStatus, 'suspended' | 'disabled'> | string;
  banReason: string | null;
  ruleBroken: string | null;
  ruleLabel: string | null;
  banUntil: string | null;
  scheduledDeletionAt: string | null;
  strikeCount: number;
  appealToken: string | null;
  userId?: string;
  email?: string;
}

function getStoredToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredToken(token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      localStorage.setItem(SESSION_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {}
}

function getStoredAppealToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(APPEAL_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredAppealToken(token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      localStorage.setItem(APPEAL_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(APPEAL_TOKEN_STORAGE_KEY);
    }
  } catch {}
}

function buildAuthHeaders(
  token?: string | null,
  extra?: Record<string, string>,
  omitSessionToken = false
): Record<string, string> {
  const storedSessionTok = omitSessionToken ? '' : getStoredToken();
  return {
    'x-device-id': getClientDeviceId(),
    'x-device-name': getCachedDeviceLabel(),
    'x-device-platform': getClientPlatform(),
    ...(storedSessionTok ? { 'x-session-token': storedSessionTok } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extra || {}),
  };
}

function promiseWithTimeout<T>(promise: Promise<T>, timeoutMs: number, message = 'Request timed out'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(message) as Error & { code?: string };
      err.code = 'deadline-exceeded';
      reject(err);
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(input, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error('Server request timed out. Please check your connection and try again.') as Error & {
        code?: string;
      };
      timeoutErr.code = 'deadline-exceeded';
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Helper: check if a username is available (Firestore when Firebase-signed-in, SQLite API otherwise)
export async function checkUsernameAvailability(
  username: string,
  excludeUserId?: string
): Promise<{
  available: boolean;
  message?: string;
}> {
  const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!cleanUsername || cleanUsername.length < 3) {
    return {
      available: false,
      message: 'Username must be at least 3 characters (letters, numbers, underscores only).',
    };
  }

  if (auth.currentUser) {
    try {
      return await promiseWithTimeout(
        checkUsernameAvailabilityFs(cleanUsername, excludeUserId || auth.currentUser.uid),
        5000
      );
    } catch {
      // Fall through safely to server check
    }
  }

  try {
    const res = await fetchWithTimeout(
      '/api/auth/check-username',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanUsername,
          excludeUserId,
        }),
      },
      6000
    );
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.available === 'boolean') {
        return {
          available: data.available,
          message: data.message,
        };
      }
    }
  } catch {
    // ignore
  }

  return { available: true };
}

// Helper: generate a guaranteed unique username suggestion
export async function generateUniqueUsernameSuggestion(baseHint?: string): Promise<string> {
  const cleanBase = (baseHint || 'user')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .substring(0, 10);
  const base = cleanBase.length >= 3 ? cleanBase : 'user';

  if (auth.currentUser) {
    try {
      return await suggestUniqueUsernameFs(base);
    } catch {
      // Fall through safely
    }
  }

  try {
    const res = await fetch('/api/auth/suggest-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseHint: base }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.username) return data.username;
    }
  } catch {
    // ignore
  }

  return `${base}_${Math.floor(1000 + Math.random() * 9000)}`;
}

function loadCachedUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('liveconnect_cached_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function loadCachedProfile(): Profile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('liveconnect_cached_profile');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function mapFirebaseUserToAuthUser(
  fbUser: FirebaseUser,
  privEmail?: string | null,
  privPhone?: string | null
): AuthUser {
  return {
    id: fbUser.uid,
    email: fbUser.email || privEmail || undefined,
    phone: fbUser.phoneNumber || privPhone || undefined,
    email_confirmed: fbUser.emailVerified,
    user_metadata: {
      full_name: fbUser.displayName || '',
      name: fbUser.displayName || '',
      display_name: fbUser.displayName || '',
      avatar_url: fbUser.photoURL || '',
      picture: fbUser.photoURL || '',
    },
    created_at: fbUser.metadata?.creationTime || new Date().toISOString(),
  };
}

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(loadCachedUser);
  const [profile, setProfile] = useState<Profile | null>(loadCachedProfile);
  const [session, setSession] = useState<AuthSession | null>(() => {
    const tok = getStoredToken();
    const u = loadCachedUser();
    return tok && u ? { access_token: tok } : null;
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [onboardingUser, setOnboardingUser] = useState<AuthUser | null>(null);
  const [needsEmailLinkVerification, setNeedsEmailLinkVerification] = useState(false);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [initialLinkSendError, setInitialLinkSendError] = useState<string | null>(null);
  const [profileCheckPending, setProfileCheckPending] = useState(false);
  const [bannedUntilDate, setBannedUntilDate] = useState<string | null>(null);
  const [suspensionInfo, setSuspensionInfo] = useState<SuspensionInfo | null>(null);
  const [restoredNoticePending, setRestoredNoticePending] = useState(false);
  const [selfMeta, setSelfMeta] = useState<SelfProfileMeta | null>(null);
  const [selfMetaLoading, setSelfMetaLoading] = useState(false);
  const [twoStepChallenge, setTwoStepChallenge] = useState<TwoStepChallengePayload | null>(null);
  const [savedLoginHint, setSavedLoginHint] = useState<SavedLoginHint | null>(() => getSavedLoginHint());
  const profileRef = useRef<Profile | null>(profile);
  const suspensionInfoRef = useRef<SuspensionInfo | null>(suspensionInfo);
  const ipSyncedUserRef = useRef<string | null>(null);
  const signupInProgressRef = useRef<boolean>(false);
  const interactiveLoginRef = useRef<boolean>(false);
  suspensionInfoRef.current = suspensionInfo;

  const updateProfileState = useCallback((newProf: Profile | null) => {
    profileRef.current = newProf;
    setProfile(newProf);
    if (typeof window !== 'undefined') {
      try {
        if (newProf) {
          localStorage.setItem('liveconnect_cached_profile', JSON.stringify(newProf));
        } else {
          localStorage.removeItem('liveconnect_cached_profile');
        }
      } catch {}
    }
  }, []);

  const updateUserState = useCallback((newUser: AuthUser | null) => {
    setUser(newUser);
    if (typeof window !== 'undefined') {
      try {
        if (newUser) {
          localStorage.setItem('liveconnect_cached_user', JSON.stringify(newUser));
        } else {
          localStorage.removeItem('liveconnect_cached_user');
        }
      } catch {}
    }
  }, []);

  const clearAuthState = useCallback(
    (preserveAppeal = false) => {
      setStoredToken(null);
      if (!preserveAppeal) {
        setStoredAppealToken(null);
        setSuspensionInfo(null);
      }
      setSession(null);
      updateUserState(null);
      updateProfileState(null);
      setNeedsOnboarding(false);
      setOnboardingUser(null);
      setNeedsEmailLinkVerification(false);
      setPendingVerificationEmail(null);
      setInitialLinkSendError(null);
      setSelfMeta(null);
      setSelfMetaLoading(false);
      ipSyncedUserRef.current = null;
      clearAccountSecurityCache();
      if (typeof window !== 'undefined') {
        try {
          const keysToRemove: string[] = [];
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k && k.startsWith('lc_sec_state_')) keysToRemove.push(k);
          }
          for (const k of keysToRemove) sessionStorage.removeItem(k);
        } catch {}
      }
    },
    [updateProfileState, updateUserState]
  );

  const dismissSavedLoginHint = useCallback(() => {
    clearSavedLoginHint();
    setSavedLoginHint(null);
  }, []);

  const persistLoginHintIfAllowed = useCallback(
    (u: AuthUser | null | undefined, p: Profile | null | undefined, provider: 'google' | 'password') => {
      if (!isSaveLoginInfoEnabled()) {
        clearSavedLoginHint();
        setSavedLoginHint(null);
        return;
      }
      if (!u?.id) return;
      saveLoginHint({
        userId: u.id,
        displayName:
          p?.display_name ||
          u.user_metadata?.display_name ||
          u.user_metadata?.full_name ||
          p?.username ||
          u.email ||
          'LiveConnect User',
        username: p?.username || u.user_metadata?.username || null,
        email: u.email || p?.email || null,
        avatarUrl: p?.avatar_url || u.user_metadata?.avatar_url || u.user_metadata?.picture || null,
        provider,
      });
      recordKnownAccountEmail(p?.username || u.user_metadata?.username, u.email || p?.email);
      setSavedLoginHint(getSavedLoginHint());
    },
    []
  );

  const loadSelfMetaAndSyncLocation = useCallback(
    async (
      userId: string,
      token?: string | null,
      privInfoOverride?: {
        email?: string | null;
        phoneNumber?: string | null;
        phoneHash?: string | null;
        age?: number | null;
      } | null,
      publicProfOverride?: Profile | null
    ) => {
      if (!userId) return;
      setSelfMetaLoading(true);
      try {
        const headers = buildAuthHeaders(token);
        const res = await fetchSelfProfileMeta(headers);
        const activePriv =
          privInfoOverride !== undefined
            ? privInfoOverride
            : isFirebaseSessionActive(userId)
            ? await fetchPrivateUserInfoFs(userId).catch(() => null)
            : null;
        const activePub = publicProfOverride || profileRef.current;

        if (
          activePub &&
          res &&
          (!res.profile ||
            (activePub.username && res.profile.username !== activePub.username) ||
            (activePub.display_name && res.profile.display_name !== activePub.display_name) ||
            ((activePub.bio || '') !== (res.profile.bio || '')) ||
            ((activePub.avatar_url || '') !== (res.profile.avatar_url || '')))
        ) {
          void fetch('/api/auth/update-profile', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify({
              updates: {
                username: activePub.username,
                display_name: activePub.display_name,
                avatar_url: activePub.avatar_url,
                bio: activePub.bio,
                gender: activePub.gender,
                country: activePub.country,
                is_private: true,
              },
            }),
          })
            .then(async (upRes) => {
              const upData = await upRes.json().catch(() => null);
              syncRefreshedSessionToken(upRes, upData?.sessionToken);
            })
            .catch(() => {});
        }

        let effectiveMeta: SelfProfileMeta | null = res?.selfMeta || null;

        // Auto-restore SQLite from Firestore if Render restarted and wiped ephemeral SQLite
        if (
          effectiveMeta &&
          !effectiveMeta.profileCompleted &&
          activePriv?.phoneNumber &&
          Number(activePriv?.age) >= 18
        ) {
          const restored = await completeRequiredProfileApi({
            phoneNumber: activePriv.phoneNumber,
            countryDialCode: '',
            age: Number(activePriv.age),
            ageConfirmed: true,
            displayName: activePub?.display_name,
            username: activePub?.username,
            avatarUrl: activePub?.avatar_url,
            gender: activePub?.gender,
            country: activePub?.country,
            isPrivate: true,
          }).catch(() => null);

          if (restored?.success && restored.selfMeta) {
            effectiveMeta = restored.selfMeta;
            if (isFirebaseSessionActive(userId) && !activePriv.phoneHash && restored.phoneHash) {
              void claimAndSavePrivatePhoneAgeFs(userId, {
                phoneNumber: restored.phoneNumber || activePriv.phoneNumber,
                phoneHash: restored.phoneHash,
                age: Number(activePriv.age),
                email: activePriv.email || activePub?.email || null,
              }).catch(() => {});
            }
          }
        }

        // Backfill Firestore private/info & phone_claims if SQLite already has phone+age
        if (
          effectiveMeta?.profileCompleted &&
          effectiveMeta.phoneNumber &&
          Number(effectiveMeta.age) >= 18 &&
          isFirebaseSessionActive(userId) &&
          (!activePriv?.phoneNumber || !activePriv?.age || !activePriv?.phoneHash)
        ) {
          void claimAndSavePrivatePhoneAgeFs(userId, {
            phoneNumber: effectiveMeta.phoneNumber,
            phoneHash: effectiveMeta.phoneHash,
            age: Number(effectiveMeta.age),
            email: activePriv?.email || activePub?.email || null,
          }).catch(() => {});
        }

        if (!effectiveMeta && activePriv?.phoneNumber && Number(activePriv?.age) >= 18) {
          effectiveMeta = {
            hasProfileRow: true,
            profileCompleted: true,
            hasPhoneNumber: true,
            phoneNumber: activePriv.phoneNumber,
            phoneHash: activePriv.phoneHash ?? null,
            maskedPhone: null,
            age: Number(activePriv.age),
            isPrivate: true,
            findFriendsEnabled: Boolean(activePub?.find_friends_enabled ?? true),
            useMyLocation: Boolean(activePub?.use_my_location ?? true),
          };
        }

        if (effectiveMeta) {
          const isFbActive = isFirebaseSessionActive(userId);
          // Accounts are permanently private across both Firestore and SQLite
          const authoritativePrivate = true;

          const reconciledMeta =
            effectiveMeta.isPrivate !== true
              ? { ...effectiveMeta, isPrivate: authoritativePrivate }
              : effectiveMeta;

          setSelfMeta(reconciledMeta);
          if (profileRef.current && profileRef.current.id === userId) {
            updateProfileState({
              ...profileRef.current,
              phone_number: reconciledMeta.phoneNumber ?? profileRef.current.phone_number ?? null,
              is_private: authoritativePrivate,
              find_friends_enabled: reconciledMeta.findFriendsEnabled,
              use_my_location: reconciledMeta.useMyLocation,
            });
          }

          if (isFbActive && activePub) {
            // Ensure legacy Firestore docs that lack isPrivate: true are upgraded permanently
            void getDoc(doc(db, 'public_profiles', userId))
              .then((snap) => {
                if (snap.exists() && snap.data()?.isPrivate !== true) {
                  void updateUserProfileDocsFs(userId, activePub, { is_private: true }).catch(() => {});
                }
              })
              .catch(() => {});
            if (!effectiveMeta.isPrivate) {
              void updateProfilePrivacySettingsApi({
                isPrivate: true,
              }).catch(() => {});
            }
          }
          if (
            effectiveMeta.profileCompleted &&
            effectiveMeta.useMyLocation &&
            ipSyncedUserRef.current !== userId
          ) {
            ipSyncedUserRef.current = userId;
            void syncIpLocationApi(headers);
          }
        }
        const serverBubbleId = await fetchMyBubbleStyle(
          userId,
          token,
          profileRef.current?.bubble_style
        );
        if (profileRef.current && profileRef.current.id === userId && profileRef.current.bubble_style !== serverBubbleId) {
          updateProfileState({
            ...profileRef.current,
            bubble_style: serverBubbleId,
          });
        }
      } catch {
        // Non-fatal
      } finally {
        setSelfMetaLoading(false);
      }
    },
    [updateProfileState]
  );

  const enterSuspensionState = useCallback(
    (payload: {
      accountStatus?: string;
      status?: string;
      banReason?: string | null;
      ruleBroken?: string | null;
      ruleLabel?: string | null;
      banUntil?: string | null;
      bannedUntil?: string | null;
      scheduledDeletionAt?: string | null;
      strikeCount?: number;
      appealSession?: AuthSession | null;
      appealToken?: string | null;
      user?: AuthUser | null;
    }) => {
      const nextAppealToken =
        payload.appealSession?.access_token || payload.appealToken || getStoredAppealToken() || null;
      if (nextAppealToken) {
        setStoredAppealToken(nextAppealToken);
      }
      clearAuthState(true);
      const until = payload.banUntil || payload.bannedUntil || null;
      setBannedUntilDate(until);
      setSuspensionInfo({
        status: payload.accountStatus || payload.status || 'suspended',
        banReason: payload.banReason || 'Violation of LiveConnect Community Guidelines',
        ruleBroken: payload.ruleBroken || 'community_guidelines',
        ruleLabel: payload.ruleLabel || 'Community Guidelines',
        banUntil: until,
        scheduledDeletionAt: payload.scheduledDeletionAt || null,
        strikeCount: Number(payload.strikeCount || 0),
        appealToken: nextAppealToken,
        userId: payload.user?.id,
        email: payload.user?.email,
      });
    },
    [clearAuthState]
  );

  const applyServerAuthPayload = useCallback(
    (data: {
      session?: AuthSession | null;
      user?: AuthUser | null;
      profile?: Profile | null;
      needsOnboarding?: boolean;
      banned?: boolean;
      bannedUntil?: string | null;
      banUntil?: string | null;
      accountStatus?: string;
      banReason?: string | null;
      ruleBroken?: string | null;
      ruleLabel?: string | null;
      scheduledDeletionAt?: string | null;
      strikeCount?: number;
      appealSession?: AuthSession | null;
      restoredNoticePending?: boolean;
    }) => {
      if (data.banned) {
        enterSuspensionState(data);
        return;
      }

      setStoredAppealToken(null);
      setSuspensionInfo(null);
      setBannedUntilDate(null);

      if (data.session?.access_token) {
        setStoredToken(data.session.access_token);
        setSession(data.session);
      }

      if (data.user) {
        updateUserState(data.user);
      }

      if (data.profile) {
        updateProfileState(data.profile);
        setNeedsOnboarding(false);
        setOnboardingUser(null);
      } else if (data.user) {
        updateProfileState(null);
        setNeedsOnboarding(Boolean(data.needsOnboarding ?? true));
        setOnboardingUser(data.user);
      }

      if (data.user) {
        const providerHint =
          String(data.user?.auth_provider || '').includes('google') ? 'google' : 'password';
        persistLoginHintIfAllowed(data.user, data.profile || null, providerHint);
      }

      if (data.restoredNoticePending) {
        setRestoredNoticePending(true);
      }
      setAuthError(null);
    },
    [enterSuspensionState, persistLoginHintIfAllowed, updateProfileState, updateUserState]
  );

  const resolveFirebaseUser = useCallback(
    async (
      fbUser: FirebaseUser,
      options?: { silent?: boolean; interactive?: boolean; provider?: 'google' | 'password' }
    ): Promise<{ two_step_required?: boolean } | void> => {
      const hasSameUserProfile = Boolean(profileRef.current && profileRef.current.id === fbUser.uid);
      if (!options?.silent && !hasSameUserProfile) {
        setProfileCheckPending(true);
      }
      try {
        void testConnection();
        const token = await fbUser.getIdToken().catch(() => fbUser.uid);
        const tokenRes = await fbUser.getIdTokenResult().catch(() => null);
        const isGoogleSignIn =
          options?.provider === 'google' || tokenRes?.signInProvider === 'google.com';

        // Always verify SQLite live moderation status if backend knows this user
        try {
          const banRes = await fetchWithTimeout(
            '/api/auth/check-ban-status',
            {
              headers: buildAuthHeaders(token, undefined, Boolean(options?.interactive)),
            },
            8000
          );
          syncRefreshedSessionToken(banRes);
          if (banRes.status === 401 || banRes.status === 403) {
            const errBody = await banRes.json().catch(() => null);
            if (errBody?.code === 'ACCOUNT_DELETED') {
              await fbUser.delete().catch(() => firebaseSignOut(auth).catch(() => {}));
              clearAuthState(true);
              setAuthError('This account has been permanently deleted.');
              return;
            }
            if (errBody?.code === 'FORCE_LOGOUT') {
              await firebaseSignOut(auth).catch(() => {});
              clearAuthState(false);
              return;
            }
          }
          if (banRes.ok) {
            const banData = await banRes.json();
            if (banData?.banned) {
              await firebaseSignOut(auth).catch(() => {});
              enterSuspensionState({
                ...banData,
                appealToken: token,
                user: { id: fbUser.uid, email: fbUser.email || undefined, user_metadata: {} },
              });
              return;
            }
            if (banData?.restoredNoticePending) {
              setRestoredNoticePending(true);
            }
            if (banData?.requiresEmailVerification && !isGoogleSignIn) {
              await promiseWithTimeout(fbUser.reload(), 6000).catch(() => {});
              const activeFbUser = auth.currentUser || fbUser;
              if (activeFbUser.emailVerified) {
                const freshTok = await activeFbUser.getIdToken(true).catch(() => token);
                await fetchWithTimeout(
                  '/api/auth/signup/confirm-email-link',
                  {
                    method: 'POST',
                    headers: buildAuthHeaders(freshTok, { 'Content-Type': 'application/json' }),
                  },
                  8000
                ).catch(() => null);
                setNeedsEmailLinkVerification(false);
                setPendingVerificationEmail(null);
              } else {
                setSession({ access_token: token });
                updateUserState(mapFirebaseUserToAuthUser(activeFbUser));
                setPendingVerificationEmail(banData.pendingVerificationEmail || activeFbUser.email || null);
                setNeedsEmailLinkVerification(true);
                setAuthError(null);
                return;
              }
            } else {
              setNeedsEmailLinkVerification(false);
              setPendingVerificationEmail(null);
            }
          }
        } catch {}

        const privInfo = await fetchPrivateUserInfoFs(fbUser.uid).catch(() => null);
        if (privInfo?.forceLogoutAfter) {
          const authMs = tokenRes?.authTime ? new Date(tokenRes.authTime).getTime() : 0;
          const forceMs = new Date(privInfo.forceLogoutAfter).getTime();
          if (Number.isFinite(forceMs) && (!authMs || authMs < forceMs)) {
            await firebaseSignOut(auth).catch(() => {});
            clearAuthState(false);
            return;
          }
        }

        if (privInfo?.bannedUntil && new Date(privInfo.bannedUntil).getTime() > Date.now()) {
          await firebaseSignOut(auth).catch(() => {});
          enterSuspensionState({
            accountStatus: 'suspended',
            banReason: 'Violation of LiveConnect Community Guidelines',
            bannedUntil: privInfo.bannedUntil,
            appealToken: token,
          });
          return;
        }

        // Track SQLite session + enforce PART D 2-step verification on interactive logins
        try {
          const fbSessRes = await issueFirebaseSessionApi(
            token,
            Boolean(options?.interactive),
            getStoredToken()
          );
          if (fbSessRes?.two_step_required && options?.interactive && !isGoogleSignIn) {
            await firebaseSignOut(auth).catch(() => {});
            clearAuthState(false);
            setTwoStepChallenge({
              method: fbSessRes.method,
              challengeToken: fbSessRes.challengeToken,
              emailHint: fbSessRes.emailHint || fbUser.email || null,
              unusedBackupCodesCount: fbSessRes.unusedBackupCodesCount,
              otpSent: fbSessRes.otpSent,
              otpUnavailableReason: fbSessRes.otpUnavailableReason ?? null,
              emailMode: fbSessRes.emailMode ?? undefined,
              linkSent: fbSessRes.linkSent,
              linkAlreadyActive: fbSessRes.linkAlreadyActive,
              linkChallengeId: fbSessRes.linkChallengeId ?? null,
              cooldownSeconds: fbSessRes.cooldownSeconds,
            });
            return { two_step_required: true };
          }
          if (fbSessRes?.session?.access_token) {
            syncRefreshedSessionToken(null, fbSessRes.session.access_token);
          }
        } catch {}

        const mappedUser = {
          ...mapFirebaseUserToAuthUser(fbUser, privInfo?.email, privInfo?.phoneNumber),
          admin_role: privInfo?.adminRole || 'none',
          is_verified: Boolean(privInfo?.isVerified),
        };
        setSession({ access_token: token });
        updateUserState(mappedUser);

        let publicProf: Profile | null = null;
        let profileFetchFailed = false;
        try {
          publicProf = await fetchPublicProfileFs(fbUser.uid);
        } catch {
          profileFetchFailed = true;
        }

        if (publicProf) {
          const mergedProf: Profile = {
            ...publicProf,
            email: privInfo?.email ?? fbUser.email ?? null,
            phone_number: privInfo?.phoneNumber ?? fbUser.phoneNumber ?? null,
            admin_role: privInfo?.adminRole || 'none',
            is_verified: Boolean(publicProf.is_verified || privInfo?.isVerified),
          };
          updateProfileState(mergedProf);
          setCachedBubbleStyle(fbUser.uid, mergedProf.bubble_style || DEFAULT_BUBBLE_ID);
          setNeedsOnboarding(false);
          setOnboardingUser(null);
          setAuthError(null);
          const hasGoogleProv = Boolean(
            fbUser.providerData?.some((p) => p.providerId === 'google.com')
          );
          persistLoginHintIfAllowed(
            mappedUser,
            mergedProf,
            options?.provider || (hasGoogleProv ? 'google' : 'password')
          );

          await loadSelfMetaAndSyncLocation(fbUser.uid, token, privInfo, mergedProf);

          updateDoc(doc(db, 'public_profiles', fbUser.uid), {
            isOnline: true,
            lastSeen: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        } else if (profileFetchFailed) {
          const cachedProf = loadCachedProfile();
          if (cachedProf && cachedProf.id === fbUser.uid) {
            updateProfileState(cachedProf);
            setNeedsOnboarding(false);
            setOnboardingUser(null);
            setAuthError(null);
          } else {
            updateProfileState(null);
            setNeedsOnboarding(false);
            setOnboardingUser(null);
            setAuthError('Could not connect to LiveConnect servers. Please check your internet connection and try again.');
          }
        } else {
          const deletedSnap = await getDoc(doc(db, 'deleted_accounts', fbUser.uid)).catch(() => null);
          if (deletedSnap && deletedSnap.exists()) {
            await fbUser.delete().catch(() => firebaseSignOut(auth).catch(() => {}));
            clearAuthState(true);
            setAuthError('This account has been permanently deleted.');
            return;
          }

          // Verify both Firestore REST and backend SQLite before EVER assuming onboarding is needed
          const [restCheck, selfRes] = await Promise.all([
            restGetDocument(`public_profiles/${fbUser.uid}`).catch(() => null),
            fetchSelfProfileMeta(buildAuthHeaders(token)).catch(() => null),
          ]);

          const hasGoogleProv = Boolean(
            fbUser.providerData?.some((p) => p.providerId === 'google.com')
          );
          const providerType = options?.provider || (hasGoogleProv ? 'google' : 'password');

          if (restCheck?.exists && restCheck.data?.username) {
            const rd = restCheck.data;
            const recoveredProf: Profile = {
              id: fbUser.uid,
              username: String(rd.username),
              display_name: String(rd.displayName || rd.username),
              avatar_url: rd.avatarUrl ?? null,
              bio: rd.bio ?? 'Hey there! I am using LiveConnect.',
              gender: rd.gender ?? null,
              country: rd.country ?? null,
              email: privInfo?.email ?? fbUser.email ?? null,
              phone_number: privInfo?.phoneNumber ?? fbUser.phoneNumber ?? null,
              admin_role: privInfo?.adminRole || 'none',
              is_verified: Boolean(rd.isVerified || privInfo?.isVerified),
              is_private: true,
              is_online: true,
              bubble_style: rd.bubbleStyle || DEFAULT_BUBBLE_ID,
              cloudinary_public_id: rd.cloudinaryPublicId ?? undefined,
              b2_file_id: rd.b2FileId ?? undefined,
              b2_file_name: rd.b2FileName ?? undefined,
              last_seen: new Date().toISOString(),
              created_at: rd.createdAt || new Date().toISOString(),
              updated_at: rd.updatedAt || new Date().toISOString(),
            };
            updateProfileState(recoveredProf);
            setCachedBubbleStyle(fbUser.uid, recoveredProf.bubble_style || DEFAULT_BUBBLE_ID);
            setNeedsOnboarding(false);
            setOnboardingUser(null);
            setAuthError(null);
            persistLoginHintIfAllowed(mappedUser, recoveredProf, providerType);
            await loadSelfMetaAndSyncLocation(fbUser.uid, token, privInfo, recoveredProf);
          } else if (selfRes?.profile && selfRes.profile.username) {
            const recoveredProf: Profile = {
              ...selfRes.profile,
              email: privInfo?.email ?? fbUser.email ?? selfRes.profile.email ?? null,
              phone_number:
                selfRes.selfMeta?.phoneNumber ?? privInfo?.phoneNumber ?? fbUser.phoneNumber ?? null,
              admin_role: privInfo?.adminRole || selfRes.profile.admin_role || 'none',
              is_verified: Boolean(selfRes.profile.is_verified || privInfo?.isVerified),
            };
            updateProfileState(recoveredProf);
            setCachedBubbleStyle(fbUser.uid, recoveredProf.bubble_style || DEFAULT_BUBBLE_ID);
            if (selfRes.selfMeta) setSelfMeta(selfRes.selfMeta);
            setNeedsOnboarding(false);
            setOnboardingUser(null);
            setAuthError(null);
            persistLoginHintIfAllowed(mappedUser, recoveredProf, providerType);
            if (restCheck?.exists === false) {
              void createOnboardingUserDocsFs(fbUser.uid, fbUser.email || privInfo?.email, {
                username: recoveredProf.username,
                displayName: recoveredProf.display_name,
                country: recoveredProf.country || undefined,
                bio: recoveredProf.bio || undefined,
                gender: recoveredProf.gender || undefined,
                avatarUrl: recoveredProf.avatar_url || undefined,
                phoneNumber: selfRes.selfMeta?.phoneNumber || privInfo?.phoneNumber || undefined,
                phoneHash: selfRes.selfMeta?.phoneHash || privInfo?.phoneHash || null,
                age: selfRes.selfMeta?.age || privInfo?.age || undefined,
              }).catch(() => {});
            }
            await loadSelfMetaAndSyncLocation(fbUser.uid, token, privInfo, recoveredProf);
          } else if (restCheck === null) {
            const cachedProf = loadCachedProfile();
            if (cachedProf && cachedProf.id === fbUser.uid) {
              updateProfileState(cachedProf);
              setNeedsOnboarding(false);
              setOnboardingUser(null);
              setAuthError(null);
            } else {
              updateProfileState(null);
              setNeedsOnboarding(false);
              setOnboardingUser(null);
              setAuthError('Could not verify your profile right now. Please check your connection and retry.');
            }
          } else {
            updateProfileState(null);
            setNeedsOnboarding(true);
            setOnboardingUser(mappedUser);
            setAuthError(null);
          }
        }
      } catch (err: any) {
        console.warn('Error resolving Firebase user:', err?.message);
      } finally {
        setProfileCheckPending(false);
        setLoading(false);
      }
    },
    [enterSuspensionState, updateProfileState, updateUserState]
  );

  const refreshProfile = useCallback(async (options?: { silent?: boolean }) => {
    const isSilent = options?.silent ?? Boolean(profileRef.current);
    if (auth.currentUser) {
      await resolveFirebaseUser(auth.currentUser, { silent: isSilent });
      return;
    }

    const token = getStoredToken() || getStoredAppealToken();
    if (!token) {
      clearAuthState();
      setLoading(false);
      return;
    }

    if (!isSilent) {
      setProfileCheckPending(true);
    }
    try {
      const res = await fetch('/api/auth/session', {
        headers: buildAuthHeaders(token),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          clearAuthState();
        }
        return;
      }
      const data = await res.json();
      if (data.banned) {
        enterSuspensionState({
          ...data,
          appealToken: token,
        });
        return;
      }
      if (!data.session || !data.user) {
        clearAuthState();
        return;
      }
      applyServerAuthPayload(data);
      if (data.profile && data.user?.id) {
        setCachedBubbleStyle(data.user.id, data.profile.bubble_style || DEFAULT_BUBBLE_ID);
        await loadSelfMetaAndSyncLocation(data.user.id, token);
      }
    } catch (err: any) {
      console.warn('Error refreshing session:', err?.message);
    } finally {
      setProfileCheckPending(false);
      setLoading(false);
    }
  }, [applyServerAuthPayload, clearAuthState, enterSuspensionState, loadSelfMetaAndSyncLocation, resolveFirebaseUser]);

  const acknowledgeRestored = useCallback(async () => {
    setRestoredNoticePending(false);
    const token = getStoredToken() || session?.access_token;
    if (token) {
      await fetch('/api/account/acknowledge-restored', {
        method: 'POST',
        headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
      }).catch(() => {});
    }
  }, [session?.access_token]);

  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      setLoading(false);
    }, 2500);

    if (!isNativeAndroidGoogleAuth()) {
      getRedirectResult(auth)
        .then(async (res) => {
          if (res?.user) {
            interactiveLoginRef.current = true;
            try {
              await resolveFirebaseUser(res.user, { interactive: true, provider: 'google' });
            } finally {
              interactiveLoginRef.current = false;
            }
          }
        })
        .catch((err: any) => {
          if (err?.code && err.code !== 'auth/no-auth-event') {
            setAuthError(err.message || 'Google sign-in redirect did not complete.');
          }
        });
    }

    const onForceLogout = async () => {
      await firebaseSignOut(auth).catch(() => {});
      clearAuthState(false);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('liveconnect_force_logout', onForceLogout);
    }

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      clearTimeout(safetyTimer);
      if (fbUser) {
        if (signupInProgressRef.current || interactiveLoginRef.current) {
          return;
        }
        await resolveFirebaseUser(fbUser);
      } else {
        if (signupInProgressRef.current || interactiveLoginRef.current) {
          return;
        }
        const token = getStoredToken() || getStoredAppealToken();
        if (token) {
          await refreshProfile();
        } else {
          clearAuthState();
          setLoading(false);
        }
      }
    });

    // Live status check every 30s (immediate logout across devices + auto-restore detection)
    let banCheckInFlight = false;
    let banCheckBackoffUntil = 0;
    const banCheckInterval = setInterval(async () => {
      if (banCheckInFlight || Date.now() < banCheckBackoffUntil) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      banCheckInFlight = true;
      try {
      if (auth.currentUser) {
        try {
          const idToken = await auth.currentUser.getIdToken().catch(() => auth.currentUser?.uid || '');
          const rawBanRes = await fetch('/api/auth/check-ban-status', {
            headers: buildAuthHeaders(idToken),
          });
          if (rawBanRes.status === 429) {
            banCheckBackoffUntil = Date.now() + 60_000;
            return;
          }
          syncRefreshedSessionToken(rawBanRes);
          if (rawBanRes.status === 401) {
            const errBody = await rawBanRes.json().catch(() => null);
            if (errBody?.code === 'FORCE_LOGOUT') {
              await firebaseSignOut(auth).catch(() => {});
              clearAuthState(false);
              return;
            }
          }
          const banRes = rawBanRes.ok ? await rawBanRes.json().catch(() => null) : null;

          if (banRes?.banned) {
            await firebaseSignOut(auth).catch(() => {});
            enterSuspensionState({ ...banRes, appealToken: idToken });
            return;
          }
          if (banRes?.restoredNoticePending) {
            setRestoredNoticePending(true);
          }

          const privInfo = await fetchPrivateUserInfoFs(auth.currentUser.uid).catch(() => null);
          if (privInfo?.forceLogoutAfter) {
            const tokenRes = await auth.currentUser.getIdTokenResult().catch(() => null);
            const authMs = tokenRes?.authTime ? new Date(tokenRes.authTime).getTime() : 0;
            const forceMs = new Date(privInfo.forceLogoutAfter).getTime();
            if (Number.isFinite(forceMs) && (!authMs || authMs < forceMs)) {
              await firebaseSignOut(auth).catch(() => {});
              clearAuthState(false);
              return;
            }
          }
          if (privInfo?.bannedUntil && new Date(privInfo.bannedUntil).getTime() > Date.now()) {
            await firebaseSignOut(auth).catch(() => {});
            enterSuspensionState({
              accountStatus: 'suspended',
              bannedUntil: privInfo.bannedUntil,
              appealToken: idToken,
            });
          }
        } catch {}
        return;
      }

      const currentToken = getStoredToken() || getStoredAppealToken();
      if (!currentToken) return;
      try {
        const res = await fetch('/api/auth/check-ban-status', {
          headers: buildAuthHeaders(currentToken),
        });
        syncRefreshedSessionToken(res);
        if (res.status === 401) {
          // Session was revoked across all devices (e.g., suspended/banned)
          await refreshProfile();
          return;
        }
        if (res.status === 429) {
          banCheckBackoffUntil = Date.now() + 60_000;
          return;
        }
        const banStatus = await res.json();

        if (banStatus?.banned) {
          enterSuspensionState({ ...banStatus, appealToken: currentToken });
        } else if (!banStatus?.banned && suspensionInfoRef.current) {
          // Account was restored (or ban expired) while sitting on BannedScreen!
          await refreshProfile();
        } else if (banStatus?.restoredNoticePending) {
          setRestoredNoticePending(true);
        }
      } catch {}
      } finally {
        banCheckInFlight = false;
      }
    }, 30000);

    return () => {
      clearTimeout(safetyTimer);
      clearInterval(banCheckInterval);
      unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('liveconnect_force_logout', onForceLogout);
      }
    };
  }, [clearAuthState, enterSuspensionState, refreshProfile, resolveFirebaseUser]);

  const completeOnboarding = async (details: {
    username: string;
    displayName: string;
    country?: string;
    bio?: string;
    gender: string;
    avatarUrl?: string;
    phoneNumber: string;
    countryDialCode?: string;
    age: number;
    ageConfirmed: boolean;
  }) => {
    const targetUser = onboardingUser || user;
    if (!targetUser) throw new Error('No pending user to onboard');

    const resolvedAvatar =
      details.avatarUrl ||
      targetUser.user_metadata?.avatar_url ||
      targetUser.user_metadata?.picture ||
      undefined;

    const cleanUsername = details.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const authToken = auth.currentUser
      ? await auth.currentUser.getIdToken().catch(() => getStoredToken() || session?.access_token || '')
      : getStoredToken() || session?.access_token || '';

    if (isFirebaseSessionActive(targetUser.id)) {
      const prep = await preparePhoneForSaveApi(
        {
          phoneNumber: details.phoneNumber,
          countryDialCode: details.countryDialCode || '+91',
        },
        buildAuthHeaders(authToken)
      );
      if (!prep.success) {
        throw new Error(prep.error || 'Please enter a valid unique phone number.');
      }
      if (prep.phoneHash) {
        const phoneAvail = await checkPhoneClaimAvailabilityFs(prep.phoneHash, targetUser.id);
        if (!phoneAvail.available) {
          throw new Error(
            phoneAvail.message || 'This phone number is already registered with another LiveConnect account.'
          );
        }
      }
    }

    // Validate and persist required 18+ & E.164 phone on server SQLite
    const res = await fetch('/api/auth/complete-onboarding', {
      method: 'POST',
      headers: buildAuthHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        username: cleanUsername,
        displayName: details.displayName,
        country: details.country,
        bio: details.bio,
        gender: details.gender,
        avatarUrl: resolvedAvatar,
        phoneNumber: details.phoneNumber,
        countryDialCode: details.countryDialCode || '+91',
        age: details.age,
        ageConfirmed: details.ageConfirmed,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to save profile');
    }
    syncRefreshedSessionToken(res, data.sessionToken);

    let savedFinalProfile: Profile | null = null;
    if (isFirebaseSessionActive(targetUser.id)) {
      const savedProfile = await createOnboardingUserDocsFs(targetUser.id, targetUser.email, {
        username: cleanUsername,
        displayName: details.displayName,
        country: details.country,
        bio: details.bio,
        gender: details.gender,
        avatarUrl: resolvedAvatar,
        phoneNumber: data.phoneNumber || details.phoneNumber,
        phoneHash: data.phoneHash || null,
        age: details.age,
      });
      savedFinalProfile = {
        ...savedProfile,
        email: targetUser.email || null,
        phone_number: data.phoneNumber || null,
        is_private: true,
        find_friends_enabled: true,
        use_my_location: true,
      };
      updateProfileState(savedFinalProfile);
    } else if (data.profile) {
      savedFinalProfile = {
        ...data.profile,
        is_private: true,
        phone_number: data.phoneNumber || null,
      };
      updateProfileState(savedFinalProfile);
    }

    setSelfMeta({
      hasProfileRow: true,
      profileCompleted: true,
      hasPhoneNumber: true,
      phoneNumber: data.phoneNumber || null,
      phoneHash: data.phoneHash || null,
      maskedPhone: null,
      age: details.age,
      isPrivate: true,
      findFriendsEnabled: true,
      useMyLocation: true,
    });
    ipSyncedUserRef.current = targetUser.id;
    updateUserState(targetUser);
    persistLoginHintIfAllowed(
      targetUser,
      savedFinalProfile,
      String(targetUser?.auth_provider || '').includes('google') ? 'google' : 'password'
    );
    setNeedsOnboarding(false);
    setOnboardingUser(null);
  };

  const completeRequiredProfile = async (details: {
    phoneNumber: string;
    countryDialCode: string;
    age: number;
    ageConfirmed: boolean;
  }) => {
    const targetUser = user;
    if (!targetUser) throw new Error('Not signed in');

    if (isFirebaseSessionActive(targetUser.id)) {
      const prep = await preparePhoneForSaveApi({
        phoneNumber: details.phoneNumber,
        countryDialCode: details.countryDialCode,
      });
      if (!prep.success) {
        throw new Error(prep.error || 'Please enter a valid unique phone number.');
      }
      if (prep.phoneHash) {
        const phoneAvail = await checkPhoneClaimAvailabilityFs(prep.phoneHash, targetUser.id);
        if (!phoneAvail.available) {
          throw new Error(
            phoneAvail.message || 'This phone number is already registered with another LiveConnect account.'
          );
        }
      }
    }

    const result = await completeRequiredProfileApi({
      ...details,
      displayName: profileRef.current?.display_name,
      username: profileRef.current?.username,
      avatarUrl: profileRef.current?.avatar_url,
      gender: profileRef.current?.gender,
      country: profileRef.current?.country,
      isPrivate: true,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to save profile details.');
    }

    if (isFirebaseSessionActive(targetUser.id)) {
      await claimAndSavePrivatePhoneAgeFs(targetUser.id, {
        phoneNumber: result.phoneNumber || details.phoneNumber,
        phoneHash: result.phoneHash,
        age: details.age,
        previousPhoneHash: result.previousPhoneHash,
        email: targetUser.email || null,
      });
    }

    if (result.selfMeta) {
      setSelfMeta(result.selfMeta);
    }
    if (result.profile && profileRef.current) {
      updateProfileState({
        ...profileRef.current,
        phone_number: result.phoneNumber || profileRef.current.phone_number || null,
        is_private: true,
        find_friends_enabled: result.profile.find_friends_enabled,
        use_my_location: result.profile.use_my_location,
      });
    }
    if (ipSyncedUserRef.current !== targetUser.id) {
      ipSyncedUserRef.current = targetUser.id;
      void syncIpLocationApi();
    }
  };

  const updatePrivateDetails = async (details: {
    phoneNumber: string;
    countryDialCode: string;
    age: number;
  }) => {
    const targetUser = user;
    if (!targetUser) throw new Error('Not signed in');

    if (isFirebaseSessionActive(targetUser.id)) {
      const prep = await preparePhoneForSaveApi({
        phoneNumber: details.phoneNumber,
        countryDialCode: details.countryDialCode,
      });
      if (!prep.success) {
        throw new Error(prep.error || 'Please enter a valid unique phone number.');
      }
      if (prep.phoneHash) {
        const phoneAvail = await checkPhoneClaimAvailabilityFs(prep.phoneHash, targetUser.id);
        if (!phoneAvail.available) {
          throw new Error(
            phoneAvail.message || 'This phone number is already registered with another LiveConnect account.'
          );
        }
      }
    }

    const result = await updatePrivatePhoneAgeApi(details);
    if (!result.success) {
      throw new Error(result.error || 'Failed to update phone number and age.');
    }

    if (isFirebaseSessionActive(targetUser.id)) {
      await claimAndSavePrivatePhoneAgeFs(targetUser.id, {
        phoneNumber: result.phoneNumber || details.phoneNumber,
        phoneHash: result.phoneHash,
        age: details.age,
        previousPhoneHash: result.previousPhoneHash,
        email: targetUser.email || null,
      });
    }

    if (result.selfMeta) {
      setSelfMeta(result.selfMeta);
    }
    if (profileRef.current) {
      updateProfileState({
        ...profileRef.current,
        phone_number: result.phoneNumber || profileRef.current.phone_number || null,
      });
    }
    return result;
  };

  const updatePrivacyAndFriendSettings = async (settings: {
    isPrivate?: boolean;
    findFriendsEnabled?: boolean;
    useMyLocation?: boolean;
  }) => {
    if (!user) return { success: false, error: 'Not signed in' };
    const isFbActive = isFirebaseSessionActive(user.id);
    // Accounts are permanently private and cannot be switched to public
    const enforcedSettings = {
      ...settings,
      isPrivate: true,
    };

    if (isFbActive && settings.isPrivate !== undefined) {
      try {
        await updateUserProfileDocsFs(user.id, profileRef.current, {
          is_private: true,
        });
      } catch (fsErr: any) {
        return {
          success: false,
          error: fsErr?.message || 'Failed to update account privacy settings.',
        };
      }
    }

    const res: {
      success: boolean;
      isPrivate?: boolean;
      findFriendsEnabled?: boolean;
      useMyLocation?: boolean;
      error?: string;
    } = await updateProfilePrivacySettingsApi(enforcedSettings).catch(() => ({
      success: false,
      error: 'Could not reach server settings API',
    }));

    if (!isFbActive && !res.success) {
      return res;
    }

    const resolvedPrivate = true;
    const resolvedFindFriends =
      res.findFriendsEnabled ?? settings.findFriendsEnabled ?? selfMeta?.findFriendsEnabled ?? true;
    const resolvedUseLocation =
      res.useMyLocation ?? settings.useMyLocation ?? selfMeta?.useMyLocation ?? true;

    setSelfMeta((prev) => ({
      hasProfileRow: prev?.hasProfileRow ?? true,
      profileCompleted: prev?.profileCompleted ?? true,
      hasPhoneNumber: prev?.hasPhoneNumber ?? true,
      phoneNumber: prev?.phoneNumber ?? null,
      phoneHash: prev?.phoneHash ?? null,
      maskedPhone: prev?.maskedPhone ?? null,
      age: prev?.age ?? null,
      isPrivate: resolvedPrivate,
      findFriendsEnabled: resolvedFindFriends,
      useMyLocation: resolvedUseLocation,
    }));

    if (profileRef.current) {
      updateProfileState({
        ...profileRef.current,
        is_private: resolvedPrivate,
        find_friends_enabled: resolvedFindFriends,
        use_my_location: resolvedUseLocation,
      });
    }

    return {
      success: true,
      isPrivate: resolvedPrivate,
      findFriendsEnabled: resolvedFindFriends,
      useMyLocation: resolvedUseLocation,
    };
  };

  const signInWithGoogle = async (payload?: { credential?: string; accessToken?: string }) => {
    setAuthError(null);

    if (!payload?.credential && !payload?.accessToken) {
      interactiveLoginRef.current = true;
      try {
        const result = await signInWithGoogleAuto(auth, googleProvider);
        const resolved = await resolveFirebaseUser(result.user, {
          interactive: true,
          provider: 'google',
        });
        if (resolved?.two_step_required) {
          return { success: false, two_step_required: true };
        }
        return { success: true, user: result.user };
      } catch (err: any) {
        const code = err?.code || '';
        const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
        const isAndroidNative = isNativeAndroidGoogleAuth();

        if (!isAndroidNative && code === 'auth/popup-blocked') {
          if (!isInIframe) {
            try {
              await signInWithRedirect(auth, googleProvider);
              return { success: true, redirected: true };
            } catch (redirectErr: any) {
              const redirectMsg = redirectErr?.message || 'Google sign-in redirect failed.';
              setAuthError(redirectMsg);
              return { success: false, code, popupBlocked: true, error: redirectMsg };
            }
          }
          const msg =
            'Pop-up was blocked by your browser. Please allow pop-ups for this site or open LiveConnect in a new tab.';
          setAuthError(msg);
          return { success: false, code, popupBlocked: true, error: msg };
        }

        if (isGoogleCancelError(err)) {
          const msg = 'Google sign-in was cancelled.';
          setAuthError(msg);
          return { success: false, code, cancelled: true, error: msg };
        }

        if (code === 'auth/account-exists-with-different-credential') {
          const msg =
            'This email is already registered with another sign-in method. Please log in with your email and password.';
          setAuthError(msg);
          return { success: false, code, error: msg };
        }

        const msg = err?.message || 'Failed to sign in with Google.';
        setAuthError(msg);
        return { success: false, code, error: msg };
      } finally {
        interactiveLoginRef.current = false;
      }
    }

    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data?.two_step_required) {
      setTwoStepChallenge({
        method: data.method,
        challengeToken: data.challengeToken,
        emailHint: data.emailHint || null,
        unusedBackupCodesCount: data.unusedBackupCodesCount,
        otpSent: data.otpSent,
        otpUnavailableReason: data.otpUnavailableReason ?? null,
        emailMode: data.emailMode ?? undefined,
        linkSent: data.linkSent,
        linkAlreadyActive: data.linkAlreadyActive,
        linkChallengeId: data.linkChallengeId ?? null,
        cooldownSeconds: data.cooldownSeconds,
      });
      return { success: false, two_step_required: true };
    }
    if (!res.ok || !data.success) {
      if (data.banned) {
        enterSuspensionState(data);
        return { success: false, banned: true, error: data.error };
      }
      const msg = data.error || 'Failed to sign in with Google';
      setAuthError(msg);
      throw new Error(msg);
    }

    applyServerAuthPayload(data);
    return data;
  };

  const loginWithTruecaller = async (payload: {
    user?: AuthUser;
    profile?: Profile | null;
    session?: AuthSession;
    banned?: boolean;
    accountStatus?: string;
    banReason?: string | null;
    ruleBroken?: string | null;
    ruleLabel?: string | null;
    banUntil?: string | null;
    scheduledDeletionAt?: string | null;
    strikeCount?: number;
    appealSession?: AuthSession | null;
  }) => {
    setAuthError(null);
    if (payload.banned) {
      enterSuspensionState(payload);
      return { success: false, banned: true };
    }
    try {
      const nextUid = payload.user?.id || payload.profile?.id;
      if (auth.currentUser && (!nextUid || auth.currentUser.uid !== nextUid)) {
        await firebaseSignOut(auth).catch(() => {});
      }
      applyServerAuthPayload({
        session: payload.session,
        user: payload.user,
        profile: payload.profile,
        needsOnboarding: !payload.profile,
      });
      return { success: true };
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to finish Truecaller login');
      throw err;
    }
  };

  const signOut = async () => {
    if (auth.currentUser) {
      const uid = auth.currentUser.uid;
      await updateDoc(doc(db, 'public_profiles', uid), {
        isOnline: false,
        lastSeen: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await firebaseSignOut(auth).catch(() => {});
    }
    await signOutNativeGoogle();

    const token = getStoredToken() || getStoredAppealToken();
    if (token) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
        });
      } catch {}
    }
    clearAuthState(false);
    setTwoStepChallenge(null);
    if (!isSaveLoginInfoEnabled()) {
      clearSavedLoginHint();
      setSavedLoginHint(null);
    } else {
      setSavedLoginHint(getSavedLoginHint());
    }
    setBannedUntilDate(null);
    setRestoredNoticePending(false);
  };

  const updateProfile = async (updates: Partial<Profile>) => {
    if (!user) return null;

    const textToValidate = [updates.display_name, updates.username, updates.bio].filter(Boolean).join(' ');
    if (textToValidate.trim()) {
      const wordCheck = await validateTextAgainstBannedWords(textToValidate);
      if (wordCheck.blocked) {
        const msg = wordCheck.errorMessage || 'Your profile text contains a restricted word.';
        setAuthError(msg);
        throw new Error(msg);
      }
    }

    if (isFirebaseSessionActive(user.id)) {
      try {
        const updatedPublic = await updateUserProfileDocsFs(user.id, profile, updates);
        const mergedProfile: Profile = {
          ...updatedPublic,
          email: updates.email !== undefined ? updates.email : profile?.email ?? user.email ?? null,
          is_verified: profile?.is_verified ?? updatedPublic.is_verified,
          is_private: true,
          find_friends_enabled: profile?.find_friends_enabled,
          use_my_location: profile?.use_my_location,
          admin_role: profile?.admin_role ?? user.admin_role,
        };
        updateProfileState(mergedProfile);
        persistLoginHintIfAllowed(
          user,
          mergedProfile,
          String(user?.auth_provider || '').includes('google') ? 'google' : 'password'
        );
        if (auth.currentUser) {
          try {
            const idTok = await auth.currentUser.getIdToken();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
              const upRes = await fetch('/api/auth/update-profile', {
                method: 'POST',
                headers: buildAuthHeaders(idTok, { 'Content-Type': 'application/json' }),
                body: JSON.stringify({ updates }),
                signal: controller.signal,
              });
              const upData = await upRes.json().catch(() => null);
              syncRefreshedSessionToken(upRes, upData?.sessionToken);
            } finally {
              clearTimeout(timer);
            }
          } catch {
            // Firestore update succeeded; ignore transient backend sync failure
          }
        }
        return mergedProfile;
      } catch (err: any) {
        setAuthError(err?.message || 'Failed to update profile');
        throw err;
      }
    }

    const token = getStoredToken();

    try {
      const res = await fetch('/api/auth/update-profile', {
        method: 'POST',
        headers: buildAuthHeaders(token || session?.access_token || '', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ updates }),
      });

      const data = await res.json();
      syncRefreshedSessionToken(res, data?.sessionToken);
      if (!res.ok || !data.success) {
        if (data.code === 'ACCOUNT_SUSPENDED') {
          enterSuspensionState(data);
        }
        throw new Error(data.error || 'Failed to update profile');
      }

      if (data.profile) {
        updateProfileState(data.profile);
        persistLoginHintIfAllowed(
          user,
          data.profile,
          String(user?.auth_provider || '').includes('google') ? 'google' : 'password'
        );
        return data.profile as Profile;
      }

      const mergedProfile: Profile = {
        ...(profile || {}),
        id: user.id,
        username: updates.username || profile?.username || 'user',
        display_name: updates.display_name || profile?.display_name || 'User',
        avatar_url: updates.avatar_url !== undefined ? updates.avatar_url : profile?.avatar_url || null,
        bio: updates.bio !== undefined ? updates.bio : profile?.bio || null,
        gender: updates.gender !== undefined ? updates.gender : profile?.gender || null,
        country: updates.country !== undefined ? updates.country : profile?.country || null,
        is_online: profile?.is_online ?? true,
        last_seen: new Date().toISOString(),
        created_at: profile?.created_at || user.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      updateProfileState(mergedProfile);
      return mergedProfile;
    } catch (err: any) {
      setAuthError(err.message || 'Failed to update profile');
      throw err;
    }
  };

  const getSignupVerificationStatus = async () => {
    const res = await fetchWithTimeout(
      '/api/auth/signup/verification-status',
      {
        headers: buildAuthHeaders(null),
      },
      8000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        mode: 'otp' as const,
        smtpConfigured: true,
        limitReached: false,
        dailyUsed: 0,
        dailyLimit: 250,
        remaining: 250,
      };
    }
    return data as {
      mode: 'otp' | 'verification_link';
      linkModeToken?: string;
      smtpConfigured: boolean;
      limitReached: boolean;
      dailyUsed: number;
      dailyLimit: number;
      remaining: number;
    };
  };

  const VERIFY_LINK_LOCK_MS = 10 * 60 * 1000;

  const getVerifyLinkCooldownSeconds = useCallback((uid?: string | null): number => {
    const targetUid = uid || auth.currentUser?.uid || user?.id;
    if (!targetUid) return 0;
    try {
      const raw = localStorage.getItem(`lc_verify_link_sent_${targetUid}`);
      const sentAt = Number(raw || 0);
      if (!Number.isFinite(sentAt) || sentAt <= 0) return 0;
      const remainingMs = sentAt + VERIFY_LINK_LOCK_MS - Date.now();
      return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
    } catch {
      return 0;
    }
  }, [user?.id]);

  const markVerifyLinkSent = (uid: string) => {
    try {
      localStorage.setItem(`lc_verify_link_sent_${uid}`, String(Date.now()));
    } catch {}
  };

  const precheckSignupDetails = async (details: {
    email: string;
    username: string;
    displayName: string;
    country: string;
    bio?: string;
    gender: string;
    phoneNumber: string;
    countryDialCode: string;
    age: number;
    ageConfirmed: boolean;
  }) => {
    setAuthError(null);
    const res = await fetchWithTimeout(
      '/api/auth/signup/precheck',
      {
        method: 'POST',
        headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          stage: 'details',
          email: details.email.trim().toLowerCase(),
          username: details.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''),
          displayName: details.displayName.trim(),
          country: details.country,
          bio: details.bio?.trim() || '',
          gender: details.gender,
          phoneNumber: details.phoneNumber.trim(),
          countryDialCode: details.countryDialCode || '+91',
          age: details.age,
          ageConfirmed: details.ageConfirmed,
        }),
      },
      10000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || 'Could not validate your signup details.');
    }
    return data as { success: true; phoneNumber: string; phoneHash: string };
  };

  const sendSignupOtp = async (email: string) => {
    setAuthError(null);
    const res = await fetchWithTimeout(
      '/api/auth/signup/send-otp',
      {
        method: 'POST',
        headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      },
      25000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      const err = new Error(data?.error || 'Failed to send verification code.');
      (err as any).retryAfterSeconds = data?.retryAfterSeconds;
      (err as any).code = data?.code;
      throw err;
    }
    return data as {
      success: true;
      mode?: 'otp' | 'verification_link';
      alreadyActive?: boolean;
      cooldownSeconds?: number;
      remainingSeconds?: number;
      expiresInMinutes?: number;
      linkModeToken?: string;
      reason?: string;
      dailyUsed?: number;
      dailyLimit?: number;
    };
  };

  const verifySignupOtp = async (email: string, otpCode: string) => {
    setAuthError(null);
    const res = await fetchWithTimeout(
      '/api/auth/signup/verify-otp',
      {
        method: 'POST',
        headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otpCode: otpCode.trim(),
        }),
      },
      10000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.otpToken) {
      throw new Error(data?.error || 'Invalid or expired verification code.');
    }
    return data as { success: true; verified: true; otpToken: string };
  };

  const signUpWithEmailOtp = async (details: {
    email: string;
    password: string;
    verificationMode?: 'otp' | 'link';
    otpToken?: string;
    linkModeToken?: string;
    username: string;
    displayName: string;
    country: string;
    bio?: string;
    gender: string;
    avatarUrl?: string;
    phoneNumber: string;
    countryDialCode: string;
    age: number;
    ageConfirmed: boolean;
  }) => {
    setAuthError(null);
    const cleanEmail = details.email.trim().toLowerCase();
    const cleanUsername = details.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const verificationMode = details.verificationMode === 'link' ? 'link' : 'otp';

    // Step 1: Server-side precheck before creating Firebase Auth user
    const preRes = await fetchWithTimeout(
      '/api/auth/signup/precheck',
      {
        method: 'POST',
        headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: cleanEmail,
          verificationMode,
          otpToken: details.otpToken,
          linkModeToken: details.linkModeToken,
          username: cleanUsername,
          displayName: details.displayName.trim(),
          country: details.country,
          bio: details.bio?.trim() || '',
          gender: details.gender,
          phoneNumber: details.phoneNumber.trim(),
          countryDialCode: details.countryDialCode || '+91',
          age: details.age,
          ageConfirmed: details.ageConfirmed,
        }),
      },
      10000
    );
    const preData = await preRes.json().catch(() => ({}));
    if (!preRes.ok || !preData?.success) {
      throw new Error(preData?.error || 'Could not validate your signup details.');
    }

    // Step 2: Create Firebase Auth account atomically (keep AuthPage/VerifyEmailOtpScreen mounted so loading & errors stay visible)
    signupInProgressRef.current = true;
    let createdFbUser: FirebaseUser | null = null;
    try {
      const cred = await promiseWithTimeout(
        createUserWithEmailAndPassword(auth, cleanEmail, details.password),
        15000,
        'Account creation timed out. Please check your internet connection and try again.'
      );
      createdFbUser = cred.user;

      await promiseWithTimeout(
        updateFirebaseProfile(createdFbUser, {
          displayName: details.displayName.trim(),
          ...(details.avatarUrl ? { photoURL: details.avatarUrl } : {}),
        }),
        4000
      ).catch(() => {});

      const [fsUsernameCheck, fsPhoneCheck] = await Promise.all([
        checkUsernameAvailabilityFs(cleanUsername, createdFbUser.uid),
        preData.phoneHash
          ? checkPhoneClaimAvailabilityFs(preData.phoneHash, createdFbUser.uid)
          : Promise.resolve({ available: true } as { available: boolean; message?: string }),
      ]);

      if (!fsUsernameCheck.available) {
        throw new Error(fsUsernameCheck.message || `@${cleanUsername} is already taken.`);
      }
      if (!fsPhoneCheck.available) {
        throw new Error(
          fsPhoneCheck.message || 'This phone number is already registered with another LiveConnect account.'
        );
      }

      const idToken = await promiseWithTimeout(createdFbUser.getIdToken(true), 8000);
      const completeRes = await fetchWithTimeout(
        '/api/auth/signup/complete',
        {
          method: 'POST',
          headers: buildAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            email: cleanEmail,
            password: details.password,
            verificationMode,
            otpToken: details.otpToken,
            linkModeToken: details.linkModeToken,
            username: cleanUsername,
            displayName: details.displayName.trim(),
            country: details.country,
            bio: details.bio?.trim() || 'Hey there! I am using LiveConnect.',
            gender: details.gender,
            avatarUrl: details.avatarUrl?.trim() || undefined,
            phoneNumber: details.phoneNumber.trim(),
            countryDialCode: details.countryDialCode || '+91',
            age: details.age,
            ageConfirmed: details.ageConfirmed,
          }),
        },
        12000
      );
      const completeData = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok || !completeData?.success) {
        throw new Error(completeData?.error || 'Failed to save your account profile.');
      }

      await createOnboardingUserDocsFs(createdFbUser.uid, cleanEmail, {
        username: cleanUsername,
        displayName: details.displayName.trim(),
        country: details.country,
        bio: details.bio?.trim() || 'Hey there! I am using LiveConnect.',
        gender: details.gender,
        avatarUrl: details.avatarUrl?.trim() || undefined,
        phoneNumber: completeData.phoneNumber || preData.phoneNumber,
        phoneHash: completeData.phoneHash || preData.phoneHash || null,
        age: details.age,
      });

      if (verificationMode === 'link') {
        let sendLinkErrMsg: string | null = null;
        try {
          await promiseWithTimeout(sendEmailVerification(createdFbUser), 10000);
          markVerifyLinkSent(createdFbUser.uid);
        } catch (sendErr: any) {
          const sendCode = sendErr?.code || '';
          sendLinkErrMsg =
            sendCode === 'auth/too-many-requests'
              ? 'Too many verification requests right now. Please tap Resend Verification Link in a moment.'
              : sendErr?.message || 'Could not send the initial verification link automatically. Please tap Resend Verification Link.';
        }

        if (!createdFbUser.emailVerified) {
          setSession({ access_token: idToken });
          updateUserState(mapFirebaseUserToAuthUser(createdFbUser));
          setPendingVerificationEmail(cleanEmail);
          setInitialLinkSendError(sendLinkErrMsg);
          setNeedsEmailLinkVerification(true);
          setAuthError(null);
          setProfileCheckPending(false);
          setLoading(false);
          signupInProgressRef.current = false;
          return { success: true, verificationMode };
        }
      }

      signupInProgressRef.current = false;
      await resolveFirebaseUser(createdFbUser);
      return { success: true, verificationMode };
    } catch (err: any) {
      if (createdFbUser) {
        await promiseWithTimeout(deleteUser(createdFbUser), 3000).catch(() => {});
        await promiseWithTimeout(firebaseSignOut(auth), 3000).catch(() => {});
      }
      signupInProgressRef.current = false;
      setProfileCheckPending(false);

      const code = err?.code || '';
      if (code === 'auth/email-already-in-use') {
        throw new Error(
          'This email is already registered. Please log in or click Continue with Google.'
        );
      }
      if (code === 'auth/weak-password') {
        throw new Error('Password must be at least 6 characters long.');
      }
      if (code === 'auth/invalid-email') {
        throw new Error('Please enter a valid email address.');
      }
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many verification requests right now. Please wait a minute and try again.');
      }
      if (code === 'deadline-exceeded' || code === 'auth/network-request-failed') {
        throw new Error('Network request timed out. Please check your internet connection and try again.');
      }
      throw new Error(err?.message || 'Failed to create your account. Please try again.');
    }
  };

  const checkEmailLinkVerification = useCallback(async (): Promise<{ verified: boolean }> => {
    const fbUser = auth.currentUser;
    if (!fbUser) return { verified: false };
    await promiseWithTimeout(fbUser.reload(), 6000);
    const updatedUser = auth.currentUser || fbUser;
    if (!updatedUser.emailVerified) {
      return { verified: false };
    }
    const idToken = await promiseWithTimeout(updatedUser.getIdToken(true), 8000);
    const res = await fetchWithTimeout(
      '/api/auth/signup/confirm-email-link',
      {
        method: 'POST',
        headers: buildAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
      },
      10000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || 'Could not confirm email verification.');
    }
    setNeedsEmailLinkVerification(false);
    setPendingVerificationEmail(null);
    setInitialLinkSendError(null);
    await resolveFirebaseUser(updatedUser);
    return { verified: true };
  }, [resolveFirebaseUser]);

  const resendEmailVerificationLink = useCallback(async () => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      throw new Error('Please log in again to resend the verification link.');
    }
    await promiseWithTimeout(fbUser.reload(), 6000).catch(() => {});
    if (auth.currentUser?.emailVerified) {
      await checkEmailLinkVerification();
      return { alreadyVerified: true };
    }
    const remainingSec = getVerifyLinkCooldownSeconds(fbUser.uid);
    if (remainingSec > 0) {
      const mins = Math.floor(remainingSec / 60);
      const secs = remainingSec % 60;
      const err = new Error(
        `Your current verification link stays valid for 10 minutes. Please use the email already sent or try again in ${mins}m ${String(secs).padStart(2, '0')}s.`
      );
      (err as any).retryAfterSeconds = remainingSec;
      throw err;
    }
    await promiseWithTimeout(sendEmailVerification(fbUser), 10000);
    markVerifyLinkSent(fbUser.uid);
    setInitialLinkSendError(null);
    return { alreadyVerified: false, cooldownSeconds: 600 };
  }, [checkEmailLinkVerification, getVerifyLinkCooldownSeconds]);

  const signInWithEmailOrUsername = async (identifier: string, password: string) => {
    setAuthError(null);
    const cleanId = identifier.trim();
    if (!cleanId || !password) {
      throw new Error('Please enter your email or username and password.');
    }

    if (cleanId.includes('@')) {
      const cleanEmail = cleanId.toLowerCase();
      interactiveLoginRef.current = true;
      try {
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        const resolved = await resolveFirebaseUser(cred.user, {
          interactive: true,
          provider: 'password',
        });
        if (resolved?.two_step_required) {
          return { success: false, two_step_required: true };
        }
        return { success: true };
      } catch (fbErr: any) {
        const code = fbErr?.code || '';
        if (code === 'auth/too-many-requests') {
          throw new Error('Too many failed attempts. Please wait a moment or reset your password.');
        }
        if (code === 'auth/user-disabled') {
          throw new Error('This account has been disabled.');
        }
        // Check backend for ban status, local-password Google user, 2-step, or legacy SQLite account
        const res = await fetch('/api/auth/login-with-username', {
          method: 'POST',
          headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ identifier: cleanEmail, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 403 && data?.banned) {
          enterSuspensionState(data);
          return { success: false, banned: true, error: data.error };
        }
        if (data?.two_step_required) {
          setTwoStepChallenge({
            method: data.method,
            challengeToken: data.challengeToken,
            emailHint: data.emailHint || cleanEmail,
            unusedBackupCodesCount: data.unusedBackupCodesCount,
            otpSent: data.otpSent,
            otpUnavailableReason: data.otpUnavailableReason ?? null,
            emailMode: data.emailMode ?? undefined,
            linkSent: data.linkSent,
            linkAlreadyActive: data.linkAlreadyActive,
            linkChallengeId: data.linkChallengeId ?? null,
            cooldownSeconds: data.cooldownSeconds,
          });
          return { success: false, two_step_required: true };
        }
        if (res.ok && data?.success && data.session) {
          if (auth.currentUser && (!data.user?.id || auth.currentUser.uid !== data.user.id)) {
            await firebaseSignOut(auth).catch(() => {});
          }
          applyServerAuthPayload(data);
          if (data.profile && data.user?.id) {
            await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
          }
          return { success: true };
        }
        throw new Error(
          data?.error ||
            'Invalid email or password. If you signed up with Google, use Continue with Google or click Forgot Password.'
        );
      } finally {
        interactiveLoginRef.current = false;
      }
    } else {
      const res = await fetch('/api/auth/login-with-username', {
        method: 'POST',
        headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ identifier: cleanId, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 && data?.banned) {
        enterSuspensionState(data);
        return { success: false, banned: true, error: data.error };
      }
      if (data?.two_step_required) {
        setTwoStepChallenge({
          method: data.method,
          challengeToken: data.challengeToken,
          emailHint: data.emailHint || null,
          unusedBackupCodesCount: data.unusedBackupCodesCount,
          otpSent: data.otpSent,
          otpUnavailableReason: data.otpUnavailableReason ?? null,
          emailMode: data.emailMode ?? undefined,
          linkSent: data.linkSent,
          linkAlreadyActive: data.linkAlreadyActive,
          linkChallengeId: data.linkChallengeId ?? null,
          cooldownSeconds: data.cooldownSeconds,
        });
        return { success: false, two_step_required: true };
      }
      if (!res.ok || !data?.success) {
        const knownEmail = lookupKnownEmailForUsername(cleanId);
        if (knownEmail) {
          interactiveLoginRef.current = true;
          try {
            const cred = await signInWithEmailAndPassword(auth, knownEmail, password);
            const resolved = await resolveFirebaseUser(cred.user, {
              interactive: true,
              provider: 'password',
            });
            if (resolved?.two_step_required) {
              return { success: false, two_step_required: true };
            }
            return { success: true };
          } catch (fbErr: any) {
            const code = fbErr?.code || '';
            if (code === 'auth/too-many-requests') {
              throw new Error('Too many failed attempts. Please wait a moment or reset your password.');
            }
            if (code === 'auth/user-disabled') {
              throw new Error('This account has been disabled.');
            }
          } finally {
            interactiveLoginRef.current = false;
          }
        }
        throw new Error(data?.error || 'Invalid username or password.');
      }

      if (data.isFirebaseAccount && data.email && !data.localPasswordVerified) {
        interactiveLoginRef.current = true;
        try {
          if (data.session?.access_token) {
            setStoredToken(data.session.access_token);
          }
          const cred = await signInWithEmailAndPassword(auth, data.email, password);
          const resolved = await resolveFirebaseUser(cred.user, {
            interactive: true,
            provider: 'password',
          });
          if (resolved?.two_step_required) {
            return { success: false, two_step_required: true };
          }
          return { success: true };
        } catch (fbErr: any) {
          // If server verified local SQLite password (e.g. set via Set password), fall through cleanly if session issued
          if (!data.session) {
            throw fbErr;
          }
        } finally {
          interactiveLoginRef.current = false;
        }
      }

      if (data.session) {
        if (auth.currentUser && (!data.user?.id || auth.currentUser.uid !== data.user.id)) {
          await firebaseSignOut(auth).catch(() => {});
        }
        applyServerAuthPayload(data);
        if (data.profile && data.user?.id) {
          await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
        }
        return { success: true };
      }
      throw new Error('Could not complete sign-in. Please try again.');
    }
  };

  const completeTwoStepLogin = useCallback(
    async (code: string, isBackupCode: boolean) => {
      if (!twoStepChallenge) {
        throw new Error('2-step verification session expired. Please log in again.');
      }
      const data = await verifyTwoStepChallengeApi(twoStepChallenge.challengeToken, code, isBackupCode);
      if (data?.banned) {
        setTwoStepChallenge(null);
        enterSuspensionState(data);
        return { success: false, banned: true };
      }
      setTwoStepChallenge(null);
      if (auth.currentUser && (!data?.user?.id || auth.currentUser.uid !== data.user.id)) {
        await firebaseSignOut(auth).catch(() => {});
      }
      applyServerAuthPayload(data);
      if (data?.profile && data?.user?.id && data?.session?.access_token) {
        await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
      }
      return { success: true };
    },
    [applyServerAuthPayload, enterSuspensionState, loadSelfMetaAndSyncLocation, twoStepChallenge]
  );

  const completeTwoStepGoogleLogin = useCallback(
    async (idToken: string) => {
      if (!twoStepChallenge) {
        throw new Error('2-step verification session expired. Please log in again.');
      }
      const data = await verifyTwoStepGoogleApi(twoStepChallenge.challengeToken, idToken);
      if (data?.banned) {
        setTwoStepChallenge(null);
        enterSuspensionState(data);
        return { success: false, banned: true };
      }
      setTwoStepChallenge(null);
      applyServerAuthPayload(data);
      if (data?.profile && data?.user?.id && data?.session?.access_token) {
        await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
      }
      return { success: true };
    },
    [applyServerAuthPayload, enterSuspensionState, loadSelfMetaAndSyncLocation, twoStepChallenge]
  );

  const checkTwoStepLinkLogin = useCallback(
    async (challengeId: string): Promise<{ verified: boolean; expired?: boolean; banned?: boolean }> => {
      if (!twoStepChallenge) {
        return { verified: false, expired: true };
      }
      const data = await checkTwoStepLinkStatusApi(twoStepChallenge.challengeToken, challengeId);
      if (data?.banned) {
        setTwoStepChallenge(null);
        enterSuspensionState(data);
        return { verified: false, banned: true };
      }
      if (data?.verified && data?.session) {
        setTwoStepChallenge(null);
        applyServerAuthPayload(data);
        if (data?.profile && data?.user?.id && data?.session?.access_token) {
          await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
        }
        return { verified: true };
      }
      return { verified: false, expired: Boolean(data?.expired) };
    },
    [applyServerAuthPayload, enterSuspensionState, loadSelfMetaAndSyncLocation, twoStepChallenge]
  );

  const resendTwoStepLink = useCallback(async () => {
    if (!twoStepChallenge) {
      throw new Error('2-step verification session expired. Please log in again.');
    }
    const data = await resendTwoStepLinkApi(twoStepChallenge.challengeToken);
    setTwoStepChallenge((prev) =>
      prev
        ? {
            ...prev,
            emailMode: 'verification_link',
            linkSent: true,
            linkChallengeId: data.linkChallengeId ?? prev.linkChallengeId ?? null,
            cooldownSeconds: data.cooldownSeconds ?? 60,
            otpSent: false,
          }
        : prev
    );
    return data;
  }, [twoStepChallenge]);

  const resendTwoStepOtp = useCallback(async () => {
    if (!twoStepChallenge) {
      throw new Error('2-step verification session expired. Please log in again.');
    }
    const res = await resendTwoStepOtpApi(twoStepChallenge.challengeToken);
    if (res?.mode === 'verification_link' && res.linkChallengeId) {
      setTwoStepChallenge((prev) =>
        prev
          ? {
              ...prev,
              emailMode: 'verification_link',
              linkSent: true,
              linkChallengeId: res.linkChallengeId ?? null,
              cooldownSeconds: res.cooldownSeconds ?? 60,
              otpSent: false,
            }
          : prev
      );
    }
    return res;
  }, [twoStepChallenge]);

  const clearTwoStepChallenge = useCallback(() => {
    setTwoStepChallenge(null);
    setAuthError(null);
  }, []);

  const loginWithPasskey = useCallback(async () => {
    setAuthError(null);
    const { challengeId, options } = await startPasskeyLoginApi();
    const assertion = await authenticatePasskeyClient(options);
    const vaultToken = assertion?.id ? getPasskeyVaultToken(String(assertion.id)) : null;
    const data = await finishPasskeyLoginApi(challengeId, assertion, vaultToken);
    if (data?.banned) {
      enterSuspensionState(data);
      return { success: false, banned: true, error: data.error };
    }
    setTwoStepChallenge(null);
    if (auth.currentUser && (!data?.user?.id || auth.currentUser.uid !== data.user.id)) {
      await firebaseSignOut(auth).catch(() => {});
    }
    applyServerAuthPayload(data);
    if (data?.profile && data?.user?.id && data?.session?.access_token) {
      await loadSelfMetaAndSyncLocation(data.user.id, data.session.access_token);
    }
    return { success: true };
  }, [applyServerAuthPayload, enterSuspensionState, loadSelfMetaAndSyncLocation]);

  const refreshSavedLoginHint = useCallback(() => {
    setSavedLoginHint(getSavedLoginHint());
  }, []);

  const sendPasswordResetLink = async (identifier: string) => {
    setAuthError(null);
    const cleanId = identifier.trim();
    if (!cleanId) {
      throw new Error('Please enter your email address or username.');
    }

    if (cleanId.includes('@')) {
      const cleanEmail = cleanId.toLowerCase();
      try {
        await sendPasswordResetEmail(auth, cleanEmail);
      } catch (err: any) {
        if (err?.code === 'auth/invalid-email') {
          throw new Error('Please enter a valid email address.');
        }
        if (err?.code === 'auth/too-many-requests') {
          throw new Error('Too many reset requests. Please try again in a few minutes.');
        }
      }
      return {
        success: true,
        message: 'If an account exists for this email, a password reset link has been sent to your inbox.',
      };
    }

    const knownEmail = lookupKnownEmailForUsername(cleanId);
    if (knownEmail) {
      await sendPasswordResetEmail(auth, knownEmail).catch(() => {});
    }

    const res = await fetch('/api/auth/forgot-password', {
      method: 'POST',
      headers: buildAuthHeaders(null, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ identifier: cleanId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !knownEmail) {
      throw new Error(data?.error || 'Could not send password reset link.');
    }
    return {
      success: true,
      message:
        data?.message ||
        'If an account matches that username, a password reset link has been sent to its registered email.',
    };
  };

  const needsCompleteProfile = Boolean(
    user &&
      !needsOnboarding &&
      profile &&
      !selfMetaLoading &&
      selfMeta !== null &&
      !selfMeta.profileCompleted
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onTokenRefresh = (e: Event) => {
      const nextToken = (e as CustomEvent<{ token?: string }>)?.detail?.token;
      if (nextToken) {
        setSession((prev) => (prev ? { ...prev, access_token: nextToken } : prev));
      }
    };
    window.addEventListener('liveconnect_session_token_refreshed', onTokenRefresh);
    return () => {
      window.removeEventListener('liveconnect_session_token_refreshed', onTokenRefresh);
    };
  }, []);

  const updateBubbleStyle = useCallback(
    async (id: string): Promise<string> => {
      const uid = profileRef.current?.id || user?.id || null;
      const savedId = await saveMyBubbleStyle(id, uid);
      if (profileRef.current) {
        updateProfileState({
          ...profileRef.current,
          bubble_style: savedId,
          updated_at: new Date().toISOString(),
        });
      }
      return savedId;
    },
    [updateProfileState, user?.id]
  );

  return {
    user,
    profile,
    session,
    loading,
    authError,
    setAuthError,
    signInWithGoogle,
    getSignupVerificationStatus,
    precheckSignupDetails,
    sendSignupOtp,
    verifySignupOtp,
    signUpWithEmailOtp,
    checkEmailLinkVerification,
    resendEmailVerificationLink,
    getVerifyLinkCooldownSeconds,
    signInWithEmailOrUsername,
    sendPasswordResetLink,
    loginWithTruecaller,
    applyServerAuthPayload,
    signOut,
    needsOnboarding,
    needsCompleteProfile,
    needsEmailLinkVerification,
    pendingVerificationEmail,
    initialLinkSendError,
    selfMeta,
    selfMetaLoading,
    onboardingUser,
    profileCheckPending,
    bannedUntilDate,
    suspensionInfo,
    restoredNoticePending,
    acknowledgeRestored,
    completeOnboarding,
    completeRequiredProfile,
    updatePrivateDetails,
    updatePrivacyAndFriendSettings,
    updateProfile,
    updateBubbleStyle,
    refreshProfile,
    twoStepChallenge,
    completeTwoStepLogin,
    completeTwoStepGoogleLogin,
    checkTwoStepLinkLogin,
    resendTwoStepLink,
    resendTwoStepOtp,
    clearTwoStepChallenge,
    loginWithPasskey,
    savedLoginHint,
    dismissSavedLoginHint,
    refreshSavedLoginHint,
  };
}

