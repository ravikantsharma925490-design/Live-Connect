import React, { useCallback, useEffect, useState } from 'react';
import {
  BadgeCheck,
  CheckCircle2,
  XCircle,
  RefreshCw,
  ExternalLink,
  Loader2,
  Clock,
} from 'lucide-react';
import { adminApi } from '@/src/lib/admin/adminApi';
import type { VerificationRequestRecord } from '@/src/types';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { cn } from '@/src/lib/utils';

type StatusFilter = 'pending' | 'approved' | 'rejected' | 'all';

function getSafeHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const AdminVerificationRequestsView: React.FC = () => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
  const [requests, setRequests] = useState<VerificationRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Inline rejection drawer state per request
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3500);
  };

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getVerificationRequests(statusFilter);
      setRequests(Array.isArray(res.requests) ? res.requests : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load verification requests.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const handleApprove = async (reqItem: VerificationRequestRecord) => {
    setBusyId(reqItem.id);
    setError(null);
    try {
      await adminApi.approveVerificationRequest(reqItem.id);
      notify(`Approved verification for @${reqItem.user?.username || reqItem.fullName}.`);
      setRejectingId(null);
      await loadRequests();
    } catch (err: any) {
      setError(err?.message || 'Could not approve verification request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async (reqItem: VerificationRequestRecord) => {
    setBusyId(reqItem.id);
    setError(null);
    try {
      const reason = (rejectReasons[reqItem.id] || '').trim();
      await adminApi.rejectVerificationRequest(reqItem.id, reason || undefined);
      notify(`Rejected verification request for @${reqItem.user?.username || reqItem.fullName}.`);
      setRejectingId(null);
      setRejectReasons((prev) => {
        const next = { ...prev };
        delete next[reqItem.id];
        return next;
      });
      await loadRequests();
    } catch (err: any) {
      setError(err?.message || 'Could not reject verification request.');
    } finally {
      setBusyId(null);
    }
  };

  const statusTone = (status: string) => {
    if (status === 'approved') {
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/50';
    }
    if (status === 'rejected') {
      return 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/50';
    }
    return 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/50';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Verification Requests ({requests.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Review blue badge applications from users and approve or reject with an optional reason
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="all">All Requests</option>
          </select>
          <button
            type="button"
            onClick={() => void loadRequests()}
            className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {toast && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          {toast}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/70">
        {loading && requests.length === 0 ? (
          <div className="py-12 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : requests.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <BadgeCheck className="w-7 h-7 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-xs text-slate-400">
              No {statusFilter === 'all' ? '' : statusFilter} verification requests found.
            </p>
          </div>
        ) : (
          requests.map((item) => {
            const safeLink = getSafeHttpUrl(item.link);
            const isBusy = busyId === item.id;
            const isRejectOpen = rejectingId === item.id;

            return (
              <div key={item.id} className="p-4 sm:p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <UserAvatar
                      src={item.user?.avatarUrl || null}
                      name={item.user?.displayName || item.fullName}
                      id={item.userId}
                      className="w-10 h-10 rounded-xl shrink-0"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {item.user?.displayName || item.fullName}
                        </span>
                        {item.user?.isVerified && <VerifiedBadge size="xs" />}
                        <span className="text-xs font-mono text-slate-400">
                          @{item.user?.username || 'user'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Applicant name: <span className="font-semibold text-slate-700 dark:text-slate-200">{item.fullName}</span>
                        {item.user?.email ? ` · ${item.user.email}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-400 flex items-center gap-1 tabular-nums">
                        <Clock className="w-3 h-3" />
                        <span>Submitted {new Date(item.createdAt).toLocaleString()}</span>
                      </p>
                    </div>
                  </div>

                  <span
                    className={cn(
                      'self-start px-2.5 py-1 rounded-md border text-[11px] font-bold uppercase tracking-wide shrink-0',
                      statusTone(item.status)
                    )}
                  >
                    {item.status}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-2 text-xs">
                  <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {item.reason}
                  </p>
                  {safeLink && (
                    <a
                      href={safeLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium break-all"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>{safeLink}</span>
                    </a>
                  )}
                  {item.status === 'rejected' && item.rejectionReason && (
                    <p className="pt-1 border-t border-slate-200 dark:border-slate-800 text-rose-600 dark:text-rose-400">
                      <span className="font-semibold">Rejection reason:</span> {item.rejectionReason}
                    </p>
                  )}
                </div>

                {item.status === 'pending' && (
                  <div className="space-y-2.5">
                    {isRejectOpen ? (
                      <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-900/60 space-y-2.5">
                        <label className="block text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                          Rejection reason (optional, shown to user)
                        </label>
                        <input
                          type="text"
                          value={rejectReasons[item.id] || ''}
                          onChange={(e) =>
                            setRejectReasons((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          maxLength={500}
                          placeholder="e.g. Insufficient public notability or missing profile link"
                          className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 text-xs text-slate-900 dark:text-slate-100"
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setRejectingId(null)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConfirmReject(item)}
                            className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>Confirm Reject</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setRejectingId(item.id)}
                          className="px-3.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApprove(item)}
                          className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          <span>Approve</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
