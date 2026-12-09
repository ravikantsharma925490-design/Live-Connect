import React, { useState, useEffect } from 'react';
import { X, ShieldCheck, Mail, Loader2, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { GoogleAuthProvider, reauthenticateWithPopup, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import { auth } from '@/src/lib/firebase/client';
import { stepUpGoogleApi, stepUpSendOtpApi, stepUpVerifyOtpApi } from '@/src/lib/securityApi';
import { useLanguage } from '@/src/lib/LanguageContext';

interface StepUpConfirmModalProps {
  isOpen: boolean;
  purpose: string;
  expectedEmail?: string | null;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onVerified: (stepUpToken: string) => void;
}

export const StepUpConfirmModal: React.FC<StepUpConfirmModalProps> = ({
  isOpen,
  purpose,
  expectedEmail,
  title,
  subtitle,
  onClose,
  onVerified,
}) => {
  const { t } = useLanguage();
  const [step, setStep] = useState<'choose' | 'otp'>('choose');
  const [googleLoading, setGoogleLoading] = useState(false);
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [emailHint, setEmailHint] = useState<string | null>(null);
  const [emailUnavailableMsg, setEmailUnavailableMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setStep('choose');
    setGoogleLoading(false);
    setOtpSending(false);
    setOtpVerifying(false);
    setOtpCode('');
    setEmailUnavailableMsg(null);
    setErrorMsg(null);
    setNoticeMsg(null);
  }, [isOpen, purpose]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const onBackButton = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('backbutton', onBackButton, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('backbutton', onBackButton, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleGoogleConfirm = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setGoogleLoading(true);
    const wasSignedIn = Boolean(auth.currentUser);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({
        prompt: 'select_account',
        ...(expectedEmail ? { login_hint: expectedEmail } : {}),
      });

      const current = auth.currentUser;
      const hasGoogleLinked = Boolean(
        current?.providerData?.some((p) => p.providerId === 'google.com')
      );

      let resultUser;
      if (current && hasGoogleLinked) {
        const res = await reauthenticateWithPopup(current, provider);
        resultUser = res.user;
      } else {
        const res = await signInWithPopup(auth, provider);
        resultUser = res.user;
      }

      const idToken = await resultUser.getIdToken(true);
      if (!wasSignedIn) {
        await firebaseSignOut(auth).catch(() => {});
      }

      const verified = await stepUpGoogleApi(idToken, purpose);
      onVerified(verified.stepUpToken);
    } catch (err: any) {
      if (!wasSignedIn && auth.currentUser) {
        await firebaseSignOut(auth).catch(() => {});
      }
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg(t('security.googleCancelled', 'Google confirmation was cancelled.'));
      } else if (code === 'auth/user-mismatch') {
        setErrorMsg(
          t('security.googleWrongAccount', 'Please select the same Google account registered with your LiveConnect account.')
        );
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg(
          t('security.googlePopupBlocked', 'Pop-up was blocked. Please allow pop-ups or verify with email instead.')
        );
      } else {
        setErrorMsg(err?.message || t('security.googleStepUpFailed', 'Could not confirm with Google.'));
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSendEmailOtp = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setEmailUnavailableMsg(null);
    setOtpSending(true);
    try {
      const res = await stepUpSendOtpApi();
      if (!res.available) {
        setEmailUnavailableMsg(
          res.message || t('security.emailCodesUnavailable', 'Email codes are unavailable right now, use Google')
        );
        return;
      }
      setEmailHint(res.emailHint || expectedEmail || null);
      setStep('otp');
      if (res.alreadyActive) {
        setNoticeMsg(t('security.otpAlreadySent', 'An active 6-digit code was already sent to your email.'));
      } else {
        setNoticeMsg(t('security.otpSent', 'A 6-digit verification code has been sent to your email.'));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || t('security.otpSendFailed', 'Could not send verification email.'));
    } finally {
      setOtpSending(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = otpCode.trim();
    if (clean.length < 6) {
      setErrorMsg(t('security.enterSixDigits', 'Please enter the 6-digit verification code.'));
      return;
    }
    setErrorMsg(null);
    setOtpVerifying(true);
    try {
      const res = await stepUpVerifyOtpApi(clean, purpose);
      onVerified(res.stepUpToken);
    } catch (err: any) {
      setErrorMsg(err?.message || t('security.otpInvalid', 'Invalid verification code.'));
    } finally {
      setOtpVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4 duration-200"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            {step === 'otp' ? (
              <button
                type="button"
                onClick={() => {
                  setStep('choose');
                  setErrorMsg(null);
                  setNoticeMsg(null);
                }}
                aria-label={t('action.back', 'Back')}
                className="p-1.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200 dark:hover:bg-neutral-700 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : (
              <div className="p-2 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
                <ShieldCheck className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100 truncate">
                {title || t('security.stepUpTitle', "Confirm it's you")}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {subtitle || t('security.stepUpSubtitle', 'Confirm your identity to continue this security action')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('action.close', 'Close')}
            className="p-1.5 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 font-medium">
              {errorMsg}
            </div>
          )}

          {noticeMsg && (
            <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{noticeMsg}</span>
            </div>
          )}

          {emailUnavailableMsg && (
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 font-semibold">
              {emailUnavailableMsg}
            </div>
          )}

          {step === 'choose' ? (
            <div className="space-y-3">
              {/* Continue with Google (zero OTP) */}
              <button
                type="button"
                disabled={googleLoading || otpSending}
                onClick={handleGoogleConfirm}
                className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-neutral-700/80 text-neutral-900 dark:text-neutral-100 font-bold text-sm flex items-center justify-center gap-3 shadow-xs transition-all cursor-pointer disabled:opacity-60"
              >
                {googleLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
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
                )}
                <span>{t('security.continueWithGoogle', 'Continue with Google')}</span>
              </button>

              {/* Verify with email */}
              <button
                type="button"
                disabled={googleLoading || otpSending}
                onClick={handleSendEmailOtp}
                className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70 hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-900 dark:text-neutral-100 font-bold text-sm flex items-center justify-center gap-2.5 transition-all cursor-pointer disabled:opacity-60"
              >
                {otpSending ? (
                  <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                ) : (
                  <Mail className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                )}
                <span>{t('security.verifyWithEmail', 'Verify with email')}</span>
              </button>
            </div>
          ) : (
            <form onSubmit={handleVerifyEmailOtp} className="space-y-3.5">
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                {t('security.enterCodeSentTo', 'Enter the 6-digit code sent to')}{' '}
                <span className="font-bold text-neutral-900 dark:text-neutral-100">
                  {emailHint || expectedEmail || 'your email'}
                </span>
              </p>

              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\s+/g, ''))}
                placeholder="123456"
                className="w-full h-12 px-4 rounded-2xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-center text-lg font-mono tracking-[0.25em] font-bold text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={otpSending || otpVerifying}
                  onClick={handleSendEmailOtp}
                  className="px-4 h-11 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-xs font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 cursor-pointer disabled:opacity-60"
                >
                  {otpSending ? t('security.sending', 'Sending...') : t('security.resendCode', 'Resend code')}
                </button>
                <button
                  type="submit"
                  disabled={otpVerifying}
                  className="flex-1 h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {otpVerifying && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t('action.verify', 'Verify')}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
