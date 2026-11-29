import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  CheckCircle2,
  Clock,
  XCircle,
  ExternalLink,
  Loader2,
  AlertCircle,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { Profile, VerificationStatusResponse } from '@/src/types';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { cn } from '@/src/lib/utils';

interface RequestVerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: Profile | null;
  onVerificationUpdated?: () => void;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const RequestVerificationModal: React.FC<RequestVerificationModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onVerificationUpdated,
}) => {
  const [statusData, setStatusData] = useState<VerificationStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [reason, setReason] = useState('');
  const [link, setLink] = useState('');

  const loadStatus = useCallback(async () => {
    if (!currentUser?.id) return;
    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) return;
      const res = await fetch('/api/verification-request/status', { headers });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Could not load verification status.');
      }
      setStatusData(data);
    } catch (err: any) {
      setError(err?.message || 'Could not check verification eligibility.');
    } finally {
      setLoading(false);
    }
  }, [currentUser?.id]);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
      setSuccessMsg(null);
      return;
    }
    setFullName(currentUser?.display_name || '');
    setReason('');
    setLink('');
    void loadStatus();
  }, [isOpen, currentUser?.display_name, loadStatus]);

  if (!isOpen) return null;

  const isAlreadyVerified = Boolean(currentUser?.is_verified || statusData?.isVerified);
  const latest = statusData?.latestRequest || null;
  const canApply = Boolean(!isAlreadyVerified && statusData?.canRequest);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccessMsg(null);

    const cleanName = fullName.trim();
    const cleanReason = reason.trim();
    const cleanLink = link.trim();

    if (cleanName.length < 2 || cleanName.length > 100) {
      setError('Please enter your full name (2 to 100 characters).');
      return;
    }
    if (cleanReason.length < 10 || cleanReason.length > 600) {
      setError('Please provide a short reason (at least 10 characters).');
      return;
    }
    if (cleanLink && !isSafeHttpUrl(cleanLink)) {
      setError('Optional link must start with https:// or http://');
      return;
    }

    setSubmitting(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/verification-request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          fullName: cleanName,
          reason: cleanReason,
          link: cleanLink || undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to submit verification request.');
      }
      setSuccessMsg('Verification request submitted. We will notify you once it is reviewed.');
      setReason('');
      setLink('');
      await loadStatus();
      onVerificationUpdated?.();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('liveconnect_verification_updated'));
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to submit verification request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 w-full max-w-md rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 md:p-5 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-800/40">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-[#0095F6]/10 flex items-center justify-center">
              <VerifiedBadge size="md" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-neutral-900 dark:text-neutral-100">
                Request Verification
              </h3>
              <p className="text-xs text-neutral-500">
                Apply for the LiveConnect blue verified badge
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-4">
          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-neutral-500">
              <Loader2 className="w-6 h-6 animate-spin text-[#0095F6]" />
              <span>Checking verification status...</span>
            </div>
          ) : (
            <>
              {error && (
                <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 flex items-start gap-2.5 text-xs text-red-600 dark:text-red-400">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="flex-1">{error}</span>
                </div>
              )}

              {successMsg && (
                <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="flex-1">{successMsg}</span>
                </div>
              )}

              {isAlreadyVerified && (
                <div className="p-4 rounded-2xl bg-[#0095F6]/10 border border-[#0095F6]/30 flex items-center gap-3">
                  <VerifiedBadge size="md" />
                  <div>
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                      Account Verified
                    </h4>
                    <p className="text-xs text-neutral-600 dark:text-neutral-300 mt-0.5">
                      Your blue verified badge is active on your profile, chats, and Families.
                    </p>
                  </div>
                </div>
              )}

              {!isAlreadyVerified && latest && (
                <div
                  className={cn(
                    'p-4 rounded-2xl border space-y-2',
                    latest.status === 'pending' &&
                      'bg-amber-500/10 border-amber-500/30',
                    latest.status === 'approved' &&
                      'bg-emerald-500/10 border-emerald-500/30',
                    latest.status === 'rejected' &&
                      'bg-rose-500/10 border-rose-500/30'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                      {latest.status === 'pending' && (
                        <>
                          <Clock className="w-4 h-4 text-amber-500" />
                          <span className="text-amber-700 dark:text-amber-300">Status: Pending Review</span>
                        </>
                      )}
                      {latest.status === 'approved' && (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                          <span className="text-emerald-700 dark:text-emerald-300">Status: Approved</span>
                        </>
                      )}
                      {latest.status === 'rejected' && (
                        <>
                          <XCircle className="w-4 h-4 text-rose-500" />
                          <span className="text-rose-700 dark:text-rose-300">Status: Rejected</span>
                        </>
                      )}
                    </span>
                    <span className="text-[11px] text-neutral-500">
                      {new Date(latest.createdAt).toLocaleDateString()}
                    </span>
                  </div>

                  <p className="text-xs text-neutral-700 dark:text-neutral-200">
                    <span className="font-semibold">Name:</span> {latest.fullName}
                  </p>
                  <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                    <span className="font-semibold text-neutral-800 dark:text-neutral-200">Reason:</span>{' '}
                    {latest.reason}
                  </p>

                  {latest.link && isSafeHttpUrl(latest.link) && (
                    <a
                      href={latest.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#0095F6] hover:underline break-all"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>{latest.link}</span>
                    </a>
                  )}

                  {latest.status === 'rejected' && (
                    <div className="pt-2 mt-2 border-t border-rose-500/20 space-y-1">
                      <p className="text-xs text-rose-700 dark:text-rose-300 font-medium">
                        {latest.rejectionReason
                          ? `Admin reason: ${latest.rejectionReason}`
                          : 'Your previous verification request was not approved.'}
                      </p>
                      {statusData && statusData.cooldownDaysRemaining > 0 && (
                        <p className="text-[11px] text-neutral-600 dark:text-neutral-400">
                          You can submit a new request in {statusData.cooldownDaysRemaining}{' '}
                          {statusData.cooldownDaysRemaining === 1 ? 'day' : 'days'}.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!isAlreadyVerified && statusData?.blockedReason && latest?.status !== 'pending' && latest?.status !== 'rejected' && (
                <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{statusData.blockedReason}</span>
                </div>
              )}

              {canApply && (
                <form onSubmit={handleSubmit} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Full Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      maxLength={100}
                      required
                      placeholder="Your full real or creator name"
                      className="w-full px-3.5 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-[#0095F6]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Why should you be verified? <span className="text-rose-500">*</span>
                    </label>
                    <textarea
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      maxLength={600}
                      required
                      placeholder="Briefly describe who you are and why your account needs verification..."
                      className="w-full px-3.5 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-[#0095F6] resize-none"
                    />
                    <div className="flex justify-end mt-1">
                      <span className="text-[11px] text-neutral-400">{reason.length}/600</span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Social Media or Website Link <span className="text-neutral-400 font-normal">(Optional)</span>
                    </label>
                    <input
                      type="url"
                      value={link}
                      onChange={(e) => setLink(e.target.value)}
                      maxLength={500}
                      placeholder="https://instagram.com/username"
                      className="w-full px-3.5 py-2.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-[#0095F6]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 rounded-2xl bg-[#0095F6] hover:bg-[#0081d6] disabled:opacity-60 text-white font-bold text-sm shadow-md shadow-[#0095F6]/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Submitting...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span>Submit Verification Request</span>
                      </>
                    )}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
