import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Loader2, RefreshCw, Search, ShieldOff } from 'lucide-react';
import { adminApi } from '@/src/lib/admin/adminApi';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { AdminPagination } from './AdminPagination';
import { cn } from '@/src/lib/utils';

export const AdminVerifiedView: React.FC = () => {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const loadVerified = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await adminApi.getUsers({
          q: query.trim() || undefined,
          verified: 'verified',
          page,
          limit: pageSize,
          refresh,
        });
        setUsers(res.users || []);
        setTotal(Number(res.total ?? (res.users || []).length));
        setTotalPages(Number(res.totalPages ?? 1));
      } catch (err: any) {
        setError(err?.message || 'Failed to load verified accounts.');
      } finally {
        setLoading(false);
      }
    },
    [query, page, pageSize]
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void loadVerified(false);
    }, 200);
    return () => clearTimeout(t);
  }, [loadVerified]);

  const handleRemoveBadge = async (userId: string, label: string) => {
    if (busyId) return;
    setBusyId(userId);
    setError(null);
    try {
      await adminApi.toggleVerifyUser(userId, false);
      setToast(`Removed blue badge from ${label}.`);
      setTimeout(() => setToast(null), 3000);
      await loadVerified(false);
    } catch (err: any) {
      setError(err?.message || 'Failed to remove verified badge.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <BadgeCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <span>Verified Accounts ({total.toLocaleString()})</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            All users currently holding the LiveConnect blue verification badge
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadVerified(true)}
          className="self-start sm:self-auto px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
          <span>Refresh</span>
        </button>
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

      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search verified name, @username, or email..."
          className="w-full ps-10 pr-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
        />
      </div>

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        {loading && users.length === 0 ? (
          <div className="py-12 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
          </div>
        ) : users.length === 0 ? (
          <p className="py-12 text-center text-xs text-slate-400">No verified accounts found.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-2.5 px-4 text-start font-semibold">Verified User</th>
                  <th className="py-2.5 px-3 text-start font-semibold hidden md:table-cell">Email</th>
                  <th className="py-2.5 px-3 text-start font-semibold">Status</th>
                  <th className="py-2.5 px-3 text-end font-semibold hidden sm:table-cell">Joined</th>
                  <th className="py-2.5 px-4 text-end font-semibold">Badge Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar
                          src={u.avatarUrl}
                          name={u.displayName || u.username}
                          id={u.id}
                          className="w-8 h-8 rounded-lg shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
                            <span className="truncate max-w-[180px]">{u.displayName}</span>
                            <VerifiedBadge size="xs" />
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 truncate max-w-[180px]">
                            @{u.username}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 hidden md:table-cell text-slate-600 dark:text-slate-300 truncate max-w-[220px]">
                      {u.email || '—'}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={cn(
                          'inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase',
                          u.status === 'active'
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                            : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                        )}
                      >
                        {u.status === 'disabled' ? 'banned' : u.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-end hidden sm:table-cell text-slate-400 tabular-nums">
                      {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}
                    </td>
                    <td className="py-3 px-4 text-end">
                      <button
                        type="button"
                        disabled={busyId === u.id}
                        onClick={() => void handleRemoveBadge(u.id, `@${u.username || u.displayName}`)}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {busyId === u.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <ShieldOff className="w-3 h-3" />
                        )}
                        <span>Remove Badge</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <AdminPagination
          page={page}
          pageSize={pageSize}
          total={total}
          totalPages={totalPages}
          loading={loading}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
        />
      </div>
    </div>
  );
};
