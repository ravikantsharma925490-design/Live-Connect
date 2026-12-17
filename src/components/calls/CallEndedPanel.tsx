import React from 'react';
import { Phone, Video, MessageSquare, X, Clock } from 'lucide-react';
import { CallType, Profile } from '@/src/types';
import { cn, formatDuration, getAvatarColor, getInitials } from '@/src/lib/utils';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';
import { CallEndedAd, CallEndedAdCallStatus } from '@/src/components/ads/CallEndedAd';

export interface EndedCallSummary {
  callId: string;
  peer: Profile;
  callType: CallType;
  durationSeconds: number;
  status: CallEndedAdCallStatus;
  endedAt: number;
}

interface CallEndedPanelProps {
  summary: EndedCallSummary | null;
  onCallAgain: (peer: Profile, callType: CallType) => void;
  onBackToChat: (peer: Profile) => void;
  onClose: () => void;
  onReportAd?: () => void;
}

export const CallEndedPanel: React.FC<CallEndedPanelProps> = ({
  summary,
  onCallAgain,
  onBackToChat,
  onClose,
  onReportAd,
}) => {
  if (!summary) return null;

  const { callId, peer, callType, durationSeconds, status } = summary;
  const displayName = peer?.display_name || peer?.username || 'User';
  const isVideo = callType === 'video';

  const statusTitle =
    status === 'ended'
      ? 'Call ended'
      : status === 'rejected'
        ? 'Call declined'
        : status === 'failed'
          ? 'Call failed'
          : 'No answer';

  const formattedDuration =
    status === 'ended'
      ? formatDuration(Math.max(0, durationSeconds))
      : status === 'rejected'
        ? 'Declined'
        : status === 'failed'
          ? 'Disconnected'
          : 'Unanswered';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-ended-heading"
    >
      <div className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white w-full max-w-md rounded-3xl px-4 py-6 sm:p-7 shadow-2xl border border-neutral-200 dark:border-neutral-800 flex flex-col items-center text-center relative animate-in zoom-in-95 duration-150 max-h-[92vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close call summary"
          className="absolute top-4 end-4 p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Peer Avatar */}
        <div className="relative mb-3.5 mt-1">
          {peer?.avatar_url ? (
            <img
              src={resolveServerUrl(peer.avatar_url)}
              alt={displayName}
              className="w-20 h-20 rounded-full object-cover border-2 border-neutral-200 dark:border-neutral-700 shadow-md"
            />
          ) : (
            <div
              className={cn(
                'w-20 h-20 rounded-full flex items-center justify-center font-bold text-2xl text-white border-2 border-neutral-200 dark:border-neutral-700 shadow-md',
                getAvatarColor(peer?.id || displayName)
              )}
            >
              {getInitials(displayName)}
            </div>
          )}
          <span className="absolute -bottom-1 -end-1 w-7 h-7 rounded-full bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 flex items-center justify-center text-neutral-700 dark:text-neutral-200 shadow-xs">
            {isVideo ? <Video className="w-3.5 h-3.5" /> : <Phone className="w-3.5 h-3.5" />}
          </span>
        </div>

        <h2
          id="call-ended-heading"
          className="text-lg font-extrabold text-neutral-900 dark:text-white tracking-tight"
        >
          {statusTitle}
        </h2>

        <p className="text-sm font-semibold text-neutral-700 dark:text-neutral-200 mt-0.5">
          {displayName}
        </p>

        <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-neutral-100 dark:bg-neutral-800 text-xs font-mono font-medium text-neutral-600 dark:text-neutral-300">
          <Clock className="w-3.5 h-3.5 text-neutral-400" />
          <span>{formattedDuration}</span>
        </div>

        {/* Action Buttons */}
        <div className="mt-6 w-full grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onCallAgain(peer, callType)}
            className="py-3 px-4 rounded-2xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs shadow-md shadow-sky-600/20 flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer"
          >
            {isVideo ? <Video className="w-4 h-4" /> : <Phone className="w-4 h-4" />}
            <span>Call again</span>
          </button>

          <button
            type="button"
            onClick={() => onBackToChat(peer)}
            className="py-3 px-4 rounded-2xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-100 font-bold text-xs border border-neutral-200 dark:border-neutral-700 flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer"
          >
            <MessageSquare className="w-4 h-4" />
            <span>Back to chat</span>
          </button>
        </div>

        {/* Optional Post-Call Ad Placement (renders nothing when disabled or ineligible; mt-6 = 24px spacing) */}
        <CallEndedAd
          callId={callId}
          callStatus={status}
          durationSeconds={durationSeconds}
          onReportAd={onReportAd}
        />
      </div>
    </div>
  );
};
