import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Info, Loader2, RefreshCw, Send, Users } from 'lucide-react';
import { adminApi } from '@/src/lib/admin/adminApi';
import { cn } from '@/src/lib/utils';

export const AdminBroadcastView: React.FC = () => {
  const [broadcasts, setBroadcasts] = useState<
    Array<{
      id: string;
      title: string;
      message: string;
      createdBy: string;
      createdByEmail?: string | null;
      createdAt: string;
    }>
  >([]);
  const [estimatedRecipients, setEstimatedRecipients] = useState(0);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const loadBroadcasts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.getBroadcasts();
      setBroadcasts(res.broadcasts || []);
      setEstimatedRecipients(Number(res.estimatedRecipients || 0));
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Failed to load broadcast history.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBroadcasts();
  }, [loadBroadcasts]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !message.trim() || sending) return;
    setSending(true);
    setNotice(null);
    try {
      const res = await adminApi.sendBroadcast({
        title: title.trim(),
        message: message.trim(),
      });
      setTitle('');
      setMessage('');
      setNotice({
        kind: 'ok',
        text: `Broadcast queued for ~${res.estimatedRecipients.toLocaleString()} active users (in-app notifications).`,
      });
      await loadBroadcasts();
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Failed to send broadcast notification.' });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Bell className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <span>Broadcast Notifications</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Send an announcement notification to every active LiveConnect user
          </p>
        </div>
        <div className="px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900 text-xs font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5 self-start sm:self-auto">
          <Users className="w-3.5 h-3.5" />
          <span className="tabular-nums">~{estimatedRecipients.toLocaleString()} active recipients</span>
        </div>
      </div>

      <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
        <Info className="w-4 h-4 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          This delivers <strong>in-app notifications</strong> into every user&apos;s Notifications bell and saves the announcement permanently in Firestore. Background OS push when the app is completely closed requires Firebase Cloud Messaging (FCM) setup separately.
        </p>
      </div>

      {notice && (
        <div
          className={cn(
            'px-4 py-2.5 rounded-xl border text-xs font-semibold',
            notice.kind === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
          )}
        >
          {notice.text}
        </div>
      )}

      <form
        onSubmit={handleSend}
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
      >
        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Notification Title
          </label>
          <input
            type="text"
            required
            maxLength={160}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. New Feature Update in LiveConnect!"
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Message
          </label>
          <textarea
            rows={4}
            required
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Write a clear, helpful message for all users..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
          <p className="text-[11px] text-slate-400 mt-1 text-right tabular-nums">
            {message.length} / 1000
          </p>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={sending || !title.trim() || !message.trim()}
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>Send to All Users</span>
          </button>
        </div>
      </form>

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Recent Broadcasts ({broadcasts.length})
          </h3>
          <button
            type="button"
            onClick={() => void loadBroadcasts()}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
            Refresh
          </button>
        </div>
        {loading && broadcasts.length === 0 ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          </div>
        ) : broadcasts.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">No broadcasts sent yet.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {broadcasts.map((item) => (
              <div key={item.id} className="px-5 py-3.5 space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">{item.title}</p>
                  <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                  {item.message}
                </p>
                {item.createdByEmail && (
                  <p className="text-[11px] text-slate-400">Sent by {item.createdByEmail}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
