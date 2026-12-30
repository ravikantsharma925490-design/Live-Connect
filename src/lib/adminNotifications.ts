import { AppNotification } from '@/src/types';

export const SYSTEM_ADMIN_NOTIF_TYPES = new Set<string>([
  'account_warning',
  'account_restricted',
  'account_suspended',
  'account_disabled',
  'account_restored',
  'appeal_update',
  'verification_approved',
  'verification_rejected',
  'security_alert',
]);

export const SUPPORT_NOTIF_TYPES = new Set<string>(['support_reply']);

export const OFFICIAL_NOTIF_TYPES = new Set<string>(['announcement', 'official_chat']);

export const RULE_BROKEN_NOTIF_TYPES = new Set<string>([
  'account_warning',
  'account_restricted',
  'account_suspended',
  'account_disabled',
]);

export function isSystemNoticeType(type?: string | null): boolean {
  return SYSTEM_ADMIN_NOTIF_TYPES.has(String(type || ''));
}

export function isSupportNoticeType(type?: string | null): boolean {
  return SUPPORT_NOTIF_TYPES.has(String(type || ''));
}

export function isAnonymousAdminNoticeType(type?: string | null): boolean {
  const t = String(type || '');
  return SYSTEM_ADMIN_NOTIF_TYPES.has(t) || SUPPORT_NOTIF_TYPES.has(t);
}

export function isRuleBrokenNotice(notif: Pick<AppNotification, 'type' | 'message'>): boolean {
  if (RULE_BROKEN_NOTIF_TYPES.has(String(notif.type || ''))) return true;
  if (isSystemNoticeType(notif.type) && /\bRule:/i.test(String(notif.message || ''))) return true;
  return false;
}

export function getNoticeSenderLabel(type?: string | null): 'System' | 'Support Team' | null {
  if (isSupportNoticeType(type)) return 'Support Team';
  if (isSystemNoticeType(type)) return 'System';
  return null;
}

/**
 * Strips any legacy or accidentally attached admin identity (id, name, username,
 * email, photo) from admin/moderation/support notifications before rendering or
 * firing push notifications.
 */
export function sanitizeNotificationForUser(notif: AppNotification): AppNotification {
  const senderLabel = getNoticeSenderLabel(notif.type);
  if (!senderLabel) return notif;

  const isSupport = senderLabel === 'Support Team';
  const safeActorId = isSupport ? 'support_team' : 'system';
  const safeUsername = isSupport ? 'support_team' : 'system';
  const ts = notif.created_at || new Date().toISOString();

  return {
    ...notif,
    actor_id: safeActorId,
    actor: {
      id: safeActorId,
      display_name: senderLabel,
      username: safeUsername,
      avatar_url: null,
      bio: null,
      is_online: false,
      last_seen: ts,
      created_at: ts,
      updated_at: ts,
    },
  };
}
