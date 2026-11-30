import { Conversation, ConversationMuteDuration } from '@/src/types';

export const MAX_PINNED_CHATS = 3;

export const CONV_MUTE_OPTIONS: Array<{
  id: ConversationMuteDuration;
  labelKey: string;
  defaultLabel: string;
  durationMs: number | null;
}> = [
  { id: '1h', labelKey: 'mute.1h', defaultLabel: '1 hour', durationMs: 60 * 60 * 1000 },
  { id: '8h', labelKey: 'mute.8h', defaultLabel: '8 hours', durationMs: 8 * 60 * 60 * 1000 },
  { id: '1w', labelKey: 'mute.1w', defaultLabel: '1 week', durationMs: 7 * 24 * 60 * 60 * 1000 },
  { id: 'always', labelKey: 'mute.always', defaultLabel: 'Always', durationMs: null },
];

export function computeConvMuteValuesClient(duration: ConversationMuteDuration): {
  isMutedAlways: boolean;
  mutedUntil: string | null;
} {
  if (duration === 'off') {
    return { isMutedAlways: false, mutedUntil: null };
  }
  if (duration === 'always') {
    return { isMutedAlways: true, mutedUntil: null };
  }
  const opt = CONV_MUTE_OPTIONS.find((o) => o.id === duration);
  if (!opt || !opt.durationMs) {
    return { isMutedAlways: false, mutedUntil: null };
  }
  return {
    isMutedAlways: false,
    mutedUntil: new Date(Date.now() + opt.durationMs).toISOString(),
  };
}

export function isConversationMuted(conv?: {
  is_muted_always?: boolean;
  muted_until?: string | null;
  is_muted?: boolean;
} | null): boolean {
  if (!conv) return false;
  if (conv.is_muted_always) return true;
  if (conv.muted_until) {
    const expMs = new Date(conv.muted_until).getTime();
    return Number.isFinite(expMs) && expMs > Date.now();
  }
  return Boolean(conv.is_muted && !conv.muted_until);
}

export function getConversationActivityTime(conv: Conversation): number {
  return Math.max(
    new Date(conv.updated_at || 0).getTime(),
    new Date(conv.last_message?.created_at || 0).getTime()
  );
}

export function sortConversations(convs: Conversation[]): Conversation[] {
  return [...convs].sort((a, b) => {
    const pinA = a.is_pinned ? 1 : 0;
    const pinB = b.is_pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    if (pinA === 1 && pinB === 1) {
      const pTimeA = new Date(a.pinned_at || 0).getTime();
      const pTimeB = new Date(b.pinned_at || 0).getTime();
      if (pTimeA !== pTimeB) return pTimeA - pTimeB;
    }
    return getConversationActivityTime(b) - getConversationActivityTime(a);
  });
}
