import { DisappearingDurationSeconds } from '@/src/types';

export type SharedMediaTabType = 'media' | 'links' | 'docs';

export interface SharedMediaItem {
  id: string;
  messageId: string;
  kind?: 'image' | 'video';
  url: string;
  caption?: string;
  domain?: string;
  snippet?: string;
  fileName?: string;
  senderId: string;
  senderName: string;
  createdAt: string;
}

export function formatDisappearingDurationLabel(seconds: number): string {
  switch (seconds) {
    case 86400:
      return '24 hours';
    case 604800:
      return '7 days';
    case 7776000:
      return '90 days';
    default:
      return 'Off';
  }
}

export function formatDisappearingShortBadge(seconds?: number | null): string {
  switch (seconds) {
    case 86400:
      return '24h';
    case 604800:
      return '7d';
    case 7776000:
      return '90d';
    default:
      return '';
  }
}

export const DISAPPEARING_OPTIONS: Array<{
  seconds: DisappearingDurationSeconds;
  labelKey: string;
  defaultLabel: string;
}> = [
  { seconds: 0, labelKey: 'chat.disappearingOff', defaultLabel: 'Off' },
  { seconds: 86400, labelKey: 'chat.disappearing24h', defaultLabel: '24 hours' },
  { seconds: 604800, labelKey: 'chat.disappearing7d', defaultLabel: '7 days' },
  { seconds: 7776000, labelKey: 'chat.disappearing90d', defaultLabel: '90 days' },
];

export function isMessageExpired(
  msg?: { expires_at?: string | null } | null,
  nowMs: number = Date.now()
): boolean {
  if (!msg?.expires_at) return false;
  const expMs = new Date(msg.expires_at).getTime();
  return Number.isFinite(expMs) && expMs <= nowMs;
}

export function stripMessageContentForSearch(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw;
  text = text.replace(/^\[REPLY:[^\]]+\]\s*/i, '');
  if (/^\[(CALL_LOG|STICKER|VOICE):/i.test(text.trim())) {
    return '';
  }
  const imgMatch = text.match(/^\[IMAGE:([^\]]+)\](.*)$/s);
  if (imgMatch) {
    return (imgMatch[2] || '').trim();
  }
  const vidMatch = text.match(/^\[VIDEO:([^\]]+)\](.*)$/s);
  if (vidMatch) {
    return (vidMatch[2] || '').trim();
  }
  const docMatch = text.match(/^\[DOC:([^\]]+)\](.*)$/s);
  if (docMatch) {
    const inside = docMatch[1] || '';
    const pipeIdx = inside.indexOf('|');
    const name = pipeIdx >= 0 ? inside.slice(pipeIdx + 1) : '';
    const trailing = (docMatch[2] || '').trim();
    return [name, trailing].filter(Boolean).join(' ').trim();
  }
  return text.trim();
}

export function parseMediaBracket(
  content: string,
  prefix: '[IMAGE:' | '[VIDEO:'
): { url: string; caption: string } | null {
  const clean = content.replace(/^\[REPLY:[^\]]+\]\s*/i, '');
  if (!clean.startsWith(prefix)) return null;
  const closeIdx = clean.indexOf(']');
  if (closeIdx <= prefix.length) return null;
  const url = clean.slice(prefix.length, closeIdx).trim();
  const caption = clean.slice(closeIdx + 1).trim();
  return url ? { url, caption } : null;
}

export function parseDocBracket(
  content: string
): { url: string; fileName: string } | null {
  const clean = content.replace(/^\[REPLY:[^\]]+\]\s*/i, '');
  if (!clean.startsWith('[DOC:')) return null;
  const closeIdx = clean.indexOf(']');
  if (closeIdx <= 5) return null;
  const inside = clean.slice(5, closeIdx).trim();
  const pipeIdx = inside.indexOf('|');
  const url = (pipeIdx >= 0 ? inside.slice(0, pipeIdx) : inside).trim();
  const fileName = (pipeIdx >= 0 ? inside.slice(pipeIdx + 1) : '').trim() || 'Document';
  return url ? { url, fileName } : null;
}

export function isDocUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const path = parsed.pathname.toLowerCase();
    return /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|zip|rar|7z|rtf|odt|ods)$/i.test(path);
  } catch {
    return false;
  }
}

export function extractLinksFromText(text: string): Array<{ url: string; domain: string }> {
  if (!text) return [];
  const urlMatches = text.match(/https?:\/\/[^\s<>"'\])]+/gi);
  if (!urlMatches) return [];
  const results: Array<{ url: string; domain: string }> = [];
  for (const rawUrl of urlMatches) {
    const cleaned = rawUrl.replace(/[.,!?;:]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        results.push({
          url: parsed.toString(),
          domain: parsed.hostname.replace(/^www\./i, ''),
        });
      }
    } catch {}
  }
  return results;
}
