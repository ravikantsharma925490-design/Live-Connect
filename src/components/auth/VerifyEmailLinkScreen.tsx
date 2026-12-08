import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LogOut,
  MailCheck,
  RefreshCw,
} from 'lucide-react';

interface VerifyEmailLinkScreenProps {
  email: string;
  initialCooldownSeconds?: number;
  initialError?: string | null;
  onCheckVerified: () => Promise<{ verified: boolean }>;
  onResendLink: () => Promise<{ alreadyVerified?: boolean; cooldownSeconds?: number }>;
  onSignOut: () => Promise<void> | void;
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const VerifyEmailLinkScreen: React.FC<VerifyEmailLinkScreenProps> = ({
  email,
  initialCooldownSeconds = 0,
  initialError = null,
  onCheckVerified,
  onResendLink,
  onSignOut,
}) => {
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(() => Math.max(0, Math.floor(initialCooldownSeconds)));
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    if (initialError) {
      setErrorMsg(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    setCooldown((prev) => Math.max(prev, Math.floor(initialCooldownSeconds)));
  }, [initialCooldownSeconds]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  // Automatically check verification when user switches back from Gmail / browser tab
  useEffect(() => {
    const handleResumeCheck = async () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      try {
        await onCheckVerified();
      } catch {}
    };
    window.addEventListener('focus', handleResumeCheck);
    document.addEventListener('visibilitychange', handleResumeCheck);
    return () => {
      window.removeEventListener('focus', handleResumeCheck);
      document.removeEventListener('visibilitychange', handleResumeCheck);
    };
  }, [onCheckVerified]);

  const handleManualCheck = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setChecking(true);
    try {
      const res = await onCheckVerified();
      if (!res.verified) {
        setErrorMsg(
          'Your email is not verified yet. Open the verification link sent to your inbox (check Spam too) and tap this button again.'
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not verify your email status right now.');
    } finally {
      setChecking(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setResending(true);
    try {
      const res = await onResendLink();
      if (res?.alreadyVerified) {
        return;
      }
      setCooldown(Math.max(60, Math.floor(res?.cooldownSeconds ?? 600)));
      setNoticeMsg(`A new verification link has been sent to ${email || 'your email'}. Valid for 10 minutes.`);
    } catch (err: any) {
      if (err?.retryAfterSeconds) {
        setCooldown(Math.max(1, Math.floor(Number(err.retryAfterSeconds))));
      }
      const code = err?.code || '';
      if (code === 'auth/too-many-requests') {
        setErrorMsg('Please wait before requesting another verification link.');
      } else {
        setErrorMsg(err?.message || 'Failed to resend verification link.');
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen-safe w-full bg-neutral-950 text-white flex items-center justify-center px-4 py-10 relative overflow-y-auto">
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[32rem] h-[22rem] bg-sky-500/12 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-80 h-80 bg-emerald-500/8 rounded-full blur-3xl" />
      </div>

      <div className="w-full max-w-md relative z-10 rounded-3xl bg-neutral-900/95 border border-neutral-800 backdrop-blur-xl p-6 sm:p-8 shadow-2xl space-y-6">
        <div className="text-center space-y-3">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <MailCheck className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-black tracking-tight text-white">
            Verify Your Email Link
          </h1>
          <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
            Daily OTP limit was reached, so we sent an automatic verification link to{' '}
            <span className="font-semibold text-sky-400 break-all">{email || 'your email'}</span>.
          </p>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Open your inbox (or Spam), click the link (stays active for <span className="text-neutral-200 font-semibold">10 minutes</span>), then tap{' '}
            <span className="text-neutral-200 font-semibold">I&apos;ve Verified &mdash; Continue</span>.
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

        <div className="space-y-3">
          <button
            type="button"
            onClick={handleManualCheck}
            disabled={checking}
            className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all cursor-pointer flex items-center justify-center gap-2"
          >
            {checking ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Checking Verification...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>I&apos;ve Verified &mdash; Continue</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleResend}
            disabled={resending || cooldown > 0}
            className="w-full h-11 rounded-xl bg-neutral-800 hover:bg-neutral-700 disabled:opacity-50 text-neutral-200 font-semibold text-xs border border-neutral-700 transition-all cursor-pointer flex items-center justify-center gap-2"
          >
            {resending ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Sending Link...</span>
              </>
            ) : cooldown > 0 ? (
              <span>
                New Link available in <span className="font-mono tabular-nums">{formatCountdown(cooldown)}</span>
              </span>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Resend Verification Link</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void onSignOut()}
            className="w-full h-10 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white transition-colors cursor-pointer flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Log Out / Use Another Account</span>
          </button>
        </div>
      </div>
    </div>
  );
};
