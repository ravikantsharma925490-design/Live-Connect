import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  HardDrive,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  MinusCircle,
  Image,
  Video,
  Mic,
  UserCircle2,
  Clock,
  Pause,
  Play,
  Database,
  ShieldCheck,
  FolderOpen,
} from 'lucide-react';
import { adminApi, AdminStorageStatus } from '@/src/lib/admin/adminApi';
import { cn } from '@/src/lib/utils';

const LIVE_POLL_INTERVAL_MS = 25_000;

function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(2)} GB`;
  return `${(gb / 1024).toFixed(2)} TB`;
}

function formatNumber(val: number | null | undefined): string {
  return Number(val || 0).toLocaleString();
}

function formatRelativeSeconds(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'Not synced yet';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 'Just now';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 3) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ${diffSec % 60}s ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m ago`;
}

function barColorClass(percent: number | null): string {
  if (percent === null) return 'bg-blue-600';
  if (percent >= 90) return 'bg-rose-600';
  if (percent >= 80) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function StatusIndicator({
  status,
}: {
  status: 'connected' | 'not_configured' | 'error';
}) {
  if (status === 'connected') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900/70 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 className="w-3.5 h-3.5" />
        Connected
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/70 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
        <XCircle className="w-3.5 h-3.5" />
        Error
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
      <MinusCircle className="w-3.5 h-3.5" />
      Not Configured
    </span>
  );
}

export const AdminStorageView: React.FC = () => {
  const [data, setData] = useState<AdminStorageStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const hasDataRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchStatus = useCallback(async (opts: { force?: boolean; silent?: boolean } = {}) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (!opts.silent) {
      if (hasDataRef.current) setRefreshing(true);
      else setLoading(true);
    } else {
      setRefreshing(true);
    }

    try {
      const res = await adminApi.getStorageStatus(Boolean(opts.force));
      if (!mountedRef.current) return;
      hasDataRef.current = true;
      setData(res);
      setError(null);
      setNowMs(Date.now());
    } catch (err: any) {
      if (!mountedRef.current) return;
      setError(err?.message || 'Unable to fetch cloud storage status.');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  // Initial load
  useEffect(() => {
    void fetchStatus({ force: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 1-second clock ticker for live "Updated Xs ago"
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Real-time auto-polling while enabled & tab is visible
  useEffect(() => {
    if (!liveEnabled) return;

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchStatus({ force: false, silent: true });
      }
    }, LIVE_POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchStatus({ force: false, silent: true });
      }
    };
    const handleOnline = () => {
      void fetchStatus({ force: true, silent: true });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [liveEnabled, fetchStatus]);

  const alerts = useMemo(() => {
    if (!data) return [];
    const list: Array<{ level: 'warn' | 'critical'; text: string }> = [];

    const cPct = data.cloudinary.creditsUsedPercent;
    if (data.cloudinary.status === 'error') {
      list.push({
        level: 'critical',
        text: `Cloudinary status check failed: ${data.cloudinary.error || 'Connection error'}. Overflow uploads use Backblaze B2.`,
      });
    } else if (cPct !== null && cPct >= 90) {
      list.push({
        level: 'critical',
        text: `Cloudinary monthly credits are at ${cPct}% (${data.cloudinary.creditsUsage.toFixed(2)} / ${data.cloudinary.creditsLimit ?? '?'}).`,
      });
    } else if (cPct !== null && cPct >= 80) {
      list.push({
        level: 'warn',
        text: `Cloudinary monthly credits reached ${cPct}%. Keep Backblaze B2 overflow active.`,
      });
    }

    if (data.b2.status === 'error') {
      list.push({
        level: 'critical',
        text: `Backblaze B2 status check failed: ${data.b2.error || 'Connection error'}.`,
      });
    } else if (data.b2.status === 'connected' && data.b2.usedPercent >= 90) {
      list.push({
        level: 'critical',
        text: `Backblaze B2 is at ${data.b2.usedPercent}% of the 10 GB free tier (${formatBytes(data.b2.totalBytes)} used).`,
      });
    } else if (data.b2.status === 'connected' && data.b2.usedPercent >= 80) {
      list.push({
        level: 'warn',
        text: `Backblaze B2 crossed ${data.b2.usedPercent}% of the 10 GB free tier. Usage above 10 GB is billed pay-as-you-go.`,
      });
    }

    if (data.localFallback.fileCount > 0) {
      list.push({
        level: 'warn',
        text: `${data.localFallback.fileCount} fallback file(s) (${formatBytes(data.localFallback.totalBytes)}) are currently sitting on the local server disk.`,
      });
    }

    return list;
  }, [data]);

  const cloudinaryStoragePct = useMemo(() => {
    if (!data?.cloudinary.storageLimitBytes || data.cloudinary.storageLimitBytes <= 0) return null;
    return Math.min(100, Math.round((data.cloudinary.storageBytes / data.cloudinary.storageLimitBytes) * 1000) / 10);
  }, [data]);

  const cloudinaryBandwidthPct = useMemo(() => {
    if (!data?.cloudinary.bandwidthLimitBytes || data.cloudinary.bandwidthLimitBytes <= 0) return null;
    return Math.min(100, Math.round((data.cloudinary.bandwidthBytes / data.cloudinary.bandwidthLimitBytes) * 1000) / 10);
  }, [data]);

  const b2RemainingBytes = data
    ? Math.max(0, data.b2.freeLimitBytes - data.b2.totalBytes)
    : 0;

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-14 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="h-72 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
          <div className="h-72 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-24 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Real-Time Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Cloud Storage Health
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
            <span>Live monitoring for Cloudinary primary &amp; Backblaze B2 overflow</span>
            <span className="text-slate-300 dark:text-slate-700">•</span>
            <span className="tabular-nums font-medium text-slate-600 dark:text-slate-300">
              Updated {formatRelativeSeconds(data?.fetchedAt, nowMs)}
            </span>
            {data?.cached && (
              <span className="text-[11px] text-slate-400">(cached {data.cacheAgeSeconds}s)</span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setLiveEnabled((v) => !v)}
            className={cn(
              'px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors',
              liveEnabled
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-700 dark:text-emerald-300'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
            title={liveEnabled ? 'Auto-refreshing every 25s' : 'Auto-refresh paused'}
          >
            <span
              className={cn(
                'w-2 h-2 rounded-full',
                liveEnabled ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
              )}
            />
            {liveEnabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{liveEnabled ? 'Live (25s)' : 'Paused'}</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchStatus({ force: true })}
            disabled={refreshing}
            className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Request Error */}
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Alerts */}
      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map((al, i) => (
            <div
              key={i}
              className={cn(
                'p-3 rounded-xl border text-xs flex items-start gap-2.5',
                al.level === 'critical'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900/70 text-rose-700 dark:text-rose-300'
                  : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-300'
              )}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{al.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Primary & Overflow Cards */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Cloudinary Primary Card */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Cloud className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Cloudinary
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Primary Media CDN {data.cloudinary.plan ? `• ${data.cloudinary.plan} plan` : ''}
                  </p>
                </div>
              </div>
              <StatusIndicator status={data.cloudinary.status} />
            </div>

            {data.cloudinary.status === 'not_configured' ? (
              <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                Cloudinary credentials are not configured on the backend server. Uploads automatically fall back to Backblaze B2.
              </div>
            ) : data.cloudinary.status === 'error' ? (
              <div className="p-4 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300">
                {data.cloudinary.error || 'Could not fetch live usage from Cloudinary.'}
              </div>
            ) : (
              <div className="space-y-4">
                {/* Monthly Credits Bar */}
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Monthly Credits
                    </span>
                    <span className="tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {data.cloudinary.creditsUsage.toFixed(2)}
                      {data.cloudinary.creditsLimit ? ` / ${data.cloudinary.creditsLimit}` : ''}
                      {data.cloudinary.creditsUsedPercent !== null
                        ? ` (${data.cloudinary.creditsUsedPercent}%)`
                        : ''}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-500',
                        barColorClass(data.cloudinary.creditsUsedPercent)
                      )}
                      style={{
                        width: `${Math.min(100, Math.max(data.cloudinary.creditsUsedPercent ? 2 : 0, data.cloudinary.creditsUsedPercent ?? 0))}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Storage Bar */}
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Storage Used
                    </span>
                    <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                      {formatBytes(data.cloudinary.storageBytes)}
                      {data.cloudinary.storageLimitBytes
                        ? ` / ${formatBytes(data.cloudinary.storageLimitBytes)}`
                        : ''}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-500',
                        barColorClass(cloudinaryStoragePct)
                      )}
                      style={{
                        width: `${cloudinaryStoragePct !== null ? Math.min(100, Math.max(data.cloudinary.storageBytes > 0 ? 2 : 0, cloudinaryStoragePct)) : 0}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Bandwidth Bar */}
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Bandwidth (30d)
                    </span>
                    <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                      {formatBytes(data.cloudinary.bandwidthBytes)}
                      {data.cloudinary.bandwidthLimitBytes
                        ? ` / ${formatBytes(data.cloudinary.bandwidthLimitBytes)}`
                        : ''}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-500',
                        barColorClass(cloudinaryBandwidthPct)
                      )}
                      style={{
                        width: `${cloudinaryBandwidthPct !== null ? Math.min(100, Math.max(data.cloudinary.bandwidthBytes > 0 ? 2 : 0, cloudinaryBandwidthPct)) : 0}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Quick Metric Grid */}
                <div className="grid grid-cols-3 gap-2.5 pt-1">
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80">
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Total Objects
                    </p>
                    <p className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                      {formatNumber(data.cloudinary.objectsCount || data.cloudinary.resourcesCount)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80">
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Transforms
                    </p>
                    <p className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                      {formatNumber(data.cloudinary.transformationsUsage)}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80">
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Requests
                    </p>
                    <p className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                      {formatNumber(data.cloudinary.requestsCount)}
                    </p>
                  </div>
                </div>

                {data.cloudinary.lastUpdated && (
                  <p className="text-[11px] text-slate-400 tabular-nums">
                    Provider usage snapshot: {data.cloudinary.lastUpdated}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* Backblaze B2 Overflow Card */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Backblaze B2
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    Overflow Private Bucket{data.b2.bucketName ? ` • ${data.b2.bucketName}` : ''}
                  </p>
                </div>
              </div>
              <StatusIndicator status={data.b2.status} />
            </div>

            {data.b2.status === 'not_configured' ? (
              <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                Backblaze B2 environment variables are not configured on this server yet. Add B2 keys in Render to enable private 10 GB overflow storage.
              </div>
            ) : data.b2.status === 'error' ? (
              <div className="p-4 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300">
                {data.b2.error || 'Could not list Backblaze B2 bucket usage.'}
              </div>
            ) : (
              <div className="space-y-4">
                {/* 10 GB Free Limit Bar */}
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Free Tier Space (10 GB)
                    </span>
                    <span className="tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {formatBytes(data.b2.totalBytes)} / 10 GB ({data.b2.usedPercent}%)
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-500',
                        barColorClass(data.b2.usedPercent)
                      )}
                      style={{
                        width: `${Math.min(100, Math.max(data.b2.totalBytes > 0 ? 2 : 0, data.b2.usedPercent))}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums">
                    <span>{formatNumber(data.b2.fileCount)} file(s) stored{data.b2.truncated ? ' (first 20k scanned)' : ''}</span>
                    <span>{formatBytes(b2RemainingBytes)} free left</span>
                  </div>
                </div>

                {/* Folder Breakdown */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <FolderOpen className="w-3.5 h-3.5" />
                    Bucket Breakdown
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { label: 'Profile DPs', stat: data.b2.categories.profile },
                      { label: 'Chat Photos', stat: data.b2.categories.photos },
                      { label: 'Chat Videos', stat: data.b2.categories.videos },
                      { label: 'Voice Notes', stat: data.b2.categories.voiceNotes },
                      { label: 'Other Files', stat: data.b2.categories.other },
                    ].map((row) => (
                      <div
                        key={row.label}
                        className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800/80"
                      >
                        <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                          {row.label}
                        </p>
                        <p className="text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                          {formatBytes(row.stat.bytes)}
                        </p>
                        <p className="text-[10px] text-slate-400 tabular-nums">
                          {formatNumber(row.stat.count)} file(s)
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Database Media Stats, Local Fallback & Retention Policy */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* Local Disk Fallback */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Local Disk Fallback
              </span>
              <Database className="w-4 h-4 text-slate-400" />
            </div>
            <p className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {formatBytes(data.localFallback.totalBytes)}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {formatNumber(data.localFallback.fileCount)} file(s) on server disk
            </p>
          </div>

          {/* Auto-Delete Retention */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Auto-Delete Retention
              </span>
              <Clock className={cn('w-4 h-4', data.retention.enabled ? 'text-emerald-500' : 'text-amber-500')} />
            </div>
            <p className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {data.retention.enabled ? `${data.retention.days} Days` : 'Off (0)'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {data.retention.enabled
                ? 'Older chat media auto-cleans from cloud'
                : 'DP replace & manual deletes still clean immediately'}
            </p>
          </div>

          {/* Provider Reference Distribution */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Message Refs (DB)
              </span>
              <ShieldCheck className="w-4 h-4 text-blue-500" />
            </div>
            <div className="space-y-1 text-xs tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-slate-600 dark:text-slate-400">Cloudinary</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.cloudinaryRefs)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600 dark:text-slate-400">Backblaze B2</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.b2Refs)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600 dark:text-slate-400">Local Disk</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.localRefs)}
                </span>
              </div>
            </div>
          </div>

          {/* Media Category Counts */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block">
              Media Records (DB)
            </span>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs tabular-nums">
              <div className="flex items-center justify-between gap-1">
                <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                  <UserCircle2 className="w-3.5 h-3.5 text-slate-400" />
                  DPs
                </span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.profilePhotos)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                  <Image className="w-3.5 h-3.5 text-slate-400" />
                  Photos
                </span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.chatPhotos)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                  <Video className="w-3.5 h-3.5 text-slate-400" />
                  Videos
                </span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.chatVideos)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                  <Mic className="w-3.5 h-3.5 text-slate-400" />
                  Voice
                </span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {formatNumber(data.databaseStats.chatVoiceNotes)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Privacy / Security note */}
      <p className="text-[11px] text-slate-400 dark:text-slate-500">
        Super Admin only • API keys, secrets, and bucket IDs stay strictly on the backend and are never exposed here.
      </p>
    </div>
  );
};
