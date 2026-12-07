import React, { useState, useEffect, useRef } from 'react';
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
  Phone,
  ShieldCheck,
  Trash2,
  Upload,
  User,
  ArrowLeft,
} from 'lucide-react';
import { useLanguage } from '@/src/lib/LanguageContext';
import { TermsAgreementModal } from '@/src/components/legal/TermsAgreementModal';
import { LegalModal } from '@/src/components/legal/LegalModal';
import { WORLD_COUNTRIES } from '@/src/lib/worldData';
import { PHONE_COUNTRIES } from '@/src/lib/phoneCountries';
import { checkUsernameAvailability, generateUniqueUsernameSuggestion } from '@/src/hooks/useAuth';
import { uploadMediaToCloudinary, compressProfileImageIfNeeded } from '@/src/lib/cloudinaryClient';
import { validateTextAgainstBannedWords } from '@/src/lib/bannedWordsCheck';

type AuthMode = 'login' | 'signup';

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
  onSendSignupOtp?: (email: string) => Promise<{
    success: boolean;
    mode?: 'otp' | 'verification_link';
    cooldownSeconds?: number;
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
  authError: string | null;
  clearError: () => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({
  onGoogleSignIn,
  onEmailOrUsernameLogin,
  onGetSignupVerificationStatus,
  onSendSignupOtp,
  onVerifySignupOtp,
  onSignUpWithEmailOtp,
  onSendPasswordResetLink,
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

  // Terms & Legal modals
  const [agreedTerms, setAgreedTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [pendingGoogleAfterTerms, setPendingGoogleAfterTerms] = useState(false);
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

  // Forgot password state
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetSending, setResetSending] = useState(false);

  // Sign Up state (Email + 6-digit OTP + Password + Full Inline Profile)
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);

  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpVerifiedToken, setOtpVerifiedToken] = useState<string | null>(null);
  const [verifiedEmailLocked, setVerifiedEmailLocked] = useState<string>('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [verificationMode, setVerificationMode] = useState<'otp' | 'link'>('otp');
  const [linkModeToken, setLinkModeToken] = useState<string | null>(null);
  const [linkFallbackReason, setLinkFallbackReason] = useState<string | null>(null);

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
  const blobPreviewRef = useRef<string | null>(null);

  const revokeBlobPreview = () => {
    if (blobPreviewRef.current) {
      URL.revokeObjectURL(blobPreviewRef.current);
      blobPreviewRef.current = null;
    }
  };

  useEffect(() => {
    return () => revokeBlobPreview();
  }, []);

  // Check whether daily OTP limit (500) is already reached when entering Sign Up
  useEffect(() => {
    if (mode !== 'signup' || !onGetSignupVerificationStatus) return;
    let active = true;
    void onGetSignupVerificationStatus()
      .then((status) => {
        if (!active) return;
        if (status?.mode === 'verification_link') {
          setVerificationMode('link');
          setLinkFallbackReason(status.limitReached ? 'daily_limit_reached' : 'smtp_not_configured');
          setOtpSent(false);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [mode, onGetSignupVerificationStatus]);

  // OTP resend cooldown countdown
  useEffect(() => {
    if (otpCooldown <= 0) return;
    const id = setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [otpCooldown]);

  // Reset OTP / link token if user changes email after sending/verifying
  useEffect(() => {
    const clean = signupEmail.trim().toLowerCase();
    if (verifiedEmailLocked && clean !== verifiedEmailLocked) {
      setOtpVerifiedToken(null);
      setLinkModeToken(null);
      setVerifiedEmailLocked('');
      setOtpSent(false);
      setOtpCode('');
    }
  }, [signupEmail, verifiedEmailLocked]);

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

      const res = await uploadMediaToCloudinary({
        fileOrBlob: file,
        category: 'profile',
        userId: signupEmail.trim().toLowerCase() || username || 'signup',
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
      });

      if (res?.url) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(true);
          img.onerror = () => resolve(true);
          img.src = res.url;
        });
        setAvatarUrl(res.url);
        revokeBlobPreview();
      } else {
        throw new Error('Failed to upload photo.');
      }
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

  const handleSendOtp = async () => {
    clearError();
    setLocalError(null);
    setStatusNotice(null);

    const cleanEmail = signupEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setLocalError('Please enter a valid email address first.');
      return;
    }

    setOtpSending(true);
    try {
      if (onSendSignupOtp) {
        const res = await onSendSignupOtp(cleanEmail);
        if (res?.mode === 'verification_link') {
          setVerificationMode('link');
          setLinkModeToken(res.linkModeToken || null);
          setLinkFallbackReason(res.reason || 'daily_limit_reached');
          setVerifiedEmailLocked(cleanEmail);
          setOtpSent(false);
          setOtpVerifiedToken(null);
          setOtpCode('');
          setStatusNotice(
            'Daily OTP limit reached! No 6-digit code is needed — click Create Account below and a verification link will be sent directly to your email.'
          );
        } else {
          setVerificationMode('otp');
          setLinkModeToken(null);
          setLinkFallbackReason(null);
          setOtpSent(true);
          setOtpVerifiedToken(null);
          setVerifiedEmailLocked('');
          setOtpCode('');
          setOtpCooldown(res?.cooldownSeconds || 60);
          setStatusNotice(`6-digit verification code sent to ${cleanEmail}. Check your inbox or spam folder.`);
        }
      }
    } catch (err: any) {
      if (err?.retryAfterSeconds) {
        setOtpCooldown(Number(err.retryAfterSeconds));
      }
      setLocalError(err?.message || 'Failed to send OTP.');
    } finally {
      setOtpSending(false);
    }
  };

  const handleVerifyOtp = async (overrideCode?: string) => {
    clearError();
    setLocalError(null);
    setStatusNotice(null);

    const cleanEmail = signupEmail.trim().toLowerCase();
    const cleanCode = (overrideCode ?? otpCode).replace(/\D/g, '').slice(0, 6);
    if (!cleanEmail) {
      setLocalError('Please enter your email address first.');
      return;
    }
    if (cleanCode.length !== 6) {
      setLocalError('Please enter the full 6-digit verification code.');
      return;
    }

    setOtpVerifying(true);
    try {
      if (onVerifySignupOtp) {
        const res = await onVerifySignupOtp(cleanEmail, cleanCode);
        setOtpVerifiedToken(res.otpToken);
        setVerifiedEmailLocked(cleanEmail);
        setStatusNotice('Email verified successfully! Complete your details and click Create Account.');
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Incorrect verification code.');
    } finally {
      setOtpVerifying(false);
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
    const usingLinkMode = verificationMode === 'link';
    if (!usingLinkMode && (!otpVerifiedToken || verifiedEmailLocked !== cleanEmail)) {
      setLocalError('Please verify your email with the 6-digit OTP first.');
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

      if (onSignUpWithEmailOtp) {
        let activeLinkToken = linkModeToken || undefined;
        if (usingLinkMode && (!activeLinkToken || verifiedEmailLocked !== cleanEmail) && onSendSignupOtp) {
          const modeRes = await onSendSignupOtp(cleanEmail);
          if (modeRes?.mode === 'otp') {
            setVerificationMode('otp');
            setOtpSent(true);
            setOtpCooldown(modeRes.cooldownSeconds || 60);
            setStatusNotice(`6-digit verification code sent to ${cleanEmail}. Please verify it first.`);
            setLoading(false);
            return;
          }
          activeLinkToken = modeRes?.linkModeToken;
          setLinkModeToken(activeLinkToken || null);
          setVerifiedEmailLocked(cleanEmail);
        }

        await onSignUpWithEmailOtp({
          email: cleanEmail,
          password: signupPassword,
          verificationMode: usingLinkMode ? 'link' : 'otp',
          otpToken: usingLinkMode ? undefined : otpVerifiedToken || undefined,
          linkModeToken: usingLinkMode ? activeLinkToken : undefined,
          username: cleanUser,
          displayName: displayName.trim(),
          country,
          bio: bio.trim(),
          gender,
          avatarUrl: avatarUrl.trim() || undefined,
          phoneNumber: phoneNumber.trim(),
          countryDialCode,
          age: parsedAge,
          ageConfirmed: true,
        });
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Could not create your account. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const activeError = localError || authError;
  const isOtpVerified = Boolean(otpVerifiedToken && verifiedEmailLocked === signupEmail.trim().toLowerCase());
  const isBusy = loading || googleLoading;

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
              Log In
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
              Sign Up
            </button>
          </div>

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

          {/* ==================== LOGIN MODE ==================== */}
          {mode === 'login' && !showForgotPassword && (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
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
          {mode === 'login' && showForgotPassword && (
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
          {mode === 'signup' && (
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
                      src={avatarUrl}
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

              {/* Email + 6-Digit OTP or Automatic Verification Link Fallback */}
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                    {verificationMode === 'link'
                      ? 'Email (Gmail) — Verification Link Mode'
                      : 'Email (Gmail) & 6-Digit Verification'}{' '}
                    <span className="text-red-400">*</span>
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Mail className="w-4 h-4 text-neutral-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={signupEmail}
                        onChange={(e) => setSignupEmail(e.target.value)}
                        placeholder="yourname@gmail.com"
                        className={`${inputBaseClass} ps-10 pe-10 ${
                          isOtpVerified ? 'border-emerald-500/50 focus:ring-emerald-500/60' : ''
                        }`}
                      />
                      {isOtpVerified && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 absolute end-3.5 top-1/2 -translate-y-1/2" />
                      )}
                    </div>
                    {verificationMode === 'link' ? (
                      <div className="min-h-[44px] px-4 rounded-xl bg-sky-500/15 text-sky-300 border border-sky-500/30 text-xs font-bold whitespace-nowrap flex items-center justify-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>Link Mode Active</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSendOtp}
                        disabled={otpSending || otpCooldown > 0 || isOtpVerified}
                        className={`min-h-[44px] px-4 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                          isOtpVerified
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 cursor-default'
                            : 'bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50'
                        }`}
                      >
                        {otpSending ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Sending...</span>
                          </>
                        ) : isOtpVerified ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Verified</span>
                          </>
                        ) : otpCooldown > 0 ? (
                          <span>Resend in {otpCooldown}s</span>
                        ) : otpSent ? (
                          <span>Resend OTP</span>
                        ) : (
                          <span>Send OTP</span>
                        )}
                      </button>
                    )}
                  </div>
                  {verificationMode === 'link' && (
                    <p className="text-[11px] text-sky-300/90 mt-1.5 leading-relaxed">
                      {linkFallbackReason === 'daily_limit_reached'
                        ? 'Daily OTP limit (500/day) has been reached. A verification link will automatically be sent to this email when you click Create Account.'
                        : 'Email link verification is active. A verification link will automatically be sent to this email when you click Create Account.'}
                    </p>
                  )}
                </div>

                {/* 6-Digit OTP Entry Row */}
                {verificationMode === 'otp' && otpSent && !isOtpVerified && (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-0.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setOtpCode(digits);
                      }}
                      placeholder="Enter 6-digit OTP"
                      className={`${inputBaseClass} flex-1 px-4 text-center font-mono text-base font-bold tracking-[0.35em]`}
                    />
                    <button
                      type="button"
                      onClick={() => handleVerifyOtp()}
                      disabled={otpVerifying || otpCode.length !== 6}
                      className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap transition-all cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      {otpVerifying ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Verifying...</span>
                        </>
                      ) : (
                        <span>Verify OTP</span>
                      )}
                    </button>
                  </div>
                )}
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

          {/* ==================== SEPARATE GOOGLE AUTH BELOW ==================== */}
          {!showForgotPassword && (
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

              <p className="text-center text-[11px] text-neutral-500">
                {mode === 'login'
                  ? 'Signed up with Gmail & password? You can also log in via Google with the same Gmail.'
                  : 'New with Google? You will complete your profile on the next step.'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Pop-up Agreement Modal */}
      <TermsAgreementModal
        isOpen={showTermsModal}
        onClose={() => {
          setShowTermsModal(false);
          setPendingGoogleAfterTerms(false);
        }}
        onAgree={() => {
          setAgreedTerms(true);
          setShowTermsModal(false);
          if (pendingGoogleAfterTerms) {
            setPendingGoogleAfterTerms(false);
            void executeGoogleSignIn();
          }
        }}
        onOpenLegalDoc={(tab) => setLegalDocModal({ isOpen: true, tab })}
      />

      {/* Detailed Legal Documents Viewer Modal */}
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
          }
        }}
      />
    </div>
  );
};
