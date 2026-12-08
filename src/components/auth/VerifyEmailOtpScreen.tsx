import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
} from 'lucide-react';

interface VerifyEmailOtpScreenProps {
  email: string;
  initialCooldownSeconds?: number;
  alreadyActiveNotice?: boolean;
  onVerifyAndCreate: (otpCode: string) => Promise<void>;
  onResendOtp: () => Promise<{
    mode?: 'otp' | 'verification_link';
    alreadyActive?: boolean;
    cooldownSeconds?: number;
    remainingSeconds?: number;
    linkModeToken?: string;
  }>;
  onSwitchedToLinkMode?: (linkModeToken?: string) => Promise<void> | void;
  onBack: () => void;
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const VerifyEmailOtpScreen: React.FC<VerifyEmailOtpScreenProps> = ({
  email,
  initialCooldownSeconds = 600,
  alreadyActiveNotice = false,
  onVerifyAndCreate,
  onResendOtp,
  onSwitchedToLinkMode,
  onBack,
}) => {
  const [otpCode, setOtpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(() => Math.max(0, Math.floor(initialCooldownSeconds)));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(
    alreadyActiveNotice
      ? `Your active 6-digit OTP was already sent to ${email}. It stays the same for 10 minutes until used.`
      : null
  );

  useEffect(() => {
    setCooldown(Math.max(0, Math.floor(initialCooldownSeconds)));
  }, [initialCooldownSeconds]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = otpCode.replace(/\D/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      setErrorMsg('Please enter the full 6-digit verification code.');
      return;
    }

    setErrorMsg(null);
    setNoticeMsg(null);
    setSubmitting(true);
    try {
      await onVerifyAndCreate(cleanCode);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Verification failed. Please check your 6-digit code.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending || submitting) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setResending(true);
    try {
      const res = await onResendOtp();
      if (res?.mode === 'verification_link') {
        if (onSwitchedToLinkMode) {
          await onSwitchedToLinkMode(res.linkModeToken);
        }
        return;
      }
      const nextSeconds = Math.max(1, Math.floor(res?.remainingSeconds ?? res?.cooldownSeconds ?? 600));
      setCooldown(nextSeconds);
      if (res?.alreadyActive) {
        setNoticeMsg(`Use the 6-digit OTP already sent to ${email}. It stays active for ${formatCountdown(nextSeconds)}.`);
      } else {
        setOtpCode('');
        setNoticeMsg(`A new 6-digit OTP has been sent to ${email}. Valid for 10 minutes.`);
      }
    } catch (err: any) {
      if (err?.retryAfterSeconds) {
        setCooldown(Math.max(1, Math.floor(Number(err.retryAfterSeconds))));
      }
      setErrorMsg(err?.message || 'Could not send a new verification code right now.');
    } finally {
      setResending(false);
    }
  };

  const isBusy = submitting || resending;

  return (
    <div className="min-h-screen-safe w-full bg-neutral-950 text-white flex items-center justify-center px-4 py-10 relative overflow-y-auto">
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[32rem] h-[22rem] bg-sky-500/12 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-80 h-80 bg-fuchsia-500/8 rounded-full blur-3xl" />
      </div>

      <div className="w-full max-w-md relative z-10 rounded-3xl bg-neutral-900/95 border border-neutral-800 backdrop-blur-xl p-6 sm:p-8 shadow-2xl space-y-6">
        <div className="text-center space-y-3">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <KeyRound className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-black tracking-tight text-white">
            Verify Your Email
          </h1>
          <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
            Enter the 6-digit code sent to{' '}
            <span className="font-semibold text-sky-400 break-all">{email}</span>.
          </p>
          <p className="text-xs text-neutral-400 leading-relaxed">
            This code stays the same and valid for <span className="text-neutral-200 font-semibold">10 minutes</span> until verified.
          </p>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs leading-relaxed flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs leading-relaxed flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{noticeMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="signup-otp-input" className="block text-xs font-semibold text-neutral-300">
              6-Digit Verification Code
            </label>
            <input
              id="signup-otp-input"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={6}
              value={otpCode}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                setOtpCode(digits);
              }}
              placeholder="000000"
              className="w-full h-13 rounded-xl bg-neutral-950/80 border border-neutral-800 px-4 text-center font-mono tabular-nums text-xl font-bold tracking-[0.4em] text-white placeholder:text-neutral-600 focus:outline-none focus:ring-2 focus:ring-sky-500/70 focus:border-sky-500 transition-all"
            />
            <div className="flex items-center justify-between text-xs text-neutral-400 pt-0.5">
              <span>Check inbox or Spam folder</span>
              {cooldown > 0 ? (
                <span className="font-mono tabular-nums text-sky-400 font-semibold">
                  Valid {formatCountdown(cooldown)}
                </span>
              ) : (
                <span className="text-amber-400 font-semibold">Code expired</span>
              )}
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <button
              type="submit"
              disabled={isBusy || otpCode.length !== 6}
              className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verifying &amp; Creating Account...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Verify &amp; Create Account</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleResend}
              disabled={isBusy || cooldown > 0}
              className="w-full h-11 rounded-xl bg-neutral-800 hover:bg-neutral-700 disabled:opacity-50 text-neutral-200 font-semibold text-xs border border-neutral-700 transition-all cursor-pointer flex items-center justify-center gap-2 font-mono tabular-nums"
            >
              {resending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span className="font-sans">Sending OTP...</span>
                </>
              ) : cooldown > 0 ? (
                <span className="font-sans">
                  New OTP available in <span className="font-mono tabular-nums">{formatCountdown(cooldown)}</span>
                </span>
              ) : (
                <>
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span className="font-sans">Send New 6-Digit OTP</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onBack}
              disabled={isBusy}
              className="w-full min-h-[44px] rounded-xl text-xs font-semibold text-neutral-400 hover:text-white transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Sign Up Details</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
