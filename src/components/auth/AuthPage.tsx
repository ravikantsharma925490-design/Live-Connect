import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import {
  GoogleAuthProvider,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import { isGoogleCancelError, signInWithGoogleAuto } from '@/src/lib/googleAuthClient';
import {
  AlertCircle,
  AtSign,
  Camera,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MailCheck,
  Phone,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  User,
  ArrowLeft,
  Fingerprint,
  X,
  Smartphone,
  Download,
  Monitor,
} from 'lucide-react';
import { useLanguage } from '@/src/lib/LanguageContext';
import { isDesktopWindowsBrowser, isPWAInstalled } from '@/src/lib/platform';
import { getIsolatedStepUpAuth } from '@/src/lib/firebase/client';
import { TermsAgreementModal } from '@/src/components/legal/TermsAgreementModal';
const LegalModal = lazy(() =>
  import('@/src/components/legal/LegalModal').then((m) => ({ default: m.LegalModal }))
);
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';
import { WORLD_COUNTRIES } from '@/src/lib/worldData';
import { PHONE_COUNTRIES } from '@/src/lib/phoneCountries';
import { checkUsernameAvailability, generateUniqueUsernameSuggestion } from '@/src/hooks/useAuth';
import { compressProfileImageIfNeeded } from '@/src/lib/cloudinaryClient';
import { validateTextAgainstBannedWords } from '@/src/lib/bannedWordsCheck';
import { VerifyEmailOtpScreen } from '@/src/components/auth/VerifyEmailOtpScreen';
import { isPasskeySupportedOnDevice } from '@/src/lib/passkeyClient';
import { SavedLoginHint, TwoStepChallengePayload } from '@/src/types';
import { getAvatarColor, getInitials } from '@/src/lib/utils';
import { BACK_PRIORITY, useBackHandler } from '@/src/lib/backNavigation';

// Set to the live Microsoft Store listing URL once published (empty = uses browser PWA install prompt)
export const MICROSOFT_STORE_URL = '';

type AuthMode = 'login' | 'signup';

interface PendingOtpSignup {
  email: string;
  password: string;
  username: string;
  displayName: string;
  country: string;
  bio: string;
  gender: string;
  avatarUrl?: string;
  phoneNumber: string;
  countryDialCode: string;
  age: number;
  initialCooldownSeconds: number;
  alreadyActiveNotice: boolean;
  otpVerifiedToken?: string;
}

interface AuthPageProps {
  onGoogleSignIn?: (payload?: { credential?: string; accessToken?: string }) => Promise<any>;
  onEmailOrUsernameLogin?: (identifier: string, password: string) => Promise<any>;
  onGetSignupVerificationStatus?: () => Promise<{
    mode: 'otp' | 'verification_link';
    smtpConfigured: boolean;
    limitReached: boolean;
    dailyUsed: number;
    dailyLimit: number;
    remaining: number;
  }>;
  onPrecheckSignupDetails?: (details: {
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
  }) => Promise<any>;
  onSendSignupOtp?: (email: string) => Promise<{
    success: boolean;
    mode?: 'otp' | 'verification_link';
    alreadyActive?: boolean;
    cooldownSeconds?: number;
    remainingSeconds?: number;
    linkModeToken?: string;
    reason?: string;
    dailyUsed?: number;
    dailyLimit?: number;
  }>;
  onVerifySignupOtp?: (email: string, otpCode: string) => Promise<{ success: boolean; otpToken: string }>;
  onSignUpWithEmailOtp?: (details: {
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
  }) => Promise<any>;
  onSendPasswordResetLink?: (identifier: string) => Promise<{ success: boolean; message: string }>;
  onPasskeySignIn?: () => Promise<any>;
  twoStepChallenge?: TwoStepChallengePayload | null;
  onVerifyTwoStep?: (code: string, isBackupCode: boolean) => Promise<any>;
  onVerifyTwoStepGoogle?: (idToken: string) => Promise<any>;
  onCheckTwoStepLink?: (
    challengeId: string
  ) => Promise<{ verified: boolean; expired?: boolean; banned?: boolean }>;
  onResendTwoStepLink?: () => Promise<{
    success: boolean;
    linkChallengeId?: string;
    cooldownSeconds?: number;
  }>;
  onResendTwoStepOtp?: () => Promise<any>;
  onCancelTwoStep?: () => void;
  savedLoginHint?: SavedLoginHint | null;
  onDismissSavedLoginHint?: () => void;
  canPromptInstall?: boolean;
  onInstallApp?: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  authError: string | null;
  clearError: () => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({
  onGoogleSignIn,
  onEmailOrUsernameLogin,
  onPrecheckSignupDetails,
  onSendSignupOtp,
  onVerifySignupOtp,
  onSignUpWithEmailOtp,
  onSendPasswordResetLink,
  onPasskeySignIn,
  twoStepChallenge,
  onVerifyTwoStep,
  onVerifyTwoStepGoogle,
  onCheckTwoStepLink,
  onResendTwoStepLink,
  onResendTwoStepOtp,
  onCancelTwoStep,
  savedLoginHint,
  onDismissSavedLoginHint,
  canPromptInstall = false,
  onInstallApp,
  authError,
  clearError,
}) => {
  const { currentLanguage, openLanguageModal, t } = useLanguage();

  const [mode, setMode] = useState<AuthMode>('login');
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  // Shared UI state
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [showWindowsInstallHint, setShowWindowsInstallHint] = useState(false);

  // Terms & Legal modals
  const [agreedTerms, setAgreedTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [pendingGoogleAfterTerms, setPendingGoogleAfterTerms] = useState(false);
  const [pendingPasskeyAfterTerms, setPendingPasskeyAfterTerms] = useState(false);
  const [legalDocModal, setLegalDocModal] = useState<{
    isOpen: boolean;
    tab: 'terms' | 'privacy';
  }>({
    isOpen: false,
    tab: 'terms',
  });

  // Login state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Passkey & 2-step state
  const [passkeySupported, setPasskeySupported] = useState<boolean>(false);
  const [isAndroidNative, setIsAndroidNative] = useState<boolean>(false);
  const [passkeyLoading, setPasskeyLoading] = useState<boolean>(false);
  const [twoStepCode, setTwoStepCode] = useState<string>('');
  const [twoStepUseBackup, setTwoStepUseBackup] = useState<boolean>(false);
  const [twoStepShowPass, setTwoStepShowPass] = useState<boolean>(false);
  const [twoStepLoading, setTwoStepLoading] = useState<boolean>(false);
  const [twoStepResending, setTwoStepResending] = useState<boolean>(false);
  const [twoStepLinkChallengeId, setTwoStepLinkChallengeId] = useState<string | null>(null);
  const [twoStepLinkChecking, setTwoStepLinkChecking] = useState<boolean>(false);
  const [twoStepLinkCooldown, setTwoStepLinkCooldown] = useState<number>(0);

  // Forgot password state
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetSending, setResetSending] = useState(false);

  // Sign Up state (Email + Password + Full Inline Profile; verification happens on next page)
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [pendingOtpSignup, setPendingOtpSignup] = useState<PendingOtpSignup | null>(null);

  // Profile fields inline on Sign Up
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [country, setCountry] = useState('India');
  const [countryDialCode, setCountryDialCode] = useState('+91');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [age, setAge] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [gender, setGender] = useState('');
  const [bio, setBio] = useState('Hey there! I am using LiveConnect.');

  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [suggestingUsername, setSuggestingUsername] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const blobPreviewRef = useRef<string | null>(null);

  useBackHandler(
    legalDocModal.isOpen || showTermsModal,
    () => {
      if (legalDocModal.isOpen) {
        setLegalDocModal({ isOpen: false, tab: 'terms' });
      } else if (showTermsModal) {
        setShowTermsModal(false);
        setPendingGoogleAfterTerms(false);
        setPendingPasskeyAfterTerms(false);
      }
    },
    BACK_PRIORITY.TOP_OVERLAY
  );

  useBackHandler(
    Boolean(twoStepChallenge) && !legalDocModal.isOpen && !showTermsModal,
    () => {
      onCancelTwoStep?.();
    },
    BACK_PRIORITY.SUB_MODE
  );

  useBackHandler(
    Boolean(pendingOtpSignup) && !twoStepChallenge && !legalDocModal.isOpen && !showTermsModal,
    () => {
      setPendingOtpSignup(null);
    },
    BACK_PRIORITY.SUB_MODE
  );

  useBackHandler(
    showForgotPassword && !pendingOtpSignup && !twoStepChallenge && !legalDocModal.isOpen && !showTermsModal,
    () => {
      setShowForgotPassword(false);
      setLocalError(null);
      setStatusNotice(null);
    },
    BACK_PRIORITY.SUB_MODE
  );

  const revokeBlobPreview = () => {
    if (blobPreviewRef.current) {
      URL.revokeObjectURL(blobPreviewRef.current);
      blobPreviewRef.current = null;
    }
  };

  useEffect(() => {
    void isPasskeySupportedOnDevice().then((res) => {
      setPasskeySupported(res.supported);
      setIsAndroidNative(res.isAndroidNative);
    });
    return () => revokeBlobPreview();
  }, []);

  useEffect(() => {
    if (twoStepChallenge) {
      setTwoStepCode('');
      setTwoStepUseBackup(false);
      setTwoStepShowPass(false);
      setTwoStepLinkChallengeId(twoStepChallenge.linkChallengeId || null);
      setTwoStepLinkCooldown(
        twoStepChallenge.emailMode === 'verification_link' && twoStepChallenge.linkSent
          ? Math.max(0, Number(twoStepChallenge.cooldownSeconds || 0))
          : 0
      );
      setLocalError(null);
      setStatusNotice(null);
    } else {
      setTwoStepLinkChallengeId(null);
      setTwoStepLinkCooldown(0);
    }
  }, [twoStepChallenge]);

  useEffect(() => {
    if (twoStepLinkCooldown <= 0) return;
    const timer = setInterval(() => {
      setTwoStepLinkCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [twoStepLinkCooldown]);

  useEffect(() => {
    if (
      !twoStepChallenge ||
      twoStepUseBackup ||
      twoStepChallenge.method !== 'email' ||
      twoStepChallenge.emailMode !== 'verification_link' ||
      !twoStepLinkChallengeId ||
      !onCheckTwoStepLink
    ) {
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await onCheckTwoStepLink(twoStepLinkChallengeId);
        if (cancelled) return;
        if (res?.expired) {
          setLocalError(
            t(
              'security.verificationLinkExpired',
              'This verification link expired. Please send a new confirmation link.'
            )
          );
          setTwoStepLinkChallengeId(null);
        }
      } catch {
        // Ignore transient network failures while polling
      }
    };

    const interval = setInterval(poll, 2500);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void poll();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [
    onCheckTwoStepLink,
    t,
    twoStepChallenge,
    twoStepLinkChallengeId,
    twoStepUseBackup,
  ]);

  // Live username availability check during Sign Up
  useEffect(() => {
    if (mode !== 'signup') return;
    const clean = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!clean) {
      setUsernameAvailable(null);
      setUsernameError(null);
      return;
    }
    if (clean.length < 3) {
      setUsernameAvailable(false);
      setUsernameError('Username must be at least 3 characters.');
      return;
    }

    setCheckingUsername(true);
    setUsernameError(null);

    const timer = setTimeout(async () => {
      try {
        const check = await checkUsernameAvailability(clean);
        if (check.available) {
          setUsernameAvailable(true);
          setUsernameError(null);
        } else {
          setUsernameAvailable(false);
          setUsernameError(check.message || 'Username is already taken.');
        }
      } catch {
        setUsernameAvailable(null);
      } finally {
        setCheckingUsername(false);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [username, mode]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setShowForgotPassword(false);
    setPendingOtpSignup(null);
    setLocalError(null);
    setStatusNotice(null);
    setPopupBlocked(false);
    clearError();
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile) return;
    e.target.value = '';

    setUploadingPhoto(true);
    setLocalError(null);
    const previousAvatarUrl = avatarUrl;

    try {
      const file = await compressProfileImageIfNeeded(rawFile);
      if (file.size > 1 * 1024 * 1024) {
        setLocalError('Profile picture size must be 1 MB or less.');
        setUploadingPhoto(false);
        return;
      }

      revokeBlobPreview();
      const localPreviewUrl = URL.createObjectURL(file);
      blobPreviewRef.current = localPreviewUrl;
      setAvatarUrl(localPreviewUrl);

      // Keep compressed image as a local data URL during pre-login signup;
      // /api/auth/signup/complete uploads it to Cloudinary/B2 after authentication.
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected photo.'));
        reader.readAsDataURL(file);
      });
      if (!dataUrl.startsWith('data:image/')) {
        throw new Error('Please choose a valid image file.');
      }
      setAvatarUrl(dataUrl);
      revokeBlobPreview();
    } catch (err: any) {
      setAvatarUrl(previousAvatarUrl);
      revokeBlobPreview();
      setLocalError(err?.message || 'Failed to upload profile photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const executeGoogleSignIn = async () => {
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setPopupBlocked(false);
    setGoogleLoading(true);
    try {
      if (onGoogleSignIn) {
        const res = await onGoogleSignIn();
        if (res && res.success === false) {
          if (res.two_step_required) {
            return;
          }
          if (res.popupBlocked) {
            setPopupBlocked(true);
          }
          setLocalError(res.error || 'Google Sign-in could not be completed. Please try again.');
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Google Sign-in failed. Please try again.';
      if (msg.toLowerCase().includes('pop-up') || msg.toLowerCase().includes('popup')) {
        setPopupBlocked(true);
      }
      setLocalError(msg);
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleGoogleClick = async () => {
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    if (!agreedTerms) {
      setPendingGoogleAfterTerms(true);
      setShowTermsModal(true);
      return;
    }
    await executeGoogleSignIn();
  };

  const executePasskeySignIn = async () => {
    if (!onPasskeySignIn) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setPasskeyLoading(true);
    try {
      const res = await onPasskeySignIn();
      if (res && res.success === false && res.error) {
        setLocalError(res.error);
      }
    } catch (err: any) {
      setLocalError(err?.message || t('auth.passkeyFailed', 'Passkey sign-in could not be completed.'));
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handlePasskeyClick = async () => {
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    if (!agreedTerms) {
      setPendingPasskeyAfterTerms(true);
      setShowTermsModal(true);
      return;
    }
    await executePasskeySignIn();
  };

  const handleTwoStepSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onVerifyTwoStep) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    if (!twoStepCode.trim()) {
      setLocalError(t('security.enterVerificationValue', 'Please enter your verification code.'));
      return;
    }
    setTwoStepLoading(true);
    try {
      await onVerifyTwoStep(twoStepCode.trim(), twoStepUseBackup);
    } catch (err: any) {
      setLocalError(err?.message || t('security.twoStepFailed', 'Verification failed.'));
    } finally {
      setTwoStepLoading(false);
    }
  };

  const handleTwoStepGoogleVerify = async () => {
    if (!onVerifyTwoStepGoogle) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setTwoStepLoading(true);
    const isolatedAuth = getIsolatedStepUpAuth();
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithGoogleAuto(isolatedAuth, provider);
      const idToken = await cred.user.getIdToken(true);
      await firebaseSignOut(isolatedAuth).catch(() => {});
      await onVerifyTwoStepGoogle(idToken);
    } catch (err: any) {
      await firebaseSignOut(isolatedAuth).catch(() => {});
      if (isGoogleCancelError(err)) {
        setLocalError(t('security.googlePopupClosed', 'Google confirmation was cancelled.'));
      } else {
        setLocalError(err?.message || t('security.googleVerifyFailed', 'Could not verify with Google.'));
      }
    } finally {
      setTwoStepLoading(false);
    }
  };

  const handleManualTwoStepLinkCheck = async () => {
    if (!onCheckTwoStepLink || !twoStepLinkChallengeId) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setTwoStepLinkChecking(true);
    try {
      const res = await onCheckTwoStepLink(twoStepLinkChallengeId);
      if (res?.expired) {
        setLocalError(
          t(
            'security.verificationLinkExpired',
            'This verification link expired. Please send a new confirmation link.'
          )
        );
        setTwoStepLinkChallengeId(null);
      } else if (!res?.verified && !res?.banned) {
        setStatusNotice(
          t(
            'security.linkNotClickedYet',
            'Not verified yet. Please click the confirmation link in your email inbox first.'
          )
        );
      }
    } catch (err: any) {
      setLocalError(err?.message || t('security.linkCheckFailed', 'Could not check verification status.'));
    } finally {
      setTwoStepLinkChecking(false);
    }
  };

  const handleResendTwoStepLinkClick = async () => {
    if (!onResendTwoStepLink) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setTwoStepResending(true);
    try {
      const res = await onResendTwoStepLink();
      if (res.linkChallengeId) {
        setTwoStepLinkChallengeId(res.linkChallengeId);
      }
      setTwoStepLinkCooldown(Math.max(0, Number(res.cooldownSeconds || 60)));
      setStatusNotice(
        t('security.verificationLinkSent', 'A confirmation link was sent to your email address.')
      );
    } catch (err: any) {
      if (err?.retryAfterSeconds) {
        setTwoStepLinkCooldown(Math.max(1, Number(err.retryAfterSeconds)));
      }
      setLocalError(err?.message || t('security.linkSendFailed', 'Could not send confirmation link.'));
    } finally {
      setTwoStepResending(false);
    }
  };

  const handleContinueAsSavedHint = async () => {
    if (!savedLoginHint) return;
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    if (savedLoginHint.provider === 'google') {
      await handleGoogleClick();
    } else {
      setLoginIdentifier(savedLoginHint.email || savedLoginHint.username || '');
      setTimeout(() => passwordInputRef.current?.focus(), 50);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setPopupBlocked(false);

    if (!loginIdentifier.trim() || !loginPassword) {
      setLocalError('Please enter your email or username and password.');
      return;
    }
    if (!agreedTerms) {
      setLocalError(
        t('auth.mustAgreeTerms', 'Please agree to the Terms of Use and Privacy Policy to continue.')
      );
      return;
    }

    setLoading(true);
    try {
      if (onEmailOrUsernameLogin) {
        const res = await onEmailOrUsernameLogin(loginIdentifier.trim(), loginPassword);
        if (res && res.success === false && res.error) {
          setLocalError(res.error);
        }
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Could not log in. Please check your credentials.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setLocalError(null);
    setStatusNotice(null);

    const target = resetIdentifier.trim();
    if (!target) {
      setLocalError('Please enter your registered email or username.');
      return;
    }

    setResetSending(true);
    try {
      if (onSendPasswordResetLink) {
        const res = await onSendPasswordResetLink(target);
        setStatusNotice(
          res.message ||
            'If an account matches that email or username, a password reset link has been sent.'
        );
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to send password reset link.');
    } finally {
      setResetSending(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setLocalError(null);
    setStatusNotice(null);
    setPopupBlocked(false);

    const cleanEmail = signupEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }
    if (!signupPassword || signupPassword.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }
    if (!displayName.trim()) {
      setLocalError('Display Name is required.');
      return;
    }
    const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanUser || cleanUser.length < 3) {
      setUsernameError('Username must be at least 3 characters (letters, numbers, underscores).');
      setLocalError('Please choose a valid username (3+ characters).');
      return;
    }
    if (!gender) {
      setLocalError('Please select your gender.');
      return;
    }
    if (!country) {
      setLocalError('Please select your country.');
      return;
    }
    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      setLocalError('Please enter a valid phone number.');
      return;
    }
    const parsedAge = Number(age);
    if (!age.trim() || !Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      setLocalError('Please enter a valid age.');
      return;
    }
    if (parsedAge < 18) {
      setLocalError('LiveConnect is only for people aged 18 and above');
      return;
    }
    if (!ageConfirmed) {
      setLocalError('Please confirm that you are 18 or older.');
      return;
    }
    if (!agreedTerms) {
      setLocalError(
        t('auth.mustAgreeTerms', 'Please agree to the Terms of Use and Privacy Policy to continue.')
      );
      return;
    }

    setLoading(true);
    try {
      const wordCheck = await validateTextAgainstBannedWords(`${displayName.trim()} ${cleanUser} ${bio.trim()}`);
      if (wordCheck.blocked) {
        setLocalError(wordCheck.errorMessage || 'One of your fields contains a restricted word.');
        setLoading(false);
        return;
      }
      const uCheck = await checkUsernameAvailability(cleanUser);
      if (!uCheck.available) {
        setUsernameAvailable(false);
        setUsernameError(uCheck.message || 'Username is already taken.');
        setLocalError(uCheck.message || 'Username is already taken.');
        setLoading(false);
        return;
      }

      if (onPrecheckSignupDetails) {
        await onPrecheckSignupDetails({
          email: cleanEmail,
          username: cleanUser,
          displayName: displayName.trim(),
          country,
          bio: bio.trim(),
          gender,
          phoneNumber: phoneNumber.trim(),
          countryDialCode,
          age: parsedAge,
          ageConfirmed: true,
        });
      }

      const baseDetails = {
        email: cleanEmail,
        password: signupPassword,
        username: cleanUser,
        displayName: displayName.trim(),
        country,
        bio: bio.trim(),
        gender,
        avatarUrl: avatarUrl.trim() || undefined,
        phoneNumber: phoneNumber.trim(),
        countryDialCode,
        age: parsedAge,
      };

      if (onSendSignupOtp) {
        const res = await onSendSignupOtp(cleanEmail);
        if (res?.mode === 'verification_link') {
          if (onSignUpWithEmailOtp) {
            await onSignUpWithEmailOtp({
              ...baseDetails,
              verificationMode: 'link',
              linkModeToken: res.linkModeToken,
              ageConfirmed: true,
            });
          }
          return;
        }

        const initialSeconds = Math.max(1, Math.floor(res?.remainingSeconds ?? res?.cooldownSeconds ?? 600));
        setPendingOtpSignup({
          ...baseDetails,
          initialCooldownSeconds: initialSeconds,
          alreadyActiveNotice: Boolean(res?.alreadyActive),
        });
        return;
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Could not create your account. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (mode === 'signup' && pendingOtpSignup) {
    return (
      <VerifyEmailOtpScreen
        email={pendingOtpSignup.email}
        initialCooldownSeconds={pendingOtpSignup.initialCooldownSeconds}
        alreadyActiveNotice={pendingOtpSignup.alreadyActiveNotice}
        onVerifyAndCreate={async (code) => {
          if (!onVerifySignupOtp || !onSignUpWithEmailOtp) return;
          let token = pendingOtpSignup.otpVerifiedToken;
          if (!token) {
            const verifyRes = await onVerifySignupOtp(pendingOtpSignup.email, code);
            token = verifyRes.otpToken;
            setPendingOtpSignup((prev) => (prev ? { ...prev, otpVerifiedToken: token } : prev));
          }
          await onSignUpWithEmailOtp({
            email: pendingOtpSignup.email,
            password: pendingOtpSignup.password,
            verificationMode: 'otp',
            otpToken: token,
            username: pendingOtpSignup.username,
            displayName: pendingOtpSignup.displayName,
            country: pendingOtpSignup.country,
            bio: pendingOtpSignup.bio,
            gender: pendingOtpSignup.gender,
            avatarUrl: pendingOtpSignup.avatarUrl,
            phoneNumber: pendingOtpSignup.phoneNumber,
            countryDialCode: pendingOtpSignup.countryDialCode,
            age: pendingOtpSignup.age,
            ageConfirmed: true,
          });
        }}
        onResendOtp={async () => {
          if (!onSendSignupOtp) return { mode: 'otp', cooldownSeconds: 600 };
          return await onSendSignupOtp(pendingOtpSignup.email);
        }}
        onSwitchedToLinkMode={async (token) => {
          if (!onSignUpWithEmailOtp) return;
          await onSignUpWithEmailOtp({
            email: pendingOtpSignup.email,
            password: pendingOtpSignup.password,
            verificationMode: 'link',
            linkModeToken: token,
            username: pendingOtpSignup.username,
            displayName: pendingOtpSignup.displayName,
            country: pendingOtpSignup.country,
            bio: pendingOtpSignup.bio,
            gender: pendingOtpSignup.gender,
            avatarUrl: pendingOtpSignup.avatarUrl,
            phoneNumber: pendingOtpSignup.phoneNumber,
            countryDialCode: pendingOtpSignup.countryDialCode,
            age: pendingOtpSignup.age,
            ageConfirmed: true,
          });
        }}
        onBack={() => {
          setPendingOtpSignup(null);
          setLocalError(null);
          setStatusNotice(null);
        }}
      />
    );
  }

  const activeError = localError || authError;
  const isBusy = loading || googleLoading || passkeyLoading || twoStepLoading;

  const inputBaseClass =
    'w-full h-11 rounded-xl bg-neutral-950/75 border border-neutral-800 text-white placeholder:text-neutral-500 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/70 focus:border-sky-500 transition-all';

  return (
    <div className="min-h-screen-safe w-full bg-neutral-950 text-white relative overflow-y-auto flex flex-col items-center justify-center px-4 pt-16 pb-10 sm:py-10">
      {/* Subtle Ambient Brand Glow */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[34rem] h-[24rem] bg-sky-500/10 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-fuchsia-600/8 rounded-full blur-3xl" />
      </div>

      {/* Language Selector Top Right */}
      <div className="fixed top-4 end-4 z-30">
        <button
          type="button"
          onClick={openLanguageModal}
          className="min-h-[40px] flex items-center gap-2 px-3.5 py-2 rounded-xl bg-neutral-900/90 border border-neutral-800 text-neutral-300 hover:text-white text-xs font-semibold backdrop-blur-md transition-colors hover:border-neutral-700 cursor-pointer shadow-lg"
        >
          <span>{currentLanguage.flag}</span>
          <span>{currentLanguage.nativeName}</span>
        </button>
      </div>

      <div
        className={`w-full transition-all duration-300 relative z-10 ${
          mode === 'signup' ? 'max-w-2xl' : 'max-w-[440px]'
        }`}
      >
        <div className="rounded-3xl bg-neutral-900/90 border border-neutral-800/90 backdrop-blur-xl p-6 sm:p-8 shadow-2xl space-y-6">
          {/* App Logo & Brand Header */}
          <div className="text-center space-y-3">
            <div className="relative mx-auto w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center">
              <div
                className="absolute -inset-2.5 rounded-full blur-xl opacity-70 pointer-events-none"
                style={{
                  background:
                    'radial-gradient(circle, rgba(217,70,239,0.4) 0%, rgba(59,130,246,0.34) 50%, rgba(34,211,238,0.28) 78%, transparent 90%)',
                }}
              />
              <div
                className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl p-[1.5px] shadow-[0_0_24px_rgba(56,189,248,0.24)]"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(232,121,249,0.75) 0%, rgba(99,102,241,0.5) 50%, rgba(34,211,238,0.8) 100%)',
                }}
              >
                <div className="w-full h-full rounded-[14.5px] overflow-hidden bg-[#050814]">
                  <img
                    src="/assets/aistudio/Neon_LiveConnect_App_Icon_b1b5dd76.png"
                    alt="LiveConnect Logo"
                    className="w-full h-full object-cover select-none pointer-events-none"
                  />
                </div>
              </div>
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight">
                <span className="text-white">Live</span>
                <span className="bg-gradient-to-r from-fuchsia-400 via-sky-400 to-cyan-300 bg-clip-text text-transparent">
                  Connect
                </span>
              </h1>
              <p className="text-xs text-neutral-400 mt-1 font-medium">
                {mode === 'login'
                  ? showForgotPassword
                    ? 'Reset your password via email link'
                    : 'Welcome back — log in with email or username'
                  : 'Create your LiveConnect profile & verify your email'}
              </p>
            </div>
          </div>

          {/* Segmented Log In / Sign Up Switcher */}
          {!twoStepChallenge && (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-neutral-950/90 border border-neutral-800"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => switchMode('login')}
                disabled={isBusy}
                className={`min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer ${
                  mode === 'login'
                    ? 'bg-neutral-800 text-white shadow-sm border border-neutral-700/80'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {t('auth.logIn', 'Log In')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
                disabled={isBusy}
                className={`min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer ${
                  mode === 'signup'
                    ? 'bg-neutral-800 text-white shadow-sm border border-neutral-700/80'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {t('auth.signUp', 'Sign Up')}
              </button>
            </div>
          )}

          {/* Feedback Banners */}
          {activeError && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs leading-relaxed flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-2 flex-1">
                <div className="font-medium">{activeError}</div>
                {popupBlocked && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-neutral-900 hover:bg-neutral-100 font-bold text-[11px] transition-colors"
                  >
                    <span>Open in New Tab to Sign In</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}

          {statusNotice && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs leading-relaxed flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="font-medium">{statusNotice}</div>
            </div>
          )}

          {/* ==================== 2-STEP VERIFICATION CHALLENGE ==================== */}
          {twoStepChallenge && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-sky-500/10 border border-sky-500/25 space-y-1">
                <div className="flex items-center gap-2 text-xs font-bold text-sky-300">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>{t('security.twoStepTitle', '2-step verification')}</span>
                </div>
                <p className="text-xs text-neutral-300 leading-relaxed">
                  {twoStepUseBackup
                    ? t(
                        'security.enterBackupCodeDesc',
                        'Enter one of your single-use 8-character backup codes (example: ABCD-EFGH).'
                      )
                    : twoStepChallenge.method === 'google'
                      ? `${t('security.confirmWithGoogleSecondStep', 'Confirm your identity with Google')} ${
                          twoStepChallenge.emailHint ? `(${twoStepChallenge.emailHint})` : ''
                        } ${t('security.toFinishSigningIn', 'to finish signing in.')}`
                      : twoStepChallenge.method === 'email' &&
                          twoStepChallenge.emailMode === 'verification_link'
                        ? `${t(
                            'security.emailOtpLimitSwitchedToLink',
                            'Today’s 6-digit email code limit was reached. Open the confirmation link sent to'
                          )} ${twoStepChallenge.emailHint || t('security.yourEmail', 'your email')} ${t(
                            'security.toFinishSigningIn',
                            'to finish signing in.'
                          )}`
                        : twoStepChallenge.method === 'email'
                          ? `${t('security.enterEmailCodeSentTo', 'Enter the 6-digit code sent to')} ${
                              twoStepChallenge.emailHint || t('security.yourEmail', 'your email')
                            }.`
                          : twoStepChallenge.method === 'password'
                            ? t(
                                'security.enterAccountPasswordSecondStep',
                                'Confirm your account password to finish signing in.'
                              )
                            : t('security.enterTotpCodeDesc', 'Enter the 6-digit code from your authenticator app.')}
                </p>
              </div>

              {!twoStepUseBackup && twoStepChallenge.method === 'google' ? (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={twoStepLoading}
                    onClick={handleTwoStepGoogleVerify}
                    className="w-full h-12 rounded-xl bg-white hover:bg-neutral-100 disabled:opacity-50 text-neutral-900 font-bold text-sm shadow-lg transition-all cursor-pointer flex items-center justify-center gap-2.5"
                  >
                    {twoStepLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-neutral-800" />
                    ) : (
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        />
                      </svg>
                    )}
                    <span>{t('auth.continueWithGoogle', 'Continue with Google')}</span>
                  </button>
                </div>
              ) : !twoStepUseBackup &&
                twoStepChallenge.method === 'email' &&
                twoStepChallenge.emailMode === 'verification_link' ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 flex items-center gap-3">
                    <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                      <MailCheck className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white">
                        {twoStepLinkChallengeId
                          ? t('security.waitingForLinkConfirmation', 'Waiting for email link confirmation…')
                          : t('security.sendNewConfirmationLink', 'Send a new confirmation link')}
                      </div>
                      <div className="text-[11px] text-neutral-400 truncate">
                        {twoStepChallenge.emailHint || t('security.yourEmail', 'Your registered email')}
                      </div>
                    </div>
                  </div>

                  {twoStepLinkChallengeId && (
                    <button
                      type="button"
                      disabled={twoStepLinkChecking}
                      onClick={handleManualTwoStepLinkCheck}
                      className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer flex items-center justify-center gap-2"
                    >
                      {twoStepLinkChecking && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{t('security.iveVerifiedLinkLogIn', "I've Verified the Link — Log In")}</span>
                    </button>
                  )}

                  {onResendTwoStepLink && (
                    <button
                      type="button"
                      disabled={twoStepResending || twoStepLinkCooldown > 0}
                      onClick={handleResendTwoStepLinkClick}
                      className="w-full h-11 rounded-xl bg-neutral-800 hover:bg-neutral-700 disabled:opacity-50 text-white font-semibold text-xs border border-neutral-700 transition-all cursor-pointer flex items-center justify-center gap-2"
                    >
                      {twoStepResending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {twoStepLinkCooldown > 0
                          ? `${t('security.resendLinkIn', 'Resend link in')} ${twoStepLinkCooldown}s`
                          : t('security.resendConfirmationLink', 'Resend confirmation link')}
                      </span>
                    </button>
                  )}
                </div>
              ) : (
                <form onSubmit={handleTwoStepSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                      {twoStepUseBackup
                        ? t('security.backupCodeLabel', 'Backup code')
                        : twoStepChallenge.method === 'password'
                          ? t('security.passwordLabel', 'Password')
                          : t('security.verificationCodeLabel', '6-digit code')}
                    </label>

                    {!twoStepUseBackup && twoStepChallenge.method === 'password' ? (
                      <div className="relative">
                        <Lock className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={twoStepShowPass ? 'text' : 'password'}
                          required
                          value={twoStepCode}
                          onChange={(e) => setTwoStepCode(e.target.value)}
                          placeholder={t('security.enterPassword', 'Enter your password')}
                          className={`${inputBaseClass} ps-10 pe-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setTwoStepShowPass((p) => !p)}
                          className="absolute end-0 top-0 h-11 w-11 flex items-center justify-center text-neutral-400 hover:text-white cursor-pointer"
                        >
                          {twoStepShowPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    ) : (
                      <input
                        type="text"
                        inputMode={twoStepUseBackup ? 'text' : 'numeric'}
                        autoComplete="one-time-code"
                        required
                        value={twoStepCode}
                        onChange={(e) =>
                          setTwoStepCode(
                            twoStepUseBackup ? e.target.value.toUpperCase() : e.target.value.replace(/\s+/g, '')
                          )
                        }
                        placeholder={twoStepUseBackup ? 'ABCD-EFGH' : '123456'}
                        className={`${inputBaseClass} px-4 text-center font-mono text-base tracking-[0.2em] font-bold`}
                      />
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={twoStepLoading}
                    className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    {twoStepLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{t('action.verifyAndSignIn', 'Verify & Log In')}</span>
                  </button>
                </form>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setTwoStepUseBackup((p) => !p);
                    setTwoStepCode('');
                    setLocalError(null);
                    setStatusNotice(null);
                  }}
                  className="font-semibold text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  {twoStepUseBackup
                    ? t('security.useMethodInstead', 'Use verification method instead')
                    : t('security.useBackupCode', 'Use a backup code')}
                </button>

                {!twoStepUseBackup &&
                  twoStepChallenge.method === 'email' &&
                  twoStepChallenge.emailMode !== 'verification_link' &&
                  onResendTwoStepOtp && (
                    <button
                      type="button"
                      disabled={twoStepResending}
                      onClick={async () => {
                        setLocalError(null);
                        setStatusNotice(null);
                        setTwoStepResending(true);
                        try {
                          const resendRes = await onResendTwoStepOtp();
                          if (resendRes?.mode === 'verification_link') {
                            if (resendRes.linkChallengeId) {
                              setTwoStepLinkChallengeId(resendRes.linkChallengeId);
                            }
                            setTwoStepLinkCooldown(Math.max(0, Number(resendRes.cooldownSeconds || 60)));
                            setStatusNotice(
                              t(
                                'security.otpLimitSwitchedLinkSent',
                                'Daily email code limit reached — a confirmation link was sent to your email instead.'
                              )
                            );
                          } else {
                            setStatusNotice(t('security.otpResent', 'A verification code was sent to your email.'));
                          }
                        } catch (err: any) {
                          setLocalError(err?.message || t('security.otpSendFailed', 'Could not resend code.'));
                        } finally {
                          setTwoStepResending(false);
                        }
                      }}
                      className="font-semibold text-neutral-300 hover:text-white cursor-pointer disabled:opacity-50"
                    >
                      {twoStepResending ? t('security.sending', 'Sending...') : t('security.resendCode', 'Resend code')}
                    </button>
                  )}
              </div>

              {onCancelTwoStep && (
                <button
                  type="button"
                  onClick={onCancelTwoStep}
                  className="w-full min-h-[40px] rounded-xl text-xs font-semibold text-neutral-400 hover:text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>{t('auth.backToLogin', 'Back to Log In')}</span>
                </button>
              )}
            </div>
          )}

          {/* ==================== LOGIN MODE ==================== */}
          {!twoStepChallenge && mode === 'login' && !showForgotPassword && (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              {savedLoginHint && (
                <div className="p-3 rounded-2xl bg-neutral-950/90 border border-neutral-800 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleContinueAsSavedHint}
                    disabled={isBusy}
                    className="flex-1 min-w-0 flex items-center gap-3 text-start cursor-pointer group"
                  >
                    {savedLoginHint.avatarUrl ? (
                      <img
                        src={resolveServerUrl(savedLoginHint.avatarUrl)}
                        alt={savedLoginHint.displayName}
                        className="w-10 h-10 rounded-xl object-cover border border-neutral-700 shrink-0"
                      />
                    ) : (
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center text-white text-xs font-bold shrink-0 ${getAvatarColor(
                          savedLoginHint.userId
                        )}`}
                      >
                        {getInitials(savedLoginHint.displayName)}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white group-hover:text-sky-400 transition-colors truncate">
                        {t('auth.continueAs', 'Continue as')} {savedLoginHint.displayName}
                      </div>
                      <div className="text-[11px] text-neutral-400 truncate">
                        {savedLoginHint.email || (savedLoginHint.username ? `@${savedLoginHint.username}` : '')}
                      </div>
                    </div>
                  </button>
                  {onDismissSavedLoginHint && (
                    <button
                      type="button"
                      onClick={onDismissSavedLoginHint}
                      aria-label={t('action.remove', 'Remove')}
                      className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Email (Gmail) or Username
                </label>
                <div className="relative">
                  <AtSign className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={loginIdentifier}
                    onChange={(e) => setLoginIdentifier(e.target.value)}
                    placeholder="name@gmail.com or username"
                    className={`${inputBaseClass} ps-10 pe-3.5`}
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-neutral-300">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setShowForgotPassword(true);
                      setResetIdentifier(loginIdentifier);
                      setLocalError(null);
                      setStatusNotice(null);
                      clearError();
                    }}
                    className="text-xs font-semibold text-sky-400 hover:text-sky-300 cursor-pointer py-1"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={passwordInputRef}
                    type={showLoginPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className={`${inputBaseClass} ps-10 pe-12`}
                  />
                  <button
                    type="button"
                    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    className="absolute end-0 top-0 h-11 w-11 flex items-center justify-center text-neutral-400 hover:text-white cursor-pointer"
                  >
                    {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <label className="flex items-start gap-3 min-h-[40px] cursor-pointer group select-none pt-0.5">
                <input
                  type="checkbox"
                  checked={agreedTerms}
                  onChange={(e) => setAgreedTerms(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded accent-sky-500 cursor-pointer shrink-0"
                />
                <span className="text-xs text-neutral-300 group-hover:text-white leading-relaxed">
                  {t('auth.agreePrefix', 'I agree to the')}{' '}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLegalDocModal({ isOpen: true, tab: 'terms' });
                    }}
                    className="text-sky-400 font-semibold underline hover:text-sky-300 cursor-pointer"
                  >
                    {t('auth.termsOfUse', 'Terms of Use')}
                  </button>{' '}
                  {t('auth.and', 'and')}{' '}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLegalDocModal({ isOpen: true, tab: 'privacy' });
                    }}
                    className="text-sky-400 font-semibold underline hover:text-sky-300 cursor-pointer"
                  >
                    {t('auth.privacyPolicy', 'Privacy Policy')}
                  </button>
                </span>
              </label>

              <button
                type="submit"
                disabled={isBusy}
                className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer active:scale-[0.99] flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Logging In...</span>
                  </>
                ) : (
                  <span>Log In</span>
                )}
              </button>
            </form>
          )}

          {/* ==================== FORGOT PASSWORD VIEW ==================== */}
          {!twoStepChallenge && mode === 'login' && showForgotPassword && (
            <form onSubmit={handleForgotPasswordSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Email (Gmail) or Username
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    value={resetIdentifier}
                    onChange={(e) => setResetIdentifier(e.target.value)}
                    placeholder="Enter your registered email or username"
                    className={`${inputBaseClass} ps-10 pe-3.5`}
                  />
                </div>
                <p className="text-[11px] text-neutral-400 mt-1.5 leading-relaxed">
                  We will send a password reset link to the registered email address. Works for Google accounts too if you want to set a password.
                </p>
              </div>

              <button
                type="submit"
                disabled={resetSending}
                className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {resetSending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Sending Reset Link...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>Send Password Reset Link</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowForgotPassword(false);
                  setLocalError(null);
                  setStatusNotice(null);
                }}
                className="w-full min-h-[44px] rounded-xl text-xs font-semibold text-neutral-400 hover:text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Log In</span>
              </button>

              <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-center gap-3 text-[11px] text-neutral-400">
                <button
                  type="button"
                  onClick={() => setLegalDocModal({ isOpen: true, tab: 'terms' })}
                  className="text-sky-400 hover:text-sky-300 underline font-medium cursor-pointer"
                >
                  {t('auth.termsOfUse', 'Terms of Use')}
                </button>
                <span aria-hidden="true">&bull;</span>
                <button
                  type="button"
                  onClick={() => setLegalDocModal({ isOpen: true, tab: 'privacy' })}
                  className="text-sky-400 hover:text-sky-300 underline font-medium cursor-pointer"
                >
                  {t('auth.privacyPolicy', 'Privacy Policy')}
                </button>
              </div>
            </form>
          )}

          {/* ==================== SIGN UP MODE (FULL INLINE PROFILE + EMAIL + 6-DIGIT OTP + PASSWORD) ==================== */}
          {!twoStepChallenge && mode === 'signup' && (
            <form onSubmit={handleSignupSubmit} className="space-y-5">
              {/* Profile Photo Upload */}
              <div className="flex flex-col sm:flex-row items-center gap-4 pb-4 border-b border-neutral-800/80">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png, image/jpeg, image/webp, image/gif"
                  onChange={handlePhotoUpload}
                  className="hidden"
                />
                <div
                  onClick={() => {
                    if (!uploadingPhoto) fileInputRef.current?.click();
                  }}
                  className="relative group cursor-pointer shrink-0 w-20 h-20 rounded-2xl overflow-hidden bg-neutral-800 border-2 border-sky-500/40 group-hover:border-sky-400 transition-all"
                  title="Click to upload profile photo"
                >
                  {avatarUrl ? (
                    <img
                      src={resolveServerUrl(avatarUrl)}
                      alt="Profile Photo"
                      className="w-full h-full object-cover"
                      onError={() => setAvatarUrl('')}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <User className="w-8 h-8 text-neutral-400" />
                    </div>
                  )}
                  {uploadingPhoto ? (
                    <div className="absolute inset-0 bg-black/75 flex items-center justify-center">
                      <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                    </div>
                  ) : (
                    <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <Camera className="w-5 h-5 text-white" />
                    </div>
                  )}
                </div>

                <div className="flex-1 text-center sm:text-start space-y-2">
                  <div className="text-xs font-semibold text-neutral-200">
                    Profile Photo <span className="text-neutral-500 font-normal">(Optional)</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                    <button
                      type="button"
                      disabled={uploadingPhoto}
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-400 border border-sky-500/30 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {uploadingPhoto ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {uploadingPhoto ? 'Uploading...' : avatarUrl ? t('action.changePhoto') : t('action.uploadPhoto')}
                      </span>
                    </button>
                    {avatarUrl && (
                      <button
                        type="button"
                        disabled={uploadingPhoto}
                        onClick={() => {
                          revokeBlobPreview();
                          setAvatarUrl('');
                        }}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/25 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('action.remove')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Display Name + Username */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    {t('auth.fullName', 'Display Name')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Rahul Sharma"
                    className={`${inputBaseClass} px-3.5`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    {t('auth.username', 'Username')} <span className="text-red-400">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute start-3.5 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-sm">
                      @
                    </span>
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                      placeholder="rahul_sharma"
                      className={`${inputBaseClass} ps-8 pe-10 font-mono`}
                    />
                    {checkingUsername && (
                      <div className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 border-2 border-neutral-400/30 border-t-neutral-200 rounded-full animate-spin" />
                    )}
                    {!checkingUsername && usernameAvailable === true && (
                      <CheckCircle2 className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-emerald-400" />
                    )}
                    {!checkingUsername && usernameAvailable === false && (
                      <AlertCircle className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-red-400" />
                    )}
                  </div>
                  {usernameError ? (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-red-400 font-medium">{usernameError}</p>
                      {usernameAvailable === false && (
                        <button
                          type="button"
                          disabled={suggestingUsername}
                          onClick={async () => {
                            setSuggestingUsername(true);
                            try {
                              const suggested = await generateUniqueUsernameSuggestion(
                                displayName.trim() || username.trim()
                              );
                              setUsername(suggested);
                            } finally {
                              setSuggestingUsername(false);
                            }
                          }}
                          className="text-[11px] text-sky-400 hover:text-sky-300 font-semibold underline cursor-pointer disabled:opacity-50"
                        >
                          {suggestingUsername ? 'Finding...' : 'Suggest available'}
                        </button>
                      )}
                    </div>
                  ) : usernameAvailable === true ? (
                    <p className="text-[11px] text-emerald-400 font-medium mt-1">Username is available!</p>
                  ) : null}
                </div>
              </div>

              {/* Email */}
              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Email (Gmail) <span className="text-red-400">*</span>
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="yourname@gmail.com"
                    className={`${inputBaseClass} ps-10 pe-3.5`}
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Create Password <span className="text-red-400">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showSignupPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={signupPassword}
                    onChange={(e) => setSignupPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className={`${inputBaseClass} ps-10 pe-12`}
                  />
                  <button
                    type="button"
                    aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowSignupPassword((prev) => !prev)}
                    className="absolute end-0 top-0 h-11 w-11 flex items-center justify-center text-neutral-400 hover:text-white cursor-pointer"
                  >
                    {showSignupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Gender + Country */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    {t('auth.selectGender', 'Gender')} <span className="text-red-400">*</span>
                  </label>
                  <div className="relative">
                    <select
                      required
                      value={gender}
                      onChange={(e) => setGender(e.target.value)}
                      className={`${inputBaseClass} px-3.5 pe-8 appearance-none cursor-pointer`}
                    >
                      <option value="" disabled>
                        -- {t('auth.selectGender', 'Select Gender')} --
                      </option>
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="other">Other</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-neutral-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    {t('auth.selectCountry', 'Country')} <span className="text-red-400">*</span>
                  </label>
                  <div className="relative">
                    <Globe className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      required
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className={`${inputBaseClass} ps-10 pe-8 appearance-none cursor-pointer`}
                    >
                      <option value="">{t('auth.selectCountry', 'Select Country')}</option>
                      {WORLD_COUNTRIES.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.flag} {c.name}
                        </option>
                      ))}
                      <option value="Other">🌍 Other</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-neutral-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Phone Number + Age */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    Phone Number <span className="text-red-400">*</span>
                  </label>
                  <div className="flex gap-2">
                    <div className="relative w-28 sm:w-32 shrink-0">
                      <select
                        aria-label="Country dial code"
                        value={countryDialCode}
                        onChange={(e) => setCountryDialCode(e.target.value)}
                        className={`${inputBaseClass} ps-2.5 pe-6 appearance-none cursor-pointer text-xs sm:text-sm`}
                      >
                        {PHONE_COUNTRIES.map((c) => (
                          <option key={`${c.code}-${c.dialCode}`} value={c.dialCode}>
                            {c.flag} {c.dialCode}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute end-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                    <div className="relative flex-1">
                      <Phone className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="tel"
                        required
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="9876543210"
                        className={`${inputBaseClass} ps-10 pe-3`}
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-neutral-500 mt-1">
                    Stored privately for friend matching. Never shown publicly.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    Age (18+) <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={120}
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    placeholder="18+"
                    className={`${inputBaseClass} px-3.5`}
                  />
                  {age.trim() !== '' && Number.isFinite(Number(age)) && Number(age) < 18 ? (
                    <p className="text-[11px] text-red-400 font-semibold mt-1">Must be 18+</p>
                  ) : (
                    <p className="text-[11px] text-neutral-500 mt-1">Kept private</p>
                  )}
                </div>
              </div>

              {/* Bio */}
              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  {t('auth.bio', 'Bio')} <span className="text-neutral-500 font-normal">(Optional)</span>
                </label>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Tell others a bit about yourself..."
                  rows={2}
                  className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-950/75 border border-neutral-800 text-white placeholder:text-neutral-500 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500/70 focus:border-sky-500 transition-all resize-none"
                />
              </div>

              {/* Confirmations: 18+ and Terms */}
              <div className="space-y-2.5 pt-1">
                <label className="flex items-center gap-3 min-h-[40px] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={ageConfirmed}
                    onChange={(e) => setAgeConfirmed(e.target.checked)}
                    className="w-4 h-4 rounded accent-sky-500 cursor-pointer shrink-0"
                  />
                  <span className="text-xs text-neutral-200 font-medium flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>I confirm I am 18 or older</span>
                  </span>
                </label>

                <label className="flex items-start gap-3 min-h-[40px] cursor-pointer group select-none">
                  <input
                    type="checkbox"
                    checked={agreedTerms}
                    onChange={(e) => setAgreedTerms(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-sky-500 cursor-pointer shrink-0"
                  />
                  <span className="text-xs text-neutral-300 group-hover:text-white leading-relaxed">
                    {t('auth.agreePrefix', 'I agree to the')}{' '}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLegalDocModal({ isOpen: true, tab: 'terms' });
                      }}
                      className="text-sky-400 font-semibold underline hover:text-sky-300 cursor-pointer"
                    >
                      {t('auth.termsOfUse', 'Terms of Use')}
                    </button>{' '}
                    {t('auth.and', 'and')}{' '}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLegalDocModal({ isOpen: true, tab: 'privacy' });
                      }}
                      className="text-sky-400 font-semibold underline hover:text-sky-300 cursor-pointer"
                    >
                      {t('auth.privacyPolicy', 'Privacy Policy')}
                    </button>
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={loading || uploadingPhoto}
                className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer active:scale-[0.99] flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Creating Account...</span>
                  </>
                ) : (
                  <span>Create Account</span>
                )}
              </button>
            </form>
          )}

          {/* ==================== SEPARATE GOOGLE AUTH & PASSKEY BELOW ==================== */}
          {!twoStepChallenge && !showForgotPassword && (
            <div className="space-y-3.5 pt-1">
              <div className="flex items-center gap-3">
                <div className="h-px flex-1 bg-neutral-800" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                  OR
                </span>
                <div className="h-px flex-1 bg-neutral-800" />
              </div>

              <button
                type="button"
                onClick={handleGoogleClick}
                disabled={isBusy}
                className="w-full h-12 flex items-center justify-center gap-3 bg-white hover:bg-neutral-100 text-neutral-900 font-bold px-4 rounded-xl shadow-lg shadow-white/5 disabled:opacity-50 transition-all cursor-pointer active:scale-[0.99]"
              >
                {googleLoading ? (
                  <div className="w-5 h-5 border-2 border-neutral-800/30 border-t-neutral-800 rounded-full animate-spin" />
                ) : (
                  <>
                    <svg width="18" height="18" viewBox="0 0 48 48" className="shrink-0">
                      <path
                        fill="#FFC107"
                        d="M43.611,20.083H42V20H24v8h11.303c-1.649,4.657-6.08,8-11.303,8c-6.627,0-12-5.373-12-12s5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24s8.955,20,20,20s20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z"
                      />
                      <path
                        fill="#FF3D00"
                        d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z"
                      />
                      <path
                        fill="#4CAF50"
                        d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z"
                      />
                      <path
                        fill="#1976D2"
                        d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z"
                      />
                    </svg>
                    <span className="text-sm font-bold">
                      {t('auth.continueWithGoogle', 'Continue with Google')}
                    </span>
                  </>
                )}
              </button>

              {mode === 'login' && onPasskeySignIn && passkeySupported && (
                <>
                  <button
                    type="button"
                    onClick={handlePasskeyClick}
                    disabled={isBusy}
                    className="w-full h-12 flex items-center justify-center gap-2.5 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-white font-bold px-4 rounded-xl disabled:opacity-50 transition-all cursor-pointer active:scale-[0.99]"
                  >
                    {passkeyLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Fingerprint className="w-4 h-4 text-sky-400 shrink-0" />
                    )}
                    <span className="text-sm font-bold">
                      {t('auth.signInWithPasskey', 'Sign in with a passkey')}
                    </span>
                  </button>
                  {isAndroidNative && (
                    <p className="text-center text-[11px] text-neutral-500 flex items-center justify-center gap-1">
                      <Smartphone className="w-3 h-3 shrink-0" />
                      <span>{t('security.passkeyAndroidNote', 'Passkeys need Google Play services on Android.')}</span>
                    </p>
                  )}
                </>
              )}

              <p className="text-center text-[11px] text-neutral-500">
                {mode === 'login'
                  ? 'Signed up with Gmail & password? You can also log in via Google with the same Gmail.'
                  : 'New with Google? You will complete your profile on the next step.'}
              </p>

              {/* Windows desktop app helper (hidden when already installed or running in Capacitor) */}
              {isDesktopWindowsBrowser() && !isPWAInstalled() && (
                <div className="pt-2">
                  <div className="p-3 rounded-2xl bg-neutral-950/70 border border-neutral-800 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
                        <Monitor className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white truncate">Get the Windows app</p>
                        <p className="text-[11px] text-neutral-400 truncate">
                          Fast desktop window &amp; notifications
                        </p>
                      </div>
                    </div>

                    {MICROSOFT_STORE_URL ? (
                      <a
                        href={MICROSOFT_STORE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[38px] px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Get it from Microsoft Store</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          if (canPromptInstall && onInstallApp) {
                            const outcome = await onInstallApp();
                            if (outcome === 'unavailable') {
                              setShowWindowsInstallHint(true);
                            }
                          } else {
                            setShowWindowsInstallHint((prev) => !prev);
                          }
                        }}
                        className="min-h-[38px] px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Install app</span>
                      </button>
                    )}
                  </div>
                  {showWindowsInstallHint && !MICROSOFT_STORE_URL && (
                    <p className="text-[11px] text-neutral-400 mt-2 px-1">
                      Open your browser&apos;s address bar install icon or menu (&ldquo;Apps &rarr; Install LiveConnect&rdquo;) to install on Windows.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Direct public Privacy Policy & Terms links (instant in-app view, real URLs for direct visits) */}
          <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-center gap-4 text-[11px] text-neutral-400">
            <a
              href="/privacy"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  setLegalDocModal({ isOpen: true, tab: 'privacy' });
                }
              }}
              className="hover:text-sky-400 transition-colors underline underline-offset-2"
            >
              Privacy Policy
            </a>
            <span aria-hidden="true">•</span>
            <a
              href="/terms"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  setLegalDocModal({ isOpen: true, tab: 'terms' });
                }
              }}
              className="hover:text-sky-400 transition-colors underline underline-offset-2"
            >
              Terms of Use
            </a>
          </div>
        </div>
      </div>

      {/* Pop-up Agreement Modal */}
      <TermsAgreementModal
        isOpen={showTermsModal}
        onClose={() => {
          setShowTermsModal(false);
          setPendingGoogleAfterTerms(false);
          setPendingPasskeyAfterTerms(false);
        }}
        onAgree={() => {
          setAgreedTerms(true);
          setShowTermsModal(false);
          if (pendingGoogleAfterTerms) {
            setPendingGoogleAfterTerms(false);
            void executeGoogleSignIn();
          } else if (pendingPasskeyAfterTerms) {
            setPendingPasskeyAfterTerms(false);
            void executePasskeySignIn();
          }
        }}
        onOpenLegalDoc={(tab) => setLegalDocModal({ isOpen: true, tab })}
      />

      {/* Detailed Legal Documents Viewer Modal */}
      {legalDocModal.isOpen && (
        <Suspense fallback={null}>
          <LegalModal
            isOpen={legalDocModal.isOpen}
            onClose={() => setLegalDocModal({ isOpen: false, tab: 'terms' })}
            initialTab={legalDocModal.tab}
            onAgreeAndContinue={() => {
              setAgreedTerms(true);
              setLegalDocModal({ isOpen: false, tab: 'terms' });
              if (pendingGoogleAfterTerms) {
                setPendingGoogleAfterTerms(false);
                void executeGoogleSignIn();
              } else if (pendingPasskeyAfterTerms) {
                setPendingPasskeyAfterTerms(false);
                void executePasskeySignIn();
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
