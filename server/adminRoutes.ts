import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  db,
  generateId,
  hashPassword,
  verifyPassword,
  findUserById,
  findUserByEmail,
  getProfileById,
  deleteAccountCompletely,
  revokeAllSessionsForUser,
  getAppSetting,
  setAppSetting,
  getSocialMediaHandles,
  normalizeSocialMediaHandlesInput,
  listBannedWords,
  resolveEffectiveAdminRole,
  SUPER_ADMIN_EMAIL,
  AdminPanelRole,
  DbUserRow,
  DbProfileRow,
  isAccountHiddenStatus,
  isAccountDeleted,
  recordDeletedAccountTombstone,
} from './db';
import { maskPhoneNumber } from './friendsHelpers';
import {
  executeModerationAction,
  writeAuditLog,
  formatRuleLabel,
  AccountStatus,
} from './moderationService';
import {
  fsRestListCollection,
  fsRestListAllCollection,
  fsRestCommitBatchWrites,
  fsRestGetDoc,
  fsRestSetOrPatchDoc,
  fsRestDeleteDoc,
} from './firestoreRest';
import {
  getCloudinaryStorageUsage,
  CloudinaryStorageUsage,
  deleteAssetFromCloudinary,
} from './cloudinaryService';
import { getB2StorageUsage, B2StorageUsage } from './b2Service';

export interface FirebaseJwtClaims {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  authTime?: number;
  iat?: number;
  name?: string;
  picture?: string;
  signInProvider?: string;
}

export interface AdminRouterDeps {
  extractBearerToken: (req: express.Request) => string;
  verifyAuthToken: (token: string) => Promise<string | null>;
  verifyFirebaseClaims: (token: string) => Promise<FirebaseJwtClaims | null>;
  onStatusUpdated: (userId: string, status: AccountStatus) => void;
  invalidateTokenCachesForUser: (userId: string) => void;
  refreshProfileCache?: (userId: string) => void;
}

const ADMIN_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const PIN_LOCK_DURATION_MS = 15 * 60 * 1000;
const PIN_MAX_ATTEMPTS = 5;
const REAUTH_FRESHNESS_SECONDS = 5 * 60;

function isValidSixDigitPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^\d{6}$/.test(pin);
}

function isOfficialChatModeratorsEnabled(): boolean {
  return getAppSetting('official_chat_moderators_enabled', 'false') === 'true';
}

function getPermissionsForRole(role: AdminPanelRole) {
  const modOfficial = isOfficialChatModeratorsEnabled();
  if (role === 'super_admin') {
    return {
      dashboard: true,
      analytics: true,
      usersView: true,
      usersManage: true,
      reports: true,
      families: true,
      logs: true,
      settings: true,
      appeals: true,
      officialChat: true,
      bannedWords: true,
      roles: true,
      tickets: true,
      verificationRequests: true,
      storage: true,
    };
  }
  if (role === 'moderator') {
    return {
      dashboard: false,
      analytics: false,
      usersView: true,
      usersManage: true,
      reports: true,
      families: false,
      logs: false,
      settings: false,
      appeals: true,
      officialChat: modOfficial,
      bannedWords: false,
      roles: false,
      tickets: false,
      verificationRequests: true,
      storage: false,
    };
  }
  if (role === 'support') {
    return {
      dashboard: false,
      analytics: false,
      usersView: true,
      usersManage: false,
      reports: false,
      families: false,
      logs: false,
      settings: false,
      appeals: false,
      officialChat: false,
      bannedWords: false,
      roles: false,
      tickets: true,
      verificationRequests: false,
      storage: false,
    };
  }
  return {
    dashboard: false,
    analytics: false,
    usersView: false,
    usersManage: false,
    reports: false,
    families: false,
    logs: false,
    settings: false,
    appeals: false,
    officialChat: false,
    bannedWords: false,
    roles: false,
    tickets: false,
    verificationRequests: false,
  };
}

function ensureAdminUserSyncedFromClaims(claims: FirebaseJwtClaims): DbUserRow | undefined {
  const existing = findUserById(claims.uid);
  const nowIso = new Date().toISOString();
  const cleanEmail = (claims.email || '').trim().toLowerCase();
  const isSuperAdminEmail = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(claims.emailVerified);

  if (existing) {
    if (isSuperAdminEmail && (existing.admin_role !== 'super_admin' || existing.role !== 'admin')) {
      db.prepare("UPDATE users SET role = 'admin', admin_role = 'super_admin', email_confirmed = 1, updated_at = ? WHERE id = ?").run(
        nowIso,
        existing.id
      );
      return findUserById(existing.id);
    }
    return existing;
  }

  if (!cleanEmail) return undefined;

  // Check if a SQLite user exists with same email (e.g. role pre-assigned or created previously)
  const byEmail = findUserByEmail(cleanEmail);
  if (byEmail) {
    if (isSuperAdminEmail && (byEmail.admin_role !== 'super_admin' || byEmail.role !== 'admin')) {
      db.prepare("UPDATE users SET role = 'admin', admin_role = 'super_admin', email_confirmed = 1, updated_at = ? WHERE id = ?").run(
        nowIso,
        byEmail.id
      );
      return findUserById(byEmail.id);
    }
    return byEmail;
  }

  // Auto-create SQLite record for Firebase-signed-in user (Super Admin or normal user)
  const assignedAdminRole: AdminPanelRole = isSuperAdminEmail ? 'super_admin' : 'none';
  const assignedRole = isSuperAdminEmail ? 'admin' : 'user';
  const meta = {
    full_name: claims.name || cleanEmail.split('@')[0],
    display_name: claims.name || cleanEmail.split('@')[0],
    avatar_url: claims.picture || null,
    provider: 'google',
  };
  db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, last_active_at, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    claims.uid,
    cleanEmail,
    claims.emailVerified ? 1 : 0,
    JSON.stringify(meta),
    assignedRole,
    assignedAdminRole,
    nowIso,
    nowIso,
    nowIso
  );
  return findUserById(claims.uid);
}

function createAdminPinSession(userId: string, adminRole: AdminPanelRole) {
  const token = `adm_${crypto.randomBytes(32).toString('hex')}`;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + ADMIN_IDLE_TIMEOUT_MS).toISOString();
  db.prepare(
    'INSERT INTO admin_sessions (token, user_id, admin_role, created_at, last_activity_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(token, userId, adminRole, nowIso, nowIso, expiresAt);
  return { token, expiresAt };
}

function validateAndTouchAdminSession(token: string, expectedUserId: string) {
  if (!token) return null;
  const row = db
    .prepare('SELECT * FROM admin_sessions WHERE token = ? LIMIT 1')
    .get(token) as
    | {
        token: string;
        user_id: string;
        admin_role: string;
        created_at: string;
        last_activity_at: string;
        expires_at: string;
      }
    | undefined;
  if (!row || row.user_id !== expectedUserId) return null;

  const now = Date.now();
  if (new Date(row.expires_at).getTime() <= now) {
    db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
    return null;
  }

  const nextExpiresAt = new Date(now + ADMIN_IDLE_TIMEOUT_MS).toISOString();
  db.prepare('UPDATE admin_sessions SET last_activity_at = ?, expires_at = ? WHERE token = ?').run(
    new Date(now).toISOString(),
    nextExpiresAt,
    token
  );
  return { ...row, expires_at: nextExpiresAt };
}

let lastFsSnapshotSyncAt = 0;
const FS_SNAPSHOT_SYNC_TTL_MS = 20_000;

interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

function parsePaginationParams(
  req: express.Request,
  defaultLimit = 50,
  maxLimit = 200
): { page: number; limit: number } {
  const rawPage = Number(req.query.page ?? 1);
  const rawLimit = Number(req.query.limit ?? defaultLimit);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.floor(rawLimit))
      : defaultLimit;
  return { page, limit };
}

function paginateItems<T>(items: T[], page: number, limit: number): { items: T[]; meta: PaginationMeta } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * limit;
  const sliced = items.slice(start, start + limit);
  return {
    items: sliced,
    meta: {
      page: safePage,
      limit,
      total,
      totalPages,
      hasMore: safePage < totalPages,
    },
  };
}

const DEFAULT_APP_UPDATE_CONFIG = {
  enabled: false,
  title: 'New Update Available',
  message: 'A newer version of LiveConnect is ready with performance improvements and bug fixes.',
  latestVersion: '1.0.0',
  forceUpdate: false,
  downloadUrl: '',
  buttonText: 'Update Now',
};

function sanitizeSafeHttpUrl(raw: unknown): string {
  const trimmed = String(raw || '').trim().slice(0, 500);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function sanitizeAppUpdateConfig(raw: any) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(obj.enabled),
    title: String(obj.title || DEFAULT_APP_UPDATE_CONFIG.title).trim().slice(0, 100) || DEFAULT_APP_UPDATE_CONFIG.title,
    message:
      String(obj.message || DEFAULT_APP_UPDATE_CONFIG.message).trim().slice(0, 600) ||
      DEFAULT_APP_UPDATE_CONFIG.message,
    latestVersion: String(obj.latestVersion || '').trim().slice(0, 40),
    forceUpdate: Boolean(obj.forceUpdate),
    downloadUrl: sanitizeSafeHttpUrl(obj.downloadUrl),
    buttonText:
      String(obj.buttonText || DEFAULT_APP_UPDATE_CONFIG.buttonText).trim().slice(0, 40) ||
      DEFAULT_APP_UPDATE_CONFIG.buttonText,
  };
}

const CUSTOM_THEME_ID_RX = /^custom_[a-z0-9_]{2,40}$/;
const HEX_COLOR_RX = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_CUSTOM_THEME_PATTERNS = new Set([
  'none',
  'doodles',
  'stars_night',
  'cricket',
  'flowers',
  'hearts',
  'rose_love',
  'paw_prints',
  'bones_and_balls',
  'puppy_faces',
  'cat_faces',
  'yarn_and_fish',
  'sleepy_cats',
]);

function sanitizeChatThemesConfig(raw: any): { customThemes: any[]; disabledThemeIds: string[] } {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const seenIds = new Set<string>();
  const customThemes: any[] = [];
  if (Array.isArray(obj.customThemes)) {
    for (const item of obj.customThemes.slice(0, 30)) {
      const id = String(item?.id || '').trim().toLowerCase();
      const name = String(item?.name || '').trim().slice(0, 40);
      if (!CUSTOM_THEME_ID_RX.test(id) || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      const group =
        item?.group === 'gradient' ? 'gradient' : item?.group === 'pattern' ? 'pattern' : 'solid';
      const primaryColor = HEX_COLOR_RX.test(String(item?.primaryColor || '')) ? String(item.primaryColor) : '#2563EB';
      const secondaryColor = HEX_COLOR_RX.test(String(item?.secondaryColor || ''))
        ? String(item.secondaryColor)
        : primaryColor;
      const lightFeedBg = HEX_COLOR_RX.test(String(item?.lightFeedBg || '')) ? String(item.lightFeedBg) : '#F8FAFC';
      const darkFeedBg = HEX_COLOR_RX.test(String(item?.darkFeedBg || '')) ? String(item.darkFeedBg) : '#0F172A';
      const rawPattern = String(item?.pattern || 'none');
      const pattern = group === 'pattern' && ALLOWED_CUSTOM_THEME_PATTERNS.has(rawPattern) ? rawPattern : 'none';
      customThemes.push({
        id,
        name,
        group,
        primaryColor,
        secondaryColor,
        lightFeedBg,
        darkFeedBg,
        pattern,
        forcesDarkFeed: Boolean(item?.forcesDarkFeed),
        enabled: item?.enabled !== false,
      });
    }
  }
  const disabledThemeIds: string[] = Array.isArray(obj.disabledThemeIds)
    ? Array.from(
        new Set<string>(
          obj.disabledThemeIds
            .map((v: unknown) => String(v || '').trim())
            .filter((id: string) => id && id !== 'default' && id.length <= 64)
        )
      )
    : [];
  return { customThemes, disabledThemeIds };
}

function getCallerFirestoreUid(req: express.Request): string {
  const claims = (req as any).firebaseClaims as FirebaseJwtClaims | null | undefined;
  return String(claims?.uid || (req as any).adminUserId || 'admin');
}

function mirrorAuditLogToFirestore(
  idToken: string | null | undefined,
  fbAdminUid: string,
  params: { id?: string; targetUserId: string; action: string; reason: string }
): void {
  if (!idToken || idToken.split('.').length !== 3) return;
  const logId = String(params.id || generateId()).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
  const safeTarget = String(params.targetUserId || 'system').replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120) || 'system';
  const safeAction = String(params.action || 'admin_action').trim().slice(0, 64) || 'admin_action';
  const safeReason = String(params.reason || safeAction).trim().slice(0, 500) || safeAction;
  void fsRestSetOrPatchDoc(
    idToken,
    `audit_logs/${logId}`,
    {
      id: logId,
      adminId: fbAdminUid,
      targetUserId: safeTarget,
      action: safeAction,
      reason: safeReason,
    },
    { serverTimestampKeys: ['createdAt'] }
  ).catch(() => false);
}

function mirrorBanToFirestore(
  idToken: string | null | undefined,
  fbAdminUid: string,
  ban: {
    id: string;
    userId: string;
    actionType: string;
    statusApplied: string;
    reason: string;
    ruleBroken: string;
    strikeNumber: number;
    banUntil?: string | null;
    isActive: boolean;
  }
): void {
  if (!idToken || idToken.split('.').length !== 3) return;
  const allowedActions = new Set(['warn', 'restrict', 'suspend', 'ban', 'restore', 'auto_restore']);
  const allowedStatuses = new Set(['active', 'restricted', 'suspended', 'disabled', 'deactivated']);
  const actionType = allowedActions.has(ban.actionType) ? ban.actionType : 'warn';
  const statusApplied = allowedStatuses.has(ban.statusApplied) ? ban.statusApplied : 'active';
  const payload: Record<string, any> = {
    id: ban.id,
    userId: ban.userId,
    adminId: fbAdminUid,
    actionType,
    statusApplied,
    reason: String(ban.reason || 'Policy action').trim().slice(0, 500) || 'Policy action',
    ruleBroken: String(ban.ruleBroken || 'community_guidelines').trim().slice(0, 200) || 'community_guidelines',
    strikeNumber: Math.max(0, Math.min(100, Math.floor(Number(ban.strikeNumber || 0)))),
    isActive: Boolean(ban.isActive),
  };
  if (ban.banUntil) {
    payload.banUntil = String(ban.banUntil).slice(0, 64);
  }
  void fsRestSetOrPatchDoc(idToken, `bans/${ban.id}`, payload, {
    serverTimestampKeys: ['createdAt'],
  }).catch(() => false);
}

function mirrorWarningToFirestore(
  idToken: string | null | undefined,
  fbAdminUid: string,
  warning: {
    id: string;
    userId: string;
    reason: string;
    ruleBroken?: string | null;
    acknowledged?: boolean;
    createdAt: string;
  }
): void {
  if (!idToken || idToken.split('.').length !== 3) return;
  const payload: Record<string, any> = {
    id: warning.id,
    userId: warning.userId,
    adminId: fbAdminUid,
    reason: String(warning.reason || 'Community guidelines warning').trim().slice(0, 500) || 'Warning',
    acknowledged: Boolean(warning.acknowledged),
    createdAt: warning.createdAt,
  };
  if (warning.ruleBroken) {
    payload.ruleBroken = String(warning.ruleBroken).trim().slice(0, 128);
  }
  void fsRestSetOrPatchDoc(idToken, `user_warnings/${warning.id}`, payload).catch(() => false);
}

async function syncFirestoreSnapshotIfAvailable(idToken: string | null, force = false) {
  if (!idToken || idToken.split('.').length !== 3) return;
  if (!force && Date.now() - lastFsSnapshotSyncAt < FS_SNAPSHOT_SYNC_TTL_MS) return;
  try {
    const [
      fsDeletedAccounts,
      fsAdmins,
      fsProfiles,
      fsFamilies,
      fsUserReports,
      fsProblemReports,
      fsAppeals,
      fsCalls,
      fsVerifRequests,
      fsBans,
      fsWarnings,
      fsAuditLogs,
      fsTickets,
      fsAnnouncements,
    ] = await Promise.all([
      fsRestListAllCollection(idToken, 'deleted_accounts', 1000),
      fsRestListAllCollection(idToken, 'admins', 200),
      fsRestListAllCollection(idToken, 'public_profiles', 2000),
      fsRestListAllCollection(idToken, 'families', 500),
      fsRestListCollection(idToken, 'user_reports', 250),
      fsRestListCollection(idToken, 'problem_reports', 200),
      fsRestListCollection(idToken, 'appeals', 250),
      fsRestListCollection(idToken, 'calls', 200),
      fsRestListCollection(idToken, 'verification_requests', 250),
      fsRestListAllCollection(idToken, 'bans', 1000),
      fsRestListAllCollection(idToken, 'user_warnings', 1000),
      fsRestListAllCollection(idToken, 'audit_logs', 1000),
      fsRestListAllCollection(idToken, 'support_tickets', 500),
      fsRestListCollection(idToken, 'announcements', 100),
    ]);
    lastFsSnapshotSyncAt = Date.now();

    const nowIso = new Date().toISOString();

    const deletedUids = new Set<string>();
    for (const del of fsDeletedAccounts) {
      const d = del.data || {};
      const uid = String(d.userId || del.id);
      if (!uid) continue;
      deletedUids.add(uid);
      if (!isAccountDeleted(uid)) {
        recordDeletedAccountTombstone({
          userId: uid,
          email: null,
          deletedBy: String(d.deletedBy || 'admin'),
          reason: typeof d.reason === 'string' ? d.reason : 'deleted_sync',
          deletedAt: typeof d.deletedAt === 'string' ? d.deletedAt : nowIso,
        });
      }
      if (findUserById(uid) || getProfileById(uid)) {
        try {
          deleteAccountCompletely(uid, false);
        } catch {}
      }
    }

    for (const p of fsProfiles) {
      const d = p.data;
      const uid = String(d.id || p.id);
      if (!uid || deletedUids.has(uid) || isAccountDeleted(uid)) continue;
      const createdAt = typeof d.createdAt === 'string' ? d.createdAt : nowIso;
      const updatedAt = typeof d.updatedAt === 'string' ? d.updatedAt : nowIso;
      const lastSeen = typeof d.lastSeen === 'string' ? d.lastSeen : updatedAt;
      const existingUser = findUserById(uid);
      if (!existingUser) {
        const placeholderEmail = `${String(d.username || uid).toLowerCase()}@firebase.liveconnect.local`;
        db.prepare(`
          INSERT OR IGNORE INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, is_verified, last_active_at, created_at, updated_at)
          VALUES (?, ?, NULL, 1, ?, 'user', 'none', ?, ?, ?, ?)
        `).run(
          uid,
          placeholderEmail,
          JSON.stringify({ display_name: d.displayName || d.username || 'User', avatar_url: d.avatarUrl || null }),
          d.isVerified ? 1 : 0,
          lastSeen,
          createdAt,
          updatedAt
        );
      } else if (d.isVerified !== undefined && !existingUser.is_verified && d.isVerified) {
        db.prepare('UPDATE users SET is_verified = 1 WHERE id = ?').run(uid);
      }

      const existingProf = getProfileById(uid);
      if (!existingProf) {
        const cleanUname = String(d.username || `user_${uid.slice(0, 6)}`).toLowerCase().replace(/[^a-z0-9_]/g, '') || `user_${uid.slice(0, 6)}`;
        db.prepare(`
          INSERT OR IGNORE INTO profiles (id, username, display_name, avatar_url, bio, gender, country, is_verified, is_online, last_seen, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          uid,
          cleanUname,
          String(d.displayName || cleanUname),
          d.avatarUrl || null,
          d.bio || null,
          d.gender || null,
          d.country || null,
          d.isVerified ? 1 : 0,
          d.isOnline ? 1 : 0,
          lastSeen,
          createdAt,
          updatedAt
        );
      } else if (d.isVerified !== undefined && !existingProf.is_verified && d.isVerified) {
        db.prepare('UPDATE profiles SET is_verified = 1 WHERE id = ?').run(uid);
      }
    }

    for (const adm of fsAdmins) {
      const d = adm.data || {};
      const uid = String(d.id || d.uid || adm.id);
      const roleVal = String(d.role || '').trim();
      if (!uid || deletedUids.has(uid) || isAccountDeleted(uid)) continue;
      if (!['super_admin', 'moderator', 'support'].includes(roleVal)) continue;
      const legacyRole = roleVal === 'super_admin' ? 'admin' : roleVal === 'moderator' ? 'moderator' : 'user';
      const email = typeof d.email === 'string' && d.email.trim() ? d.email.trim().toLowerCase() : null;
      const existing = findUserById(uid);
      if (existing) {
        db.prepare('UPDATE users SET admin_role = ?, role = ?, updated_at = ? WHERE id = ?').run(
          roleVal,
          legacyRole,
          nowIso,
          uid
        );
      } else if (email) {
        db.prepare(`
          INSERT OR IGNORE INTO users (id, email, password_hash, email_confirmed, user_metadata, role, admin_role, last_active_at, created_at, updated_at)
          VALUES (?, ?, NULL, 1, '{}', ?, ?, ?, ?, ?)
        `).run(uid, email, legacyRole, roleVal, nowIso, nowIso, nowIso);
      }
    }

    for (const f of fsFamilies) {
      const d = f.data;
      const fid = String(d.id || f.id);
      if (!fid) continue;
      db.prepare(`
        INSERT INTO families (
          id, name, photo_url, owner_id, member_count, max_members,
          join_approval_required, only_admins_can_send, invite_code, invite_link_enabled,
          pinned_messages_json, last_message_id, last_message_text, last_message_sender_id,
          last_message_sender_name, last_message_at, is_suspended, suspended_reason, suspended_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          photo_url = excluded.photo_url,
          owner_id = excluded.owner_id,
          member_count = excluded.member_count,
          max_members = excluded.max_members,
          join_approval_required = excluded.join_approval_required,
          only_admins_can_send = excluded.only_admins_can_send,
          invite_code = excluded.invite_code,
          invite_link_enabled = excluded.invite_link_enabled,
          pinned_messages_json = excluded.pinned_messages_json,
          last_message_id = excluded.last_message_id,
          last_message_text = excluded.last_message_text,
          last_message_sender_id = excluded.last_message_sender_id,
          last_message_sender_name = excluded.last_message_sender_name,
          last_message_at = excluded.last_message_at,
          is_suspended = excluded.is_suspended,
          suspended_reason = excluded.suspended_reason,
          suspended_at = excluded.suspended_at,
          updated_at = excluded.updated_at
      `).run(
        fid,
        String(d.name || 'Family'),
        d.photoUrl || null,
        String(d.ownerId || ''),
        Number(d.memberCount || 1),
        Number(d.maxMembers || 5000),
        d.joinApprovalRequired ? 1 : 0,
        d.onlyAdminsCanSend ? 1 : 0,
        d.inviteCode || null,
        d.inviteLinkEnabled ? 1 : 0,
        JSON.stringify(Array.isArray(d.pinnedMessages) ? d.pinnedMessages : []),
        d.lastMessageId || null,
        d.lastMessageText || null,
        d.lastMessageSenderId || null,
        d.lastMessageSenderName || null,
        typeof d.lastMessageAt === 'string' ? d.lastMessageAt : null,
        d.isSuspended ? 1 : 0,
        d.suspendedReason || null,
        typeof d.suspendedAt === 'string' ? d.suspendedAt : null,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const r of fsUserReports) {
      const d = r.data;
      const rid = String(d.id || r.id);
      if (!rid || !d.reporterId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO user_reports (
          id, reporter_id, reported_user_id, reported_username, reported_display_name,
          category, details, source, conversation_id, family_id, family_name,
          reported_message_id, reported_message_content, reported_message_media_url,
          also_blocked, status, admin_id, admin_note, target_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        rid,
        String(d.reporterId),
        String(d.reportedUserId || d.familyId || 'unknown'),
        d.reportedUsername || null,
        d.reportedDisplayName || null,
        String(d.category || 'other'),
        d.details || null,
        String(d.source || 'profile'),
        d.conversationId || null,
        d.familyId || null,
        d.familyName || null,
        d.reportedMessageId || null,
        d.reportedMessageContent || null,
        d.reportedMessageMediaUrl || null,
        d.alsoBlocked ? 1 : 0,
        String(d.status || 'pending'),
        d.adminId || null,
        d.adminNote || null,
        d.familyId && !d.reportedMessageId && d.source === 'family_profile'
          ? 'family'
          : d.reportedMessageId
            ? 'message'
            : 'user',
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const pr of fsProblemReports) {
      const d = pr.data;
      const prid = String(d.id || pr.id);
      if (!prid) continue;
      db.prepare(`
        INSERT OR IGNORE INTO problem_reports (id, user_id, category, description, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        prid,
        d.userId || null,
        String(d.category || 'general'),
        String(d.description || ''),
        String(d.status || 'submitted'),
        typeof d.createdAt === 'string' ? d.createdAt : nowIso
      );
    }

    for (const a of fsAppeals) {
      const d = a.data;
      const aid = String(d.id || a.id);
      if (!aid || !d.userId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO appeals (
          id, user_id, ban_id, reason, verification_doc_url, status, admin_note, decision_due_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        aid,
        String(d.userId),
        d.banId || null,
        String(d.reason || ''),
        d.verificationDocUrl || null,
        String(d.status || 'pending'),
        d.adminNote || null,
        typeof d.decisionDueAt === 'string' ? d.decisionDueAt : nowIso,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const c of fsCalls) {
      const d = c.data;
      const cid = String(d.id || c.id);
      if (!cid || !d.callerId || !d.calleeId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO calls (
          id, caller_id, callee_id, call_type, status, room_name, started_at, answered_at, ended_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cid,
        String(d.callerId),
        String(d.calleeId),
        String(d.callType || 'audio'),
        String(d.status || 'ended'),
        d.roomName || cid,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.answeredAt === 'string' ? d.answeredAt : null,
        typeof d.endedAt === 'string' ? d.endedAt : null,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const vr of fsVerifRequests) {
      const d = vr.data;
      const vrid = String(d.id || vr.id);
      if (!vrid || !d.userId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO verification_requests (
          id, user_id, full_name, reason, link, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        vrid,
        String(d.userId),
        String(d.fullName || ''),
        String(d.reason || ''),
        d.link || null,
        String(d.status || 'pending'),
        d.rejectionReason || null,
        d.reviewedBy || null,
        typeof d.reviewedAt === 'string' ? d.reviewedAt : null,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const b of fsBans) {
      const d = b.data;
      const bid = String(d.id || b.id);
      if (!bid || !d.userId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO bans (
          id, user_id, admin_id, action_type, status_applied, reason, rule_broken,
          severity, strike_number, duration_days, ban_until, scheduled_deletion_at, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
      `).run(
        bid,
        String(d.userId),
        String(d.adminId || 'system'),
        String(d.actionType || 'warn'),
        String(d.statusApplied || 'active'),
        String(d.reason || ''),
        String(d.ruleBroken || 'community_guidelines'),
        d.statusApplied === 'disabled'
          ? 'permanent'
          : d.statusApplied === 'suspended'
            ? 'suspension'
            : d.statusApplied === 'restricted'
              ? 'restriction'
              : d.actionType === 'restore' || d.actionType === 'auto_restore'
                ? 'system'
                : 'warning',
        Number(d.strikeNumber || 0),
        typeof d.banUntil === 'string' ? d.banUntil : null,
        d.isActive ? 1 : 0,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso
      );
    }

    for (const w of fsWarnings) {
      const d = w.data;
      const wid = String(d.id || w.id);
      if (!wid || !d.userId) continue;
      db.prepare(`
        INSERT OR IGNORE INTO user_warnings (id, user_id, admin_id, reason, rule_broken, acknowledged, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        wid,
        String(d.userId),
        String(d.adminId || 'system'),
        String(d.reason || ''),
        d.ruleBroken ? String(d.ruleBroken) : 'community_guidelines',
        d.acknowledged ? 1 : 0,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso
      );
    }

    for (const l of fsAuditLogs) {
      const d = l.data;
      const lid = String(d.id || l.id);
      if (!lid || !d.action) continue;
      db.prepare(`
        INSERT OR IGNORE INTO audit_logs (id, admin_id, target_user_id, action, reason, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?)
      `).run(
        lid,
        String(d.adminId || 'system'),
        String(d.targetUserId || 'system'),
        String(d.action),
        String(d.reason || ''),
        typeof d.createdAt === 'string' ? d.createdAt : nowIso
      );
    }

    for (const t of fsTickets) {
      const d = t.data;
      const tid = String(d.id || t.id);
      if (!tid || !d.userId) continue;
      const existingUser = findUserById(String(d.userId));
      const existingProf = getProfileById(String(d.userId));
      db.prepare(`
        INSERT INTO support_tickets (
          id, user_id, user_email, username, display_name, category, subject, message, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          updated_at = CASE WHEN excluded.updated_at > support_tickets.updated_at THEN excluded.updated_at ELSE support_tickets.updated_at END
      `).run(
        tid,
        String(d.userId),
        existingUser?.email || null,
        existingProf?.username || null,
        existingProf?.display_name || null,
        String(d.category || 'general'),
        String(d.subject || 'Support Request'),
        String(d.message || ''),
        d.status === 'closed' ? 'closed' : 'open',
        typeof d.createdAt === 'string' ? d.createdAt : nowIso,
        typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
      );
    }

    for (const ann of fsAnnouncements) {
      const d = ann.data;
      const aid = String(d.id || ann.id);
      const title = String(d.title || '').trim();
      const message = String(d.message || '').trim();
      if (!aid || !title || !message) continue;
      db.prepare(`
        INSERT OR IGNORE INTO announcements (id, title, message, created_by, created_by_email, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        aid,
        title,
        message,
        String(d.createdBy || 'firestore_sync'),
        d.createdByEmail ? String(d.createdByEmail) : null,
        typeof d.createdAt === 'string' ? d.createdAt : nowIso
      );
    }
  } catch {
    // Non-fatal fallback
  }
}

export function createAdminRouter(deps: AdminRouterDeps): express.Router {
  const router = express.Router();

  // Middleware 1: Resolve caller identity and return strict 404 to non-admins
  router.use(async (req, res, next) => {
    try {
      const rawFbHeader = req.headers['x-firebase-token'];
      const fbHeaderToken = typeof rawFbHeader === 'string' && rawFbHeader.trim().split('.').length === 3
        ? rawFbHeader.trim()
        : null;
      const bearer = deps.extractBearerToken(req) || fbHeaderToken;
      if (!bearer) {
        return res.status(404).json({ error: 'Not Found' });
      }

      let claims: FirebaseJwtClaims | null = null;
      let userRow: DbUserRow | undefined;

      if (bearer.split('.').length === 3) {
        claims = await deps.verifyFirebaseClaims(bearer);
        if (claims?.uid) {
          userRow = ensureAdminUserSyncedFromClaims(claims);
        }
      } else {
        if (fbHeaderToken) {
          claims = await deps.verifyFirebaseClaims(fbHeaderToken);
        }
        const uid = await deps.verifyAuthToken(bearer);
        if (uid) userRow = findUserById(uid);
      }

      if (!userRow) {
        return res.status(404).json({ error: 'Not Found' });
      }

      const adminRole = resolveEffectiveAdminRole(userRow);
      if (adminRole === 'none') {
        return res.status(404).json({ error: 'Not Found' });
      }

      (req as any).adminUserRow = userRow;
      (req as any).adminUserId = userRow.id;
      (req as any).adminRole = adminRole;
      (req as any).firebaseClaims = claims;
      (req as any).firebaseIdToken = bearer.split('.').length === 3 ? bearer : fbHeaderToken;
      return next();
    } catch {
      return res.status(404).json({ error: 'Not Found' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 6: ADMIN AUTH, 6-DIGIT PIN, LOCKOUT, RE-AUTH, 15-MIN IDLE
  // ------------------------------------------------------------------

  router.get('/auth/state', (req, res) => {
    const userRow = (req as any).adminUserRow as DbUserRow;
    const adminRole = (req as any).adminRole as AdminPanelRole;
    const pinToken = String(req.headers['x-admin-session'] || '').trim();
    const validSession = pinToken ? validateAndTouchAdminSession(pinToken, userRow.id) : null;

    const lockedUntilMs = userRow.pin_locked_until ? Date.parse(userRow.pin_locked_until) : 0;
    const isLocked = Boolean(lockedUntilMs && lockedUntilMs > Date.now());
    const failedAttempts = isLocked ? PIN_MAX_ATTEMPTS : Number(userRow.pin_failed_attempts || 0);

    return res.json({
      userId: userRow.id,
      email: userRow.email,
      adminRole,
      permissions: getPermissionsForRole(adminRole),
      officialChatModeratorsEnabled: isOfficialChatModeratorsEnabled(),
      needsPinSetup: !userRow.pin_hash,
      pinLockedUntil: isLocked ? userRow.pin_locked_until : null,
      remainingAttempts: isLocked ? 0 : Math.max(0, PIN_MAX_ATTEMPTS - failedAttempts),
      pinSessionValid: Boolean(validSession),
      pinSessionExpiresAt: validSession?.expires_at || null,
      idleTimeoutSeconds: ADMIN_IDLE_TIMEOUT_MS / 1000,
    });
  });

  router.post('/auth/pin/setup', (req, res) => {
    const userRow = (req as any).adminUserRow as DbUserRow;
    const adminRole = (req as any).adminRole as AdminPanelRole;
    if (userRow.pin_hash) {
      return res.status(409).json({ error: 'PIN is already configured. Use Change PIN instead.' });
    }

    const { pin, confirmPin } = req.body || {};
    if (!isValidSixDigitPin(pin) || !isValidSixDigitPin(confirmPin)) {
      return res.status(400).json({ error: 'PIN must be exactly 6 numeric digits.' });
    }
    if (pin !== confirmPin) {
      return res.status(400).json({ error: 'PIN and confirmation PIN do not match.' });
    }

    const nowIso = new Date().toISOString();
    const hashed = hashPassword(pin);
    db.prepare(
      'UPDATE users SET pin_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?'
    ).run(hashed, nowIso, userRow.id);

    const session = createAdminPinSession(userRow.id, adminRole);
    writeAuditLog({
      adminId: userRow.id,
      targetUserId: userRow.id,
      action: 'admin_pin_setup',
      reason: 'Initial 6-digit admin PIN configured',
      details: { adminRole },
    });

    return res.json({
      success: true,
      adminSessionToken: session.token,
      expiresAt: session.expiresAt,
      adminRole,
    });
  });

  router.post('/auth/pin/verify', (req, res) => {
    const userRow = findUserById((req as any).adminUserId)!;
    const adminRole = (req as any).adminRole as AdminPanelRole;

    if (!userRow.pin_hash) {
      return res.status(400).json({ code: 'PIN_NOT_SET', error: 'Please set your 6-digit PIN first.' });
    }

    const now = Date.now();
    const lockedUntilMs = userRow.pin_locked_until ? Date.parse(userRow.pin_locked_until) : 0;
    if (lockedUntilMs && lockedUntilMs > now) {
      return res.status(429).json({
        code: 'PIN_LOCKED',
        pinLockedUntil: userRow.pin_locked_until,
        remainingAttempts: 0,
        error: 'PIN entry is locked for 15 minutes after 5 incorrect attempts.',
      });
    }

    // Reset stale expired lock counter cleanly before verifying
    let currentFailed = lockedUntilMs && lockedUntilMs <= now ? 0 : Number(userRow.pin_failed_attempts || 0);

    const { pin } = req.body || {};
    if (!isValidSixDigitPin(pin)) {
      return res.status(400).json({
        error: 'Enter a valid 6-digit numeric PIN.',
        remainingAttempts: Math.max(0, PIN_MAX_ATTEMPTS - currentFailed),
      });
    }

    const isMatch = verifyPassword(pin, userRow.pin_hash);
    const nowIso = new Date(now).toISOString();

    if (!isMatch) {
      const nextFailed = currentFailed + 1;
      if (nextFailed >= PIN_MAX_ATTEMPTS) {
        const lockUntilIso = new Date(now + PIN_LOCK_DURATION_MS).toISOString();
        db.prepare(
          'UPDATE users SET pin_failed_attempts = ?, pin_locked_until = ?, updated_at = ? WHERE id = ?'
        ).run(nextFailed, lockUntilIso, nowIso, userRow.id);
        writeAuditLog({
          adminId: userRow.id,
          targetUserId: userRow.id,
          action: 'admin_pin_locked',
          reason: '5 failed PIN attempts triggered 15-minute lockout',
        });
        return res.status(429).json({
          code: 'PIN_LOCKED',
          pinLockedUntil: lockUntilIso,
          remainingAttempts: 0,
          error: 'Wrong PIN entered 5 times. PIN entry is locked for 15 minutes.',
        });
      }

      db.prepare(
        'UPDATE users SET pin_failed_attempts = ?, pin_locked_until = NULL, updated_at = ? WHERE id = ?'
      ).run(nextFailed, nowIso, userRow.id);
      return res.status(401).json({
        error: 'Incorrect PIN.',
        remainingAttempts: PIN_MAX_ATTEMPTS - nextFailed,
      });
    }

    db.prepare(
      'UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?'
    ).run(nowIso, userRow.id);
    const session = createAdminPinSession(userRow.id, adminRole);

    writeAuditLog({
      adminId: userRow.id,
      targetUserId: userRow.id,
      action: 'admin_login',
      reason: 'Admin verified 6-digit PIN and entered /admin console',
      details: { adminRole },
    });

    return res.json({
      success: true,
      adminSessionToken: session.token,
      expiresAt: session.expiresAt,
      adminRole,
    });
  });

  // Change PIN or Forgot PIN — strictly requires fresh Google sign-in token (auth_time <= 5 mins)
  router.post('/auth/pin/change', (req, res) => {
    const userRow = (req as any).adminUserRow as DbUserRow;
    const adminRole = (req as any).adminRole as AdminPanelRole;
    const claims = (req as any).firebaseClaims as FirebaseJwtClaims | null;

    const nowSec = Math.floor(Date.now() / 1000);
    const authTime = claims?.authTime || 0;
    if (!claims || !authTime || nowSec - authTime > REAUTH_FRESHNESS_SECONDS) {
      return res.status(403).json({
        code: 'REAUTH_REQUIRED',
        error: 'Fresh Google re-authentication is required before changing or resetting your PIN.',
      });
    }

    const { newPin, confirmPin, mode } = req.body || {};
    if (!isValidSixDigitPin(newPin) || !isValidSixDigitPin(confirmPin)) {
      return res.status(400).json({ error: 'New PIN must be exactly 6 numeric digits.' });
    }
    if (newPin !== confirmPin) {
      return res.status(400).json({ error: 'New PIN and confirmation PIN do not match.' });
    }

    const nowIso = new Date().toISOString();
    const hashed = hashPassword(newPin);
    db.prepare(
      'UPDATE users SET pin_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?'
    ).run(hashed, nowIso, userRow.id);
    db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(userRow.id);

    const session = createAdminPinSession(userRow.id, adminRole);
    writeAuditLog({
      adminId: userRow.id,
      targetUserId: userRow.id,
      action: mode === 'forgot' ? 'admin_pin_reset' : 'admin_pin_changed',
      reason:
        mode === 'forgot'
          ? 'Admin reset forgotten PIN after fresh Google re-authentication'
          : 'Admin changed 6-digit PIN after fresh Google re-authentication',
    });

    return res.json({
      success: true,
      adminSessionToken: session.token,
      expiresAt: session.expiresAt,
    });
  });

  router.post('/auth/logout', (req, res) => {
    const userRow = (req as any).adminUserRow as DbUserRow;
    const pinToken = String(req.headers['x-admin-session'] || '').trim();
    if (pinToken) {
      db.prepare('DELETE FROM admin_sessions WHERE token = ? AND user_id = ?').run(pinToken, userRow.id);
    }
    writeAuditLog({
      adminId: userRow.id,
      targetUserId: userRow.id,
      action: 'admin_logout',
      reason: 'Admin signed out of /admin console',
    });
    return res.json({ success: true });
  });

  // Require valid unlocked 15-min PIN session for ALL remaining endpoints
  router.use((req, res, next) => {
    const userRow = (req as any).adminUserRow as DbUserRow;
    const pinToken = String(req.headers['x-admin-session'] || '').trim();
    const valid = validateAndTouchAdminSession(pinToken, userRow.id);
    if (!valid) {
      return res.status(401).json({
        code: 'PIN_SESSION_EXPIRED',
        error: 'Admin PIN verification required or session expired after 15 minutes of inactivity.',
      });
    }
    (req as any).adminPinSession = valid;
    return next();
  });

  router.post('/auth/ping', (req, res) => {
    const sess = (req as any).adminPinSession;
    return res.json({ ok: true, expiresAt: sess?.expires_at || null });
  });

  function requireRoles(...allowed: AdminPanelRole[]) {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const role = (req as any).adminRole as AdminPanelRole;
      if (!allowed.includes(role)) {
        return res.status(403).json({
          error: `Permission denied. Required role: ${allowed.join(' or ')}.`,
        });
      }
      return next();
    };
  }

  // ------------------------------------------------------------------
  // FEATURE 1: DASHBOARD STATS (Super Admin)
  // ------------------------------------------------------------------
  router.get('/dashboard', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);

      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayIso = startOfDay.toISOString();

      const totalUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
      const newUsersToday = (
        db.prepare('SELECT COUNT(*) as cnt FROM users WHERE created_at >= ?').get(todayIso) as { cnt: number }
      ).cnt;
      const onlineNow = (
        db
          .prepare(
            "SELECT COUNT(*) as cnt FROM profiles p INNER JOIN users u ON u.id = p.id WHERE p.is_online = 1 AND u.status NOT IN ('suspended','disabled','deactivated')"
          )
          .get() as { cnt: number }
      ).cnt;

      const dmToday = (
        db.prepare('SELECT COUNT(*) as cnt FROM messages WHERE created_at >= ?').get(todayIso) as { cnt: number }
      ).cnt;
      const famMsgToday = (
        db.prepare('SELECT COUNT(*) as cnt FROM family_messages WHERE created_at >= ?').get(todayIso) as { cnt: number }
      ).cnt;
      const trackedMsgEventsToday = (
        db
          .prepare("SELECT COUNT(*) as cnt FROM activity_events WHERE event_type IN ('dm_sent','family_msg_sent') AND created_at >= ?")
          .get(todayIso) as { cnt: number }
      ).cnt;
      const messagesToday = Math.max(dmToday + famMsgToday, trackedMsgEventsToday);

      const audioCallsToday = (
        db
          .prepare("SELECT COUNT(*) as cnt FROM calls WHERE call_type = 'audio' AND created_at >= ?")
          .get(todayIso) as { cnt: number }
      ).cnt;
      const videoCallsToday = (
        db
          .prepare("SELECT COUNT(*) as cnt FROM calls WHERE call_type = 'video' AND created_at >= ?")
          .get(todayIso) as { cnt: number }
      ).cnt;
      const totalFamilies = (db.prepare('SELECT COUNT(*) as cnt FROM families').get() as { cnt: number }).cnt;
      const pendingReportsCount = (
        db.prepare("SELECT COUNT(*) as cnt FROM user_reports WHERE status IN ('pending', 'under_review')").get() as {
          cnt: number;
        }
      ).cnt;
      const pendingAppealsCount = (
        db.prepare("SELECT COUNT(*) as cnt FROM appeals WHERE status = 'pending'").get() as { cnt: number }
      ).cnt;
      const openTicketsCount = (
        db.prepare("SELECT COUNT(*) as cnt FROM support_tickets WHERE status = 'open'").get() as { cnt: number }
      ).cnt;

      return res.json({
        totalUsers,
        newUsersToday,
        onlineNow,
        messagesToday,
        audioCallsToday,
        videoCallsToday,
        totalFamilies,
        pendingReportsCount,
        pendingAppealsCount,
        openTicketsCount,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load dashboard' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 1B: REAL-TIME CLOUD STORAGE STATUS (Super Admin Only)
  // ------------------------------------------------------------------
  const STORAGE_CACHE_TTL_MS = 20_000;
  const STORAGE_FORCE_COOLDOWN_MS = 5_000;
  let storageStatusCache: {
    fetchedAtMs: number;
    data: {
      cloudinary: CloudinaryStorageUsage;
      b2: B2StorageUsage;
      localFallback: {
        fileCount: number;
        totalBytes: number;
      };
      databaseStats: {
        profilePhotos: number;
        chatPhotos: number;
        chatVideos: number;
        chatVoiceNotes: number;
        cloudinaryRefs: number;
        b2Refs: number;
        localRefs: number;
      };
      retention: {
        days: number;
        enabled: boolean;
      };
      fetchedAt: string;
      serverUptimeSeconds: number;
    };
  } | null = null;
  let inFlightStoragePromise: Promise<NonNullable<typeof storageStatusCache>['data']> | null = null;

  function readRetentionDaysSafe(): number {
    const raw = String(process.env.CLOUD_MEDIA_RETENTION_DAYS ?? '').trim();
    if (!raw) return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.floor(parsed);
  }

  function scanLocalFallbackUploads(): { fileCount: number; totalBytes: number } {
    const dirs = Array.from(
      new Set([
        path.resolve(process.cwd(), 'data', 'uploads'),
        path.resolve(process.cwd(), 'uploads'),
      ])
    );
    const seen = new Set<string>();
    let fileCount = 0;
    let totalBytes = 0;

    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const full = path.resolve(dir, entry.name);
          if (!full.startsWith(dir + path.sep)) continue;
          if (seen.has(entry.name)) continue;
          try {
            const st = fs.lstatSync(full);
            if (!st.isFile() || st.isSymbolicLink()) continue;
            seen.add(entry.name);
            fileCount += 1;
            totalBytes += st.size;
          } catch {
            // skip unreadable entry
          }
        }
      } catch {
        // skip unreadable directory
      }
    }
    return { fileCount, totalBytes };
  }

  function readMediaDatabaseStats() {
    const safeCount = (sql: string): number => {
      try {
        const row = db.prepare(sql).get() as { cnt?: number } | undefined;
        return Number(row?.cnt || 0);
      } catch {
        return 0;
      }
    };

    const profilePhotos = safeCount(
      "SELECT COUNT(*) as cnt FROM profiles WHERE avatar_url IS NOT NULL AND avatar_url != ''"
    );
    const chatPhotos = safeCount(
      "SELECT COUNT(*) as cnt FROM messages WHERE media_type = 'image' OR content LIKE '[IMAGE:%'"
    );
    const chatVideos = safeCount(
      "SELECT COUNT(*) as cnt FROM messages WHERE media_type = 'video' OR content LIKE '[VIDEO:%'"
    );
    const chatVoiceNotes = safeCount(
      "SELECT COUNT(*) as cnt FROM messages WHERE media_type = 'voice' OR content LIKE '[VOICE:%'"
    );
    const b2Refs = safeCount(
      `SELECT COUNT(*) as cnt FROM messages
       WHERE cloudinary_public_id LIKE 'b2:%'
          OR b2_file_id LIKE 'b2:%'
          OR b2_file_id LIKE '%/%'
          OR content LIKE '%/api/b2/file/%'`
    );
    const cloudinaryRefs = safeCount(
      `SELECT COUNT(*) as cnt FROM messages
       WHERE (cloudinary_public_id IS NOT NULL AND cloudinary_public_id != '' AND cloudinary_public_id NOT LIKE 'b2:%')
          OR content LIKE '%res.cloudinary.com%'`
    );
    const localRefs = safeCount(
      "SELECT COUNT(*) as cnt FROM messages WHERE content LIKE '%/api/media/file/%'"
    );

    return {
      profilePhotos,
      chatPhotos,
      chatVideos,
      chatVoiceNotes,
      cloudinaryRefs,
      b2Refs,
      localRefs,
    };
  }

  async function computeStorageSnapshot() {
    const [cloudinary, b2] = await Promise.all([
      getCloudinaryStorageUsage(),
      getB2StorageUsage(),
    ]);
    const localFallback = scanLocalFallbackUploads();
    const databaseStats = readMediaDatabaseStats();
    const retentionDays = readRetentionDaysSafe();
    return {
      cloudinary,
      b2,
      localFallback,
      databaseStats,
      retention: {
        days: retentionDays,
        enabled: retentionDays > 0,
      },
      fetchedAt: new Date().toISOString(),
      serverUptimeSeconds: Math.floor(process.uptime()),
    };
  }

  router.get('/storage-status', requireRoles('super_admin'), async (req, res) => {
    try {
      const force = String(req.query.force || '') === '1' || String(req.query.force || '').toLowerCase() === 'true';
      const now = Date.now();
      const cacheAgeMs = storageStatusCache ? now - storageStatusCache.fetchedAtMs : Number.POSITIVE_INFINITY;

      if (storageStatusCache) {
        const minAllowedAge = force ? STORAGE_FORCE_COOLDOWN_MS : STORAGE_CACHE_TTL_MS;
        if (cacheAgeMs < minAllowedAge) {
          return res.json({
            ...storageStatusCache.data,
            cached: true,
            cacheAgeSeconds: Math.floor(cacheAgeMs / 1000),
            nextRefreshAllowedInSeconds: Math.max(0, Math.ceil((STORAGE_FORCE_COOLDOWN_MS - cacheAgeMs) / 1000)),
          });
        }
      }

      if (!inFlightStoragePromise) {
        inFlightStoragePromise = computeStorageSnapshot().finally(() => {
          inFlightStoragePromise = null;
        });
      }

      const data = await inFlightStoragePromise;
      storageStatusCache = { fetchedAtMs: Date.now(), data };

      return res.json({
        ...data,
        cached: false,
        cacheAgeSeconds: 0,
        nextRefreshAllowedInSeconds: Math.ceil(STORAGE_FORCE_COOLDOWN_MS / 1000),
      });
    } catch {
      return res.status(500).json({ error: 'Failed to load cloud storage status' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 14: ANALYTICS GRAPHS (Super Admin)
  // ------------------------------------------------------------------
  router.get('/analytics', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);

      const range = String(req.query.range || 'daily').toLowerCase();
      const userRows = db.prepare('SELECT created_at FROM users ORDER BY created_at ASC').all() as Array<{
        created_at: string;
      }>;

      const growthBuckets: Array<{ label: string; count: number }> = [];
      const now = new Date();

      if (range === 'monthly') {
        for (let i = 11; i >= 0; i--) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          const label = d.toLocaleString('en-US', { month: 'short', year: '2-digit' });
          const count = userRows.filter((u) => String(u.created_at || '').startsWith(ym)).length;
          growthBuckets.push({ label, count });
        }
      } else if (range === 'weekly') {
        for (let i = 11; i >= 0; i--) {
          const endMs = now.getTime() - i * 7 * 86400_000;
          const startMs = endMs - 7 * 86400_000;
          const d = new Date(endMs);
          const label = `${d.getMonth() + 1}/${d.getDate()}`;
          const count = userRows.filter((u) => {
            const t = Date.parse(u.created_at || '');
            return t > startMs && t <= endMs;
          }).length;
          growthBuckets.push({ label, count });
        }
      } else {
        for (let i = 13; i >= 0; i--) {
          const d = new Date(now.getTime() - i * 86400_000);
          const ymd = d.toISOString().slice(0, 10);
          const label = d.toLocaleString('en-US', { month: 'short', day: 'numeric' });
          const count = userRows.filter((u) => String(u.created_at || '').startsWith(ymd)).length;
          growthBuckets.push({ label, count });
        }
      }

      const topActiveUsers = db
        .prepare(`
          SELECT u.id, COALESCE(p.display_name, u.email) as display_name, COALESCE(p.username, '') as username,
                 p.avatar_url, u.is_verified,
                 (
                   (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) +
                   (SELECT COUNT(*) FROM family_messages fm WHERE fm.sender_id = u.id) +
                   (SELECT COUNT(*) FROM calls c WHERE c.caller_id = u.id OR c.callee_id = u.id) +
                   (SELECT COUNT(*) FROM activity_events ae WHERE ae.user_id = u.id)
                 ) as activity_score,
                 (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) as dm_count,
                 (SELECT COUNT(*) FROM family_messages fm WHERE fm.sender_id = u.id) as family_msg_count,
                 (SELECT COUNT(*) FROM calls c WHERE c.caller_id = u.id OR c.callee_id = u.id) as call_count
          FROM users u
          LEFT JOIN profiles p ON p.id = u.id
          ORDER BY activity_score DESC, u.updated_at DESC
          LIMIT 8
        `)
        .all();

      const topActiveFamilies = db
        .prepare(`
          SELECT f.id, f.name, f.photo_url, f.member_count,
                 (SELECT COUNT(*) FROM family_messages fm WHERE fm.family_id = f.id AND fm.is_deleted = 0) as message_count,
                 f.last_message_at
          FROM families f
          ORDER BY message_count DESC, f.member_count DESC
          LIMIT 8
        `)
        .all();

      const hourCounts = Array.from({ length: 24 }, (_, hour) => ({
        hour,
        label: `${String(hour).padStart(2, '0')}:00`,
        count: 0,
      }));

      const timeSamples = [
        ...(db.prepare('SELECT created_at as ts FROM messages ORDER BY created_at DESC LIMIT 1000').all() as Array<{ ts: string }>),
        ...(db.prepare('SELECT created_at as ts FROM family_messages ORDER BY created_at DESC LIMIT 1000').all() as Array<{ ts: string }>),
        ...(db.prepare('SELECT created_at as ts FROM calls ORDER BY created_at DESC LIMIT 500').all() as Array<{ ts: string }>),
        ...(db.prepare('SELECT created_at as ts FROM activity_events ORDER BY created_at DESC LIMIT 1000').all() as Array<{ ts: string }>),
        ...(db.prepare('SELECT last_seen as ts FROM profiles ORDER BY last_seen DESC LIMIT 500').all() as Array<{ ts: string }>),
      ];

      for (const sample of timeSamples) {
        const dt = new Date(sample.ts);
        if (!Number.isNaN(dt.getTime())) {
          const h = dt.getHours();
          if (hourCounts[h]) hourCounts[h].count += 1;
        }
      }

      return res.json({
        range,
        userGrowth: growthBuckets,
        topActiveUsers,
        topActiveFamilies,
        peakOnlineHours: hourCounts,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to compute analytics' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 2: USER MANAGEMENT (Super Admin, Moderator, Support view)
  // ------------------------------------------------------------------
  router.get('/users', requireRoles('super_admin', 'moderator', 'support'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      const { page, limit } = parsePaginationParams(req, 50, 200);
      await syncFirestoreSnapshotIfAvailable(idToken, page === 1 && String(req.query.refresh || '') === '1');

      const q = String(req.query.q || '').trim().toLowerCase();
      const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
      const verifiedFilter = String(req.query.verified || 'all').trim().toLowerCase();

      const rows = db
        .prepare(`
          SELECT u.id, u.email, u.phone, u.status, u.strike_count, u.ban_reason, u.rule_broken,
                 u.ban_until, u.restricted_until, u.scheduled_deletion_at, u.role, u.admin_role,
                 u.is_verified, u.last_active_at, u.created_at, u.updated_at,
                 p.username, p.display_name, p.avatar_url, p.is_online, p.last_seen, p.phone_number,
                 (SELECT COUNT(*) FROM user_warnings w WHERE w.user_id = u.id) as warnings_count,
                 (SELECT COUNT(*) FROM family_members fm WHERE fm.user_id = u.id AND fm.status = 'active') as families_count
          FROM users u
          LEFT JOIN profiles p ON p.id = u.id
          ORDER BY u.updated_at DESC
        `)
        .all() as any[];

      const filtered = rows
        .filter((r) => {
          if (statusFilter !== 'all' && (r.status || 'active') !== statusFilter) return false;
          if (verifiedFilter === 'verified' && !r.is_verified) return false;
          if (verifiedFilter === 'unverified' && r.is_verified) return false;
          if (!q) return true;
          return (
            String(r.email || '').toLowerCase().includes(q) ||
            String(r.username || '').toLowerCase().includes(q) ||
            String(r.display_name || '').toLowerCase().includes(q) ||
            String(r.phone || r.phone_number || '').toLowerCase().includes(q) ||
            String(r.id || '').toLowerCase().includes(q)
          );
        })
        .map((r) => {
          const effectiveRole = resolveEffectiveAdminRole(r);
          const verified = Boolean(r.is_verified);
          const warningsCount = Number(r.warnings_count || 0);
          const familiesCount = Number(r.families_count || 0);
          const lastActiveAt = r.last_active_at || r.last_seen || r.updated_at;
          const { phone: _dropPhone, phone_number: _dropPhoneNum, ...safeRow } = r;
          return {
            ...safeRow,
            admin_role: effectiveRole,
            adminRole: effectiveRole,
            is_verified: verified,
            isVerified: verified,
            displayName: r.display_name || r.username || 'User',
            avatarUrl: r.avatar_url || null,
            strike_count: Number(r.strike_count || 0),
            strikeCount: Number(r.strike_count || 0),
            warnings_count: warningsCount,
            warningsCount,
            families_count: familiesCount,
            familiesCount,
            rule_label: formatRuleLabel(r.rule_broken),
            is_online: Boolean(r.is_online) && !isAccountHiddenStatus(r.status),
            createdAt: r.created_at,
            lastActiveAt,
          };
        });

      const { items, meta } = paginateItems(filtered, page, limit);
      return res.json({ users: items, ...meta });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch users' });
    }
  });

  router.get('/users/:userId', requireRoles('super_admin', 'moderator', 'support'), (req, res) => {
    try {
      const { userId } = req.params;
      const requesterRole = String((req as any).adminRole || 'none');
      const isSuperAdminRequester = requesterRole === 'super_admin';

      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'User not found' });

      const rawProfile = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
        | DbProfileRow
        | undefined;
      const profile = getProfileById(userId);
      const bans = db
        .prepare('SELECT * FROM bans WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(userId) as any[];
      const warnings = db
        .prepare('SELECT * FROM user_warnings WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(userId) as any[];
      const appeals = db
        .prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
        .all(userId) as any[];
      const familiesJoined = db
        .prepare(`
          SELECT f.id, f.name, f.photo_url, f.member_count, fm.role, fm.joined_at
          FROM family_members fm
          INNER JOIN families f ON f.id = fm.family_id
          WHERE fm.user_id = ? AND fm.status = 'active'
          ORDER BY fm.joined_at DESC
        `)
        .all(userId) as any[];
      const reports = db
        .prepare(`
          SELECT ur.*, p.username as reporter_username, p.display_name as reporter_display_name
          FROM user_reports ur
          LEFT JOIN profiles p ON p.id = ur.reporter_id
          WHERE ur.reported_user_id = ?
          ORDER BY ur.created_at DESC
          LIMIT 30
        `)
        .all(userId) as any[];
      const tickets = db
        .prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
        .all(userId) as any[];

      const effectiveRole = resolveEffectiveAdminRole(userRow);
      const isVerified = Boolean(userRow.is_verified || profile?.is_verified);
      const lastActiveAt = userRow.last_active_at || profile?.last_seen || userRow.updated_at;

      const rawPhone = rawProfile?.phone_number || userRow.phone || null;
      const { phone: _dropUPhone, pin_hash: _dropPinHash, ...safeUserRow } = userRow as any;

      const safeAdminProfile = profile
        ? {
            ...profile,
            gender: rawProfile?.gender ?? profile.gender ?? null,
            age: rawProfile?.age ?? null,
            city: rawProfile?.city ?? null,
            region: rawProfile?.region ?? null,
            isPrivate: Boolean(rawProfile?.is_private),
            is_private: Boolean(rawProfile?.is_private),
            ...(isSuperAdminRequester
              ? {
                  maskedPhone: maskPhoneNumber(rawPhone),
                  hasPhoneNumber: Boolean(rawPhone),
                }
              : {}),
          }
        : rawProfile
          ? {
              id: rawProfile.id,
              username: rawProfile.username,
              display_name: rawProfile.display_name,
              gender: rawProfile.gender ?? null,
              age: rawProfile.age ?? null,
              city: rawProfile.city ?? null,
              region: rawProfile.region ?? null,
              isPrivate: Boolean(rawProfile.is_private),
              is_private: Boolean(rawProfile.is_private),
              ...(isSuperAdminRequester
                ? {
                    maskedPhone: maskPhoneNumber(rawPhone),
                    hasPhoneNumber: Boolean(rawPhone),
                  }
                : {}),
            }
          : null;

      return res.json({
        user: {
          ...safeUserRow,
          admin_role: effectiveRole,
          adminRole: effectiveRole,
          is_verified: isVerified,
          isVerified,
          displayName: profile?.display_name || profile?.username || userRow.email,
          avatarUrl: profile?.avatar_url || null,
          gender: rawProfile?.gender ?? null,
          age: rawProfile?.age ?? null,
          city: rawProfile?.city ?? null,
          region: rawProfile?.region ?? null,
          isPrivate: Boolean(rawProfile?.is_private),
          ...(isSuperAdminRequester
            ? {
                maskedPhone: maskPhoneNumber(rawPhone),
                hasPhoneNumber: Boolean(rawPhone),
              }
            : {}),
          strikeCount: Number(userRow.strike_count || 0),
          last_active_at: lastActiveAt,
          lastActiveAt,
          createdAt: userRow.created_at,
        },
        profile: safeAdminProfile,
        bans: bans.map((b) => ({
          ...b,
          action: b.action_type,
          is_active: Boolean(b.is_active),
          rule_label: formatRuleLabel(b.rule_broken),
        })),
        warnings: warnings.map((w) => ({
          ...w,
          strikeNumber: w.strike_number,
          ruleBroken: w.rule_broken,
          createdAt: w.created_at,
        })),
        warningsCount: warnings.length,
        familiesJoined: familiesJoined.map((f) => ({
          ...f,
          familyId: f.id,
          familyName: f.name,
          photoUrl: f.photo_url,
          memberCount: Number(f.member_count || 0),
          joinedAt: f.joined_at,
        })),
        appeals,
        reports,
        tickets,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to inspect user' });
    }
  });

  // Super Admin ONLY: reveal full internal phone number with mandatory audit log
  router.post('/users/:userId/reveal-phone', requireRoles('super_admin'), (req, res) => {
    try {
      const { userId } = req.params;
      const adminId = String((req as any).adminUserId || 'super_admin');
      const userRow = findUserById(userId);
      if (!userRow) return res.status(404).json({ error: 'User not found' });

      const rawProfile = db
        .prepare('SELECT phone_number FROM profiles WHERE id = ? LIMIT 1')
        .get(userId) as { phone_number?: string | null } | undefined;
      const phoneNumber = rawProfile?.phone_number || userRow.phone || null;

      writeAuditLog({
        adminId,
        targetUserId: userId,
        action: 'reveal_user_phone',
        reason: 'Super Admin revealed user phone number on profile detail',
        details: { hasPhone: Boolean(phoneNumber) },
      });

      return res.json({ success: true, phoneNumber });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to reveal user phone' });
    }
  });

  // Force Logout (Super Admin only)
  router.post('/users/:userId/force-logout', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { userId } = req.params;

      const target = findUserById(userId);
      if (!target) return res.status(404).json({ error: 'User not found' });

      const nowIso = new Date().toISOString();
      revokeAllSessionsForUser(userId);
      db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(userId);
      db.prepare('UPDATE users SET force_logout_after = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, userId);
      db.prepare('UPDATE profiles SET is_online = 0, last_seen = ?, updated_at = ? WHERE id = ?').run(
        nowIso,
        nowIso,
        userId
      );
      deps.invalidateTokenCachesForUser(userId);

      await fsRestSetOrPatchDoc(
        idToken,
        `users/${userId}/private/info`,
        { forceLogoutAfter: nowIso },
        { updateMask: ['forceLogoutAfter'], serverTimestampKeys: ['updatedAt'] }
      );

      const forceReason = String(req.body?.reason || 'Forced session logout by Super Admin');
      writeAuditLog({
        adminId,
        targetUserId: userId,
        action: 'force_logout',
        reason: forceReason,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: userId,
        action: 'force_logout',
        reason: forceReason,
      });

      return res.json({ success: true, forceLogoutAfter: nowIso });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to force logout user' });
    }
  });

  // Grant / Remove Verified Badge (Super Admin & Moderator)
  router.post('/users/:userId/verify', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { userId } = req.params;
      const { verified } = req.body || {};

      const target = findUserById(userId);
      if (!target) return res.status(404).json({ error: 'User not found' });

      const nextVerified = Boolean(verified);
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET is_verified = ?, updated_at = ? WHERE id = ?').run(nextVerified ? 1 : 0, nowIso, userId);
      db.prepare('UPDATE profiles SET is_verified = ?, updated_at = ? WHERE id = ?').run(
        nextVerified ? 1 : 0,
        nowIso,
        userId
      );
      deps.refreshProfileCache?.(userId);

      await Promise.all([
        fsRestSetOrPatchDoc(
          idToken,
          `public_profiles/${userId}`,
          { isVerified: nextVerified },
          { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${userId}/private/info`,
          { isVerified: nextVerified },
          { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
        ),
      ]);

      const verifyAction = nextVerified ? 'grant_verified_badge' : 'revoke_verified_badge';
      const verifyReason = nextVerified ? 'Granted blue verified badge' : 'Removed blue verified badge';
      writeAuditLog({
        adminId,
        targetUserId: userId,
        action: verifyAction,
        reason: verifyReason,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: userId,
        action: verifyAction,
        reason: verifyReason,
      });

      return res.json({ success: true, isVerified: nextVerified });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update verified status' });
    }
  });

  // Delete Account (Super Admin only)
  router.delete('/users/:userId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { userId } = req.params;

      const target = findUserById(userId);
      if (!target) return res.status(404).json({ error: 'User not found' });
      if (resolveEffectiveAdminRole(target) === 'super_admin' || userId === adminId) {
        return res.status(403).json({ error: 'Cannot delete the Super Admin account.' });
      }

      const prof = getProfileById(userId);
      const reason = String(req.body?.reason || `Deleted account ${prof?.username || target.email}`).trim();

      writeAuditLog({
        adminId,
        targetUserId: userId,
        action: 'delete_user_account',
        reason,
        details: { email: target.email, username: prof?.username },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: userId,
        action: 'delete_user_account',
        reason,
      });

      const fbUid = getCallerFirestoreUid(req);
      const deletedNow = new Date().toISOString();
      deleteAccountCompletely(userId, false);
      recordDeletedAccountTombstone({
        userId,
        email: target.email || null,
        deletedBy: adminId,
        reason: reason.slice(0, 300),
        deletedAt: deletedNow,
      });
      deps.invalidateTokenCachesForUser(userId);

      await Promise.allSettled([
        fsRestSetOrPatchDoc(idToken, `deleted_accounts/${userId}`, {
          userId,
          deletedBy: fbUid,
          reason: reason.slice(0, 300),
          deletedAt: deletedNow,
        }),
        fsRestDeleteDoc(idToken, `public_profiles/${userId}`),
        fsRestDeleteDoc(idToken, `users/${userId}/private/info`),
        prof?.username ? fsRestDeleteDoc(idToken, `usernames/${prof.username.toLowerCase()}`) : Promise.resolve(false),
      ]);

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete user account' });
    }
  });

  // Bulk Actions on selected users (max 50 per batch)
  router.post('/users/bulk-action', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const adminRole = (req as any).adminRole as AdminPanelRole;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const { userIds, action, reason, durationDays } = req.body || {};

      const allowedActions = new Set([
        'verify',
        'unverify',
        'warn',
        'suspend',
        'restore',
        'force_logout',
        'delete',
      ]);
      const cleanAction = String(action || '').trim().toLowerCase();
      if (!allowedActions.has(cleanAction)) {
        return res.status(400).json({ error: 'Invalid bulk action.' });
      }
      if ((cleanAction === 'delete' || cleanAction === 'force_logout') && adminRole !== 'super_admin') {
        return res.status(403).json({ error: 'Only Super Admin can perform bulk delete or force logout.' });
      }
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one user.' });
      }

      const uniqueIds = Array.from(
        new Set(userIds.map((id: unknown) => String(id || '').trim()).filter(Boolean))
      ).slice(0, 50);

      const cleanReason =
        String(reason || `Bulk action: ${cleanAction}`).trim().slice(0, 300) || `Bulk ${cleanAction}`;
      const days = Math.min(365, Math.max(1, Number(durationDays || 7)));

      let affected = 0;
      let skipped = 0;
      const errors: string[] = [];

      for (const uid of uniqueIds) {
        try {
          if (uid === adminId || uid === fbUid) {
            skipped += 1;
            continue;
          }
          const target = findUserById(uid);
          if (!target) {
            skipped += 1;
            continue;
          }
          if (resolveEffectiveAdminRole(target) === 'super_admin') {
            skipped += 1;
            continue;
          }

          const nowIso = new Date().toISOString();
          if (cleanAction === 'verify' || cleanAction === 'unverify') {
            const nextVal = cleanAction === 'verify';
            db.prepare('UPDATE users SET is_verified = ?, updated_at = ? WHERE id = ?').run(
              nextVal ? 1 : 0,
              nowIso,
              uid
            );
            db.prepare('UPDATE profiles SET is_verified = ?, updated_at = ? WHERE id = ?').run(
              nextVal ? 1 : 0,
              nowIso,
              uid
            );
            deps.refreshProfileCache?.(uid);
            await Promise.all([
              fsRestSetOrPatchDoc(
                idToken,
                `public_profiles/${uid}`,
                { isVerified: nextVal },
                { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
              ),
              fsRestSetOrPatchDoc(
                idToken,
                `users/${uid}/private/info`,
                { isVerified: nextVal },
                { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
              ),
            ]);
          } else if (cleanAction === 'force_logout') {
            revokeAllSessionsForUser(uid);
            db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(uid);
            db.prepare('UPDATE users SET force_logout_after = ?, updated_at = ? WHERE id = ?').run(
              nowIso,
              nowIso,
              uid
            );
            db.prepare('UPDATE profiles SET is_online = 0, last_seen = ?, updated_at = ? WHERE id = ?').run(
              nowIso,
              nowIso,
              uid
            );
            deps.invalidateTokenCachesForUser(uid);
            await fsRestSetOrPatchDoc(
              idToken,
              `users/${uid}/private/info`,
              { forceLogoutAfter: nowIso },
              { updateMask: ['forceLogoutAfter'], serverTimestampKeys: ['updatedAt'] }
            );
          } else if (cleanAction === 'delete') {
            const prof = getProfileById(uid);
            deleteAccountCompletely(uid, false);
            recordDeletedAccountTombstone({
              userId: uid,
              email: target.email || null,
              deletedBy: adminId,
              reason: cleanReason.slice(0, 300),
              deletedAt: nowIso,
            });
            deps.invalidateTokenCachesForUser(uid);
            await Promise.allSettled([
              fsRestSetOrPatchDoc(idToken, `deleted_accounts/${uid}`, {
                userId: uid,
                deletedBy: fbUid,
                reason: cleanReason.slice(0, 300),
                deletedAt: nowIso,
              }),
              fsRestDeleteDoc(idToken, `public_profiles/${uid}`),
              fsRestDeleteDoc(idToken, `users/${uid}/private/info`),
              prof?.username
                ? fsRestDeleteDoc(idToken, `usernames/${prof.username.toLowerCase()}`)
                : Promise.resolve(false),
            ]);
          } else if (cleanAction === 'warn' || cleanAction === 'suspend' || cleanAction === 'restore') {
            const modRes = await executeModerationAction({
              adminId,
              targetUserId: uid,
              action: cleanAction,
              reason: cleanReason,
              durationDays: cleanAction === 'suspend' ? days : undefined,
              onStatusUpdated: deps.onStatusUpdated,
            });
            deps.invalidateTokenCachesForUser(uid);
            await fsRestSetOrPatchDoc(
              idToken,
              `users/${uid}/private/info`,
              {
                status: modRes.statusApplied,
                strikeCount: modRes.strikeCount,
                banReason: modRes.user.ban_reason || '',
                ruleBroken: modRes.user.rule_broken || '',
                banUntil: modRes.user.ban_until || '',
                bannedUntil: modRes.user.ban_until || '',
              },
              {
                updateMask: ['status', 'strikeCount', 'banReason', 'ruleBroken', 'banUntil', 'bannedUntil'],
                serverTimestampKeys: ['updatedAt'],
              }
            );
            if (modRes.banId) {
              const bRow = db.prepare('SELECT * FROM bans WHERE id = ? LIMIT 1').get(modRes.banId) as any;
              if (bRow) {
                mirrorBanToFirestore(idToken, fbUid, {
                  id: bRow.id,
                  userId: uid,
                  actionType: bRow.action_type,
                  statusApplied: bRow.status_applied,
                  reason: bRow.reason,
                  ruleBroken: bRow.rule_broken,
                  strikeNumber: bRow.strike_number,
                  banUntil: bRow.ban_until,
                  isActive: Boolean(bRow.is_active),
                });
              }
            }
            if (cleanAction === 'warn') {
              const wRow = db
                .prepare('SELECT * FROM user_warnings WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
                .get(uid) as any;
              if (wRow) {
                mirrorWarningToFirestore(idToken, fbUid, {
                  id: wRow.id,
                  userId: uid,
                  reason: wRow.reason,
                  ruleBroken: wRow.rule_broken,
                  acknowledged: Boolean(wRow.acknowledged),
                  createdAt: wRow.created_at,
                });
              }
            }
          }
          affected += 1;
        } catch (err: any) {
          skipped += 1;
          errors.push(`${uid}: ${err?.message || 'failed'}`);
        }
      }

      const bulkLogAction = `bulk_${cleanAction}`;
      const bulkLogReason = `${cleanReason} (${affected} affected, ${skipped} skipped)`;
      writeAuditLog({
        adminId,
        targetUserId: 'bulk_users',
        action: bulkLogAction,
        reason: bulkLogReason,
        details: { count: affected, skipped, userIds: uniqueIds.slice(0, 20) },
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: 'bulk_users',
        action: bulkLogAction,
        reason: bulkLogReason,
      });

      return res.json({
        success: true,
        action: cleanAction,
        affected,
        skipped,
        ...(errors.length > 0 ? { errors: errors.slice(0, 5) } : {}),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Bulk action failed' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 3 & 9: BAN / SUSPEND / UNBAN / WARN (Super Admin & Moderator)
  // ------------------------------------------------------------------
  router.post('/users/:userId/moderate', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { userId } = req.params;
      const { action, reason, ruleBroken, durationDays } = req.body || {};

      if (!action || !['warn', 'restrict', 'suspend', 'ban', 'permanent_ban', 'restore'].includes(String(action))) {
        return res.status(400).json({ error: 'Valid moderation action required' });
      }

      const result = await executeModerationAction({
        adminId,
        targetUserId: userId,
        action,
        reason,
        ruleBroken,
        durationDays: durationDays ? Number(durationDays) : undefined,
        onStatusUpdated: deps.onStatusUpdated,
      });

      deps.invalidateTokenCachesForUser(userId);

      // Sync moderation status to Firestore user private doc if possible
      await fsRestSetOrPatchDoc(
        idToken,
        `users/${userId}/private/info`,
        {
          status: result.statusApplied,
          strikeCount: result.strikeCount,
          banReason: result.user.ban_reason || '',
          ruleBroken: result.user.rule_broken || '',
          banUntil: result.user.ban_until || '',
          bannedUntil: result.user.ban_until || '',
        },
        {
          updateMask: ['status', 'strikeCount', 'banReason', 'ruleBroken', 'banUntil', 'bannedUntil'],
          serverTimestampKeys: ['updatedAt'],
        }
      );

      const fbUid = getCallerFirestoreUid(req);
      if (result.banId) {
        const banRow = db.prepare('SELECT * FROM bans WHERE id = ? LIMIT 1').get(result.banId) as any;
        if (banRow) {
          mirrorBanToFirestore(idToken, fbUid, {
            id: banRow.id,
            userId,
            actionType: banRow.action_type,
            statusApplied: banRow.status_applied,
            reason: banRow.reason,
            ruleBroken: banRow.rule_broken,
            strikeNumber: banRow.strike_number,
            banUntil: banRow.ban_until,
            isActive: Boolean(banRow.is_active),
          });
        }
      }
      if (String(action) === 'warn') {
        const latestWarn = db
          .prepare('SELECT * FROM user_warnings WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(userId) as any;
        if (latestWarn) {
          mirrorWarningToFirestore(idToken, fbUid, {
            id: latestWarn.id,
            userId,
            reason: latestWarn.reason,
            ruleBroken: latestWarn.rule_broken,
            acknowledged: Boolean(latestWarn.acknowledged),
            createdAt: latestWarn.created_at,
          });
        }
      }
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: userId,
        action: String(action) === 'permanent_ban' ? 'ban' : String(action),
        reason: String(reason || `Moderation action: ${action}`),
      });

      return res.json({
        success: true,
        statusApplied: result.statusApplied,
        strikeCount: result.strikeCount,
        banId: result.banId,
        emailSent: result.emailSent,
      });
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({ error: err?.message || 'Moderation failed' });
    }
  });

  router.get('/warnings', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      const { page, limit } = parsePaginationParams(req, 50, 200);
      await syncFirestoreSnapshotIfAvailable(idToken);
      const q = String(req.query.q || '').trim().toLowerCase();

      const rows = db
        .prepare(`
          SELECT w.*, p.username, p.display_name, u.email, u.status as user_status, u.strike_count,
                 ap.username as admin_username, au.email as admin_email
          FROM user_warnings w
          LEFT JOIN users u ON u.id = w.user_id
          LEFT JOIN profiles p ON p.id = w.user_id
          LEFT JOIN users au ON au.id = w.admin_id
          LEFT JOIN profiles ap ON ap.id = w.admin_id
          ORDER BY w.created_at DESC
        `)
        .all() as any[];

      const filtered = !q
        ? rows
        : rows.filter(
            (w) =>
              String(w.username || '').toLowerCase().includes(q) ||
              String(w.display_name || '').toLowerCase().includes(q) ||
              String(w.email || '').toLowerCase().includes(q) ||
              String(w.reason || '').toLowerCase().includes(q)
          );

      const { items, meta } = paginateItems(filtered, page, limit);
      return res.json({
        warnings: items,
        ...meta,
        settings: {
          warningThreshold: Number(getAppSetting('warning_threshold', '3')) || 3,
          warningAutoAction: getAppSetting('warning_auto_action', 'suspend'),
          warningSuspendDays: Number(getAppSetting('warning_suspend_days', '7')) || 7,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load warnings' });
    }
  });

  // Remove a single user warning (Super Admin only to match firestore.rules delete guard)
  router.delete('/warnings/:warningId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const { warningId } = req.params;

      const warnRow = db.prepare('SELECT * FROM user_warnings WHERE id = ? LIMIT 1').get(warningId) as any;
      if (!warnRow) {
        return res.status(404).json({ error: 'Warning not found' });
      }

      const nowIso = new Date().toISOString();
      db.prepare('DELETE FROM user_warnings WHERE id = ?').run(warningId);
      db.prepare(
        'UPDATE users SET strike_count = MAX(0, COALESCE(strike_count, 0) - 1), updated_at = ? WHERE id = ?'
      ).run(nowIso, warnRow.user_id);

      const updatedUser = findUserById(warnRow.user_id);
      const nextStrikes = Number(updatedUser?.strike_count || 0);

      await Promise.all([
        fsRestDeleteDoc(idToken, `user_warnings/${warningId}`),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${warnRow.user_id}/private/info`,
          { strikeCount: nextStrikes },
          { updateMask: ['strikeCount'], serverTimestampKeys: ['updatedAt'] }
        ),
      ]);

      const removeReason = `Removed warning: "${String(warnRow.reason || '').slice(0, 140)}"`;
      writeAuditLog({
        adminId,
        targetUserId: warnRow.user_id,
        action: 'warning_removed',
        reason: removeReason,
        details: { warningId, nextStrikes },
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: warnRow.user_id,
        action: 'warning_removed',
        reason: removeReason,
      });

      return res.json({ success: true, warningId, userId: warnRow.user_id, strikeCount: nextStrikes });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to remove warning' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 4: REPORTS MANAGEMENT (Super Admin & Moderator)
  // ------------------------------------------------------------------
  router.get('/reports', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);

      const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
      const typeFilter = String(req.query.targetType || 'all').trim().toLowerCase();

      const rows = db
        .prepare(`
          SELECT ur.*,
                 rp.username as reporter_username, rp.display_name as reporter_display_name, rp.avatar_url as reporter_avatar_url,
                 tp.username as target_username, tp.display_name as target_display_name, tp.avatar_url as target_avatar_url,
                 tu.email as target_email, tu.status as target_status, tu.strike_count as target_strike_count
          FROM user_reports ur
          LEFT JOIN profiles rp ON rp.id = ur.reporter_id
          LEFT JOIN profiles tp ON tp.id = ur.reported_user_id
          LEFT JOIN users tu ON tu.id = ur.reported_user_id
          ORDER BY
            CASE ur.status WHEN 'pending' THEN 0 WHEN 'under_review' THEN 1 ELSE 2 END,
            ur.created_at DESC
          LIMIT 300
        `)
        .all() as any[];

      const reports = rows
        .filter((r) => {
          const normalizedStatus = r.status === 'dismissed' ? 'rejected' : r.status;
          if (statusFilter !== 'all') {
            if (statusFilter === 'rejected' && normalizedStatus !== 'rejected') return false;
            else if (statusFilter !== 'rejected' && r.status !== statusFilter) return false;
          }
          const inferredType =
            r.target_type ||
            (r.reported_message_id ? 'message' : r.family_id ? 'family' : 'user');
          if (typeFilter !== 'all' && inferredType !== typeFilter) return false;
          return true;
        })
        .map((r) => {
          const inferredType =
            r.target_type ||
            (r.reported_message_id ? 'message' : r.family_id ? 'family' : 'user');
          return {
            ...r,
            target_type: inferredType,
            status_display: r.status === 'dismissed' ? 'rejected' : r.status,
            reporter: {
              id: r.reporter_id,
              username: r.reporter_username || 'user',
              display_name: r.reporter_display_name || 'User',
              avatar_url: r.reporter_avatar_url || null,
            },
            reported_user: {
              id: r.reported_user_id,
              username: r.target_username || r.reported_username || 'user',
              display_name: r.target_display_name || r.reported_display_name || 'User',
              email: r.target_email || null,
              avatar_url: r.target_avatar_url || null,
              status: r.target_status || 'active',
              strike_count: Number(r.target_strike_count || 0),
            },
          };
        });

      return res.json({ reports });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load reports' });
    }
  });

  router.post('/reports/:reportId/resolve', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { reportId } = req.params;
      const { action, note, durationDays } = req.body || {};
      // action: 'warn_user' | 'delete_message' | 'suspend_user' | 'ban_user' | 'reject' | 'resolve'

      const report = db.prepare('SELECT * FROM user_reports WHERE id = ?').get(reportId) as any;
      if (!report) return res.status(404).json({ error: 'Report not found' });

      const nowIso = new Date().toISOString();
      const adminNote = String(note || '').trim().slice(0, 500) || null;
      const nextStatus = action === 'reject' ? 'rejected' : 'resolved';

      db.prepare(
        'UPDATE user_reports SET status = ?, admin_id = ?, admin_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?'
      ).run(nextStatus, adminId, adminNote ?? report.admin_note ?? null, nowIso, nowIso, reportId);

      // Mirror status update to Firestore user_reports
      await fsRestSetOrPatchDoc(
        idToken,
        `user_reports/${reportId}`,
        {
          status: nextStatus === 'rejected' ? 'dismissed' : 'resolved',
          adminId,
          adminNote: adminNote || '',
        },
        { updateMask: ['status', 'adminId', 'adminNote'], serverTimestampKeys: ['updatedAt'] }
      );

      const fbUid = getCallerFirestoreUid(req);
      let moderationResult: any = null;
      let messageDeleted = false;

      if (action === 'delete_message' && report.reported_message_id) {
        const msgId = String(report.reported_message_id);
        if (report.family_id) {
          db.prepare(
            "UPDATE family_messages SET is_deleted = 1, content = 'This message was removed by Moderation', deleted_by = ?, deleted_by_role = 'admin', updated_at = ? WHERE id = ?"
          ).run(adminId, nowIso, msgId);
          await fsRestSetOrPatchDoc(
            idToken,
            `families/${report.family_id}/messages/${msgId}`,
            {
              isDeleted: true,
              isPinned: false,
              content: 'This message was removed by Moderation',
              deletedBy: adminId,
              deletedByRole: 'admin',
              updatedAt: nowIso,
            },
            { updateMask: ['isDeleted', 'isPinned', 'content', 'deletedBy', 'deletedByRole', 'updatedAt'] }
          );
          messageDeleted = true;
        } else {
          db.prepare('INSERT OR IGNORE INTO deleted_messages (message_id, deleted_at) VALUES (?, ?)').run(msgId, nowIso);
          db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
          messageDeleted = true;
        }
        const delReason = adminNote || `Deleted reported message ${msgId}`;
        writeAuditLog({
          adminId,
          targetUserId: report.reported_user_id,
          action: 'report_delete_message',
          reason: delReason,
          details: { reportId, msgId, familyId: report.family_id || null },
        });
        mirrorAuditLogToFirestore(idToken, fbUid, {
          targetUserId: report.reported_user_id,
          action: 'report_delete_message',
          reason: delReason,
        });
      } else if (action === 'warn_user' || action === 'suspend_user' || action === 'ban_user') {
        const mappedAction =
          action === 'warn_user' ? 'warn' : action === 'suspend_user' ? 'suspend' : 'permanent_ban';
        const modReason = adminNote || `Action taken from safety report (${report.category})`;
        moderationResult = await executeModerationAction({
          adminId,
          targetUserId: report.reported_user_id,
          action: mappedAction,
          reason: modReason,
          ruleBroken: 'community_guidelines',
          durationDays: durationDays ? Number(durationDays) : 7,
          onStatusUpdated: deps.onStatusUpdated,
        });
        deps.invalidateTokenCachesForUser(report.reported_user_id);

        await fsRestSetOrPatchDoc(
          idToken,
          `users/${report.reported_user_id}/private/info`,
          {
            status: moderationResult.statusApplied,
            strikeCount: moderationResult.strikeCount,
            banReason: moderationResult.user.ban_reason || '',
            ruleBroken: moderationResult.user.rule_broken || '',
            banUntil: moderationResult.user.ban_until || '',
            bannedUntil: moderationResult.user.ban_until || '',
          },
          {
            updateMask: ['status', 'strikeCount', 'banReason', 'ruleBroken', 'banUntil', 'bannedUntil'],
            serverTimestampKeys: ['updatedAt'],
          }
        );
        if (moderationResult.banId) {
          const bRow = db.prepare('SELECT * FROM bans WHERE id = ? LIMIT 1').get(moderationResult.banId) as any;
          if (bRow) {
            mirrorBanToFirestore(idToken, fbUid, {
              id: bRow.id,
              userId: report.reported_user_id,
              actionType: bRow.action_type,
              statusApplied: bRow.status_applied,
              reason: bRow.reason,
              ruleBroken: bRow.rule_broken,
              strikeNumber: bRow.strike_number,
              banUntil: bRow.ban_until,
              isActive: Boolean(bRow.is_active),
            });
          }
        }
        if (mappedAction === 'warn') {
          const latestWarn = db
            .prepare('SELECT * FROM user_warnings WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
            .get(report.reported_user_id) as any;
          if (latestWarn) {
            mirrorWarningToFirestore(idToken, fbUid, {
              id: latestWarn.id,
              userId: report.reported_user_id,
              reason: latestWarn.reason,
              ruleBroken: latestWarn.rule_broken,
              acknowledged: Boolean(latestWarn.acknowledged),
              createdAt: latestWarn.created_at,
            });
          }
        }
        mirrorAuditLogToFirestore(idToken, fbUid, {
          targetUserId: report.reported_user_id,
          action: mappedAction === 'permanent_ban' ? 'ban' : mappedAction,
          reason: modReason,
        });
      } else {
        const resAction = action === 'reject' ? 'report_rejected' : 'report_resolved';
        const resReason = adminNote || `Report ${reportId} marked ${nextStatus}`;
        writeAuditLog({
          adminId,
          targetUserId: report.reported_user_id,
          action: resAction,
          reason: resReason,
          details: { reportId, category: report.category },
        });
        mirrorAuditLogToFirestore(idToken, fbUid, {
          targetUserId: report.reported_user_id,
          action: resAction,
          reason: resReason,
        });
      }

      const updated = db.prepare('SELECT * FROM user_reports WHERE id = ?').get(reportId);
      return res.json({
        success: true,
        report: updated,
        messageDeleted,
        moderationApplied: moderationResult?.statusApplied || null,
      });
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({ error: err?.message || 'Failed to resolve report' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 5: FAMILY MANAGEMENT (Super Admin)
  // ------------------------------------------------------------------
  router.get('/families', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken, true);

      const q = String(req.query.q || '').trim().toLowerCase();
      const rows = db
        .prepare(`
          SELECT f.*,
                 op.username as owner_username, op.display_name as owner_display_name,
                 (SELECT COUNT(*) FROM family_members fm WHERE fm.family_id = f.id AND fm.role = 'admin' AND fm.status = 'active') as admins_count
          FROM families f
          LEFT JOIN profiles op ON op.id = f.owner_id
          ORDER BY f.updated_at DESC
          LIMIT 300
        `)
        .all() as any[];

      const families = rows
        .filter((f) => {
          if (!q) return true;
          return (
            String(f.name || '').toLowerCase().includes(q) ||
            String(f.id || '').toLowerCase().includes(q) ||
            String(f.owner_username || '').toLowerCase().includes(q) ||
            String(f.owner_display_name || '').toLowerCase().includes(q)
          );
        });

      // Sync member roles for up to 25 families from Firestore when idToken is present so adminsCount & ownerName stay accurate
      if (idToken && families.length > 0) {
        await Promise.all(
          families.slice(0, 25).map(async (f) => {
            const fsMembers = await fsRestListCollection(idToken, `families/${f.id}/members`, 100).catch(() => []);
            for (const m of fsMembers) {
              const d = m.data;
              const uid = String(d.userId || m.id);
              if (!uid) continue;
              db.prepare(`
                INSERT INTO family_members (
                  family_id, user_id, role, status, relation_tag, display_name, username, avatar_url, joined_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(family_id, user_id) DO UPDATE SET
                  role = excluded.role,
                  status = excluded.status,
                  relation_tag = excluded.relation_tag,
                  display_name = excluded.display_name,
                  username = excluded.username,
                  avatar_url = excluded.avatar_url,
                  updated_at = excluded.updated_at
              `).run(
                f.id,
                uid,
                String(d.role || 'member'),
                String(d.status || 'active'),
                d.relationTag || null,
                String(d.displayName || ''),
                String(d.username || ''),
                d.avatarUrl || null,
                typeof d.joinedAt === 'string' ? d.joinedAt : new Date().toISOString(),
                typeof d.updatedAt === 'string' ? d.updatedAt : new Date().toISOString()
              );
            }
          })
        );
      }

      const formatted = families.map((f) => {
        const ownerMember = db
          .prepare(`
            SELECT COALESCE(p.display_name, fm.display_name) as display_name,
                   COALESCE(p.username, fm.username) as username
            FROM family_members fm
            LEFT JOIN profiles p ON p.id = fm.user_id
            WHERE fm.family_id = ? AND fm.user_id = ?
            LIMIT 1
          `)
          .get(f.id, f.owner_id) as { display_name?: string; username?: string } | undefined;

        const admins = db
          .prepare(`
            SELECT fm.user_id as userId, COALESCE(p.display_name, fm.display_name) as displayName,
                   COALESCE(p.username, fm.username) as username
            FROM family_members fm
            LEFT JOIN profiles p ON p.id = fm.user_id
            WHERE fm.family_id = ? AND fm.role = 'admin' AND fm.status = 'active'
          `)
          .all(f.id);

        const ownerName = f.owner_display_name || ownerMember?.display_name || f.owner_id || 'Owner';
        const ownerUsername = f.owner_username || ownerMember?.username || 'user';
        const isSuspended = Boolean(f.is_suspended);
        const memberCount = Number(f.member_count || 0);
        const adminsCount = Math.max(Number(f.admins_count || 0), admins.length);

        return {
          ...f,
          ownerId: f.owner_id,
          ownerName,
          ownerUsername,
          memberCount,
          maxMembers: Number(f.max_members || 5000),
          adminsCount,
          isSuspended,
          is_suspended: isSuspended,
          suspendedReason: f.suspended_reason || null,
          suspendedAt: f.suspended_at || null,
          createdAt: f.created_at,
          updatedAt: f.updated_at,
          admins,
        };
      });

      return res.json({ families: formatted });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to list families' });
    }
  });

  router.get('/families/:familyId/members', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      const { familyId } = req.params;
      const search = String(req.query.q || '').trim().toLowerCase();

      // Pull from Firestore if needed so Firebase-created family members are also synced
      const fsMembers = await fsRestListCollection(idToken, `families/${familyId}/members`, 250);
      for (const m of fsMembers) {
        const d = m.data;
        const uid = String(d.userId || m.id);
        if (!uid) continue;
        db.prepare(`
          INSERT INTO family_members (
            family_id, user_id, role, status, relation_tag, display_name, username, avatar_url, joined_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(family_id, user_id) DO UPDATE SET
            role = excluded.role,
            status = excluded.status,
            relation_tag = excluded.relation_tag,
            display_name = excluded.display_name,
            username = excluded.username,
            avatar_url = excluded.avatar_url,
            updated_at = excluded.updated_at
        `).run(
          familyId,
          uid,
          String(d.role || 'member'),
          String(d.status || 'active'),
          d.relationTag || null,
          String(d.displayName || ''),
          String(d.username || ''),
          d.avatarUrl || null,
          typeof d.joinedAt === 'string' ? d.joinedAt : new Date().toISOString(),
          typeof d.updatedAt === 'string' ? d.updatedAt : new Date().toISOString()
        );
      }

      const rows = db
        .prepare(`
          SELECT fm.*, COALESCE(p.display_name, fm.display_name) as resolved_display_name,
                 COALESCE(p.username, fm.username) as resolved_username,
                 COALESCE(p.avatar_url, fm.avatar_url) as resolved_avatar_url,
                 u.is_verified
          FROM family_members fm
          LEFT JOIN profiles p ON p.id = fm.user_id
          LEFT JOIN users u ON u.id = fm.user_id
          WHERE fm.family_id = ? AND fm.status = 'active'
          ORDER BY CASE fm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, fm.joined_at ASC
          LIMIT 300
        `)
        .all(familyId) as any[];

      const members = rows
        .filter((r) => {
          if (!search) return true;
          return (
            String(r.resolved_display_name || '').toLowerCase().includes(search) ||
            String(r.resolved_username || '').toLowerCase().includes(search) ||
            String(r.user_id || '').toLowerCase().includes(search)
          );
        })
        .map((r) => ({
          userId: r.user_id,
          familyId: r.family_id,
          role: r.role,
          status: r.status,
          relationTag: r.relation_tag || null,
          displayName: r.resolved_display_name || r.resolved_username || 'Member',
          username: r.resolved_username || '',
          avatarUrl: r.resolved_avatar_url || null,
          isVerified: Boolean(r.is_verified),
          joinedAt: r.joined_at,
        }));

      return res.json({ members });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to fetch family members' });
    }
  });

  router.post('/families/:familyId/suspend', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { familyId } = req.params;
      const { suspend, reason } = req.body || {};

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found' });

      const nowIso = new Date().toISOString();
      const nextSuspended = Boolean(suspend);
      const cleanReason = String(reason || (nextSuspended ? 'Suspended by Super Admin' : 'Suspension lifted')).trim();

      db.prepare(
        'UPDATE families SET is_suspended = ?, suspended_reason = ?, suspended_at = ?, suspended_by = ?, updated_at = ? WHERE id = ?'
      ).run(nextSuspended ? 1 : 0, nextSuspended ? cleanReason : null, nextSuspended ? nowIso : null, nextSuspended ? adminId : null, nowIso, familyId);

      await fsRestSetOrPatchDoc(
        idToken,
        `families/${familyId}`,
        {
          isSuspended: nextSuspended,
          suspendedReason: nextSuspended ? cleanReason : null,
          suspendedAt: nextSuspended ? nowIso : null,
          updatedAt: nowIso,
        },
        { updateMask: ['isSuspended', 'suspendedReason', 'suspendedAt', 'updatedAt'] }
      );

      writeAuditLog({
        adminId,
        targetUserId: fam.owner_id || familyId,
        action: nextSuspended ? 'suspend_family' : 'unsuspend_family',
        reason: cleanReason,
        details: { familyId, familyName: fam.name },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: fam.owner_id || familyId,
        action: nextSuspended ? 'suspend_family' : 'unsuspend_family',
        reason: cleanReason,
      });

      return res.json({ success: true, isSuspended: nextSuspended });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update family suspension' });
    }
  });

  router.delete('/families/:familyId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { familyId } = req.params;

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found' });

      const members = db
        .prepare('SELECT user_id FROM family_members WHERE family_id = ?')
        .all(familyId) as Array<{ user_id: string }>;
      const albumAssets = db
        .prepare('SELECT cloudinary_public_id, b2_file_id FROM family_albums WHERE family_id = ?')
        .all(familyId) as Array<{ cloudinary_public_id: string | null; b2_file_id: string | null }>;

      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM family_message_reads WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_typing_status WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_messages WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_requests WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_invites WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_polls WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_events WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_lists WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_albums WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM family_members WHERE family_id = ?').run(familyId);
        db.prepare('DELETE FROM families WHERE id = ?').run(familyId);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }

      for (const asset of albumAssets) {
        const pid = asset.cloudinary_public_id || asset.b2_file_id;
        if (pid) deleteAssetFromCloudinary(pid, 'image').catch(() => {});
      }

      if (fam.invite_code) {
        await fsRestDeleteDoc(idToken, `family_invite_links/${fam.invite_code}`);
      }
      await Promise.all(
        members.slice(0, 50).map((m) => fsRestDeleteDoc(idToken, `users/${m.user_id}/family_memberships/${familyId}`))
      );
      if (idToken) {
        for (const sub of ['members', 'requests', 'messages', 'polls', 'events', 'lists', 'albums']) {
          const docs = await fsRestListAllCollection(idToken, `families/${familyId}/${sub}`, 200).catch(() => []);
          await Promise.allSettled(
            docs.map((item) => fsRestDeleteDoc(idToken, `families/${familyId}/${sub}/${item.id}`))
          );
        }
      }
      await fsRestDeleteDoc(idToken, `families/${familyId}`);

      const delReason = String(req.body?.reason || `Deleted Family "${fam.name}"`);
      writeAuditLog({
        adminId,
        targetUserId: fam.owner_id || familyId,
        action: 'delete_family',
        reason: delReason,
        details: { familyId, familyName: fam.name },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: fam.owner_id || familyId,
        action: 'delete_family',
        reason: delReason,
      });

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete family' });
    }
  });

  router.delete('/families/:familyId/members/:userId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { familyId, userId } = req.params;

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found' });
      if (fam.owner_id === userId) {
        return res.status(400).json({ error: 'Transfer Family ownership before removing the current Owner.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        "UPDATE family_members SET status = 'removed', role = 'member', removed_at = ?, removed_by = ?, updated_at = ? WHERE family_id = ? AND user_id = ?"
      ).run(nowIso, adminId, nowIso, familyId, userId);

      const cnt = (
        db.prepare("SELECT COUNT(*) as cnt FROM family_members WHERE family_id = ? AND status = 'active'").get(familyId) as {
          cnt: number;
        }
      ).cnt;
      db.prepare('UPDATE families SET member_count = ?, updated_at = ? WHERE id = ?').run(cnt, nowIso, familyId);

      await Promise.all([
        fsRestSetOrPatchDoc(
          idToken,
          `families/${familyId}/members/${userId}`,
          { status: 'removed', role: 'member', removedAt: nowIso, removedBy: adminId, updatedAt: nowIso },
          { updateMask: ['status', 'role', 'removedAt', 'removedBy', 'updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${userId}/family_memberships/${familyId}`,
          { status: 'removed', role: 'member', updatedAt: nowIso },
          { updateMask: ['status', 'role', 'updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `families/${familyId}`,
          { memberCount: cnt, updatedAt: nowIso },
          { updateMask: ['memberCount', 'updatedAt'] }
        ),
      ]);

      const remReason = `Removed user from Family "${fam.name}"`;
      writeAuditLog({
        adminId,
        targetUserId: userId,
        action: 'family_remove_member',
        reason: remReason,
        details: { familyId },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: userId,
        action: 'family_remove_member',
        reason: remReason,
      });

      return res.json({ success: true, memberCount: cnt });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to remove member' });
    }
  });

  router.post('/families/:familyId/transfer-owner', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { familyId } = req.params;
      const { newOwnerId } = req.body || {};

      const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId) as any;
      if (!fam) return res.status(404).json({ error: 'Family not found' });
      if (!newOwnerId) return res.status(400).json({ error: 'newOwnerId is required' });

      const targetMember = db
        .prepare("SELECT * FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'active'")
        .get(familyId, newOwnerId) as any;
      if (!targetMember) {
        return res.status(400).json({ error: 'New owner must be an active member of this Family.' });
      }

      const prevOwnerId = fam.owner_id;
      const nowIso = new Date().toISOString();

      db.exec('BEGIN');
      try {
        if (prevOwnerId && prevOwnerId !== newOwnerId) {
          db.prepare("UPDATE family_members SET role = 'admin', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
            nowIso,
            familyId,
            prevOwnerId
          );
        }
        db.prepare("UPDATE family_members SET role = 'owner', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
          nowIso,
          familyId,
          newOwnerId
        );
        db.prepare('UPDATE families SET owner_id = ?, updated_at = ? WHERE id = ?').run(newOwnerId, nowIso, familyId);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }

      await Promise.all([
        fsRestSetOrPatchDoc(
          idToken,
          `families/${familyId}`,
          { ownerId: newOwnerId, updatedAt: nowIso },
          { updateMask: ['ownerId', 'updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `families/${familyId}/members/${newOwnerId}`,
          { role: 'owner', updatedAt: nowIso },
          { updateMask: ['role', 'updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${newOwnerId}/family_memberships/${familyId}`,
          { role: 'owner', updatedAt: nowIso },
          { updateMask: ['role', 'updatedAt'] }
        ),
        prevOwnerId && prevOwnerId !== newOwnerId
          ? fsRestSetOrPatchDoc(
              idToken,
              `families/${familyId}/members/${prevOwnerId}`,
              { role: 'admin', updatedAt: nowIso },
              { updateMask: ['role', 'updatedAt'] }
            )
          : Promise.resolve(false),
        prevOwnerId && prevOwnerId !== newOwnerId
          ? fsRestSetOrPatchDoc(
              idToken,
              `users/${prevOwnerId}/family_memberships/${familyId}`,
              { role: 'admin', updatedAt: nowIso },
              { updateMask: ['role', 'updatedAt'] }
            )
          : Promise.resolve(false),
      ]);

      const transferReason = `Transferred ownership of "${fam.name}" to ${targetMember.display_name || newOwnerId}`;
      writeAuditLog({
        adminId,
        targetUserId: newOwnerId,
        action: 'family_transfer_owner',
        reason: transferReason,
        details: { familyId, previousOwnerId: prevOwnerId, newOwnerId },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: newOwnerId,
        action: 'family_transfer_owner',
        reason: transferReason,
      });

      return res.json({ success: true, ownerId: newOwnerId });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to transfer ownership' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 7: IMMUTABLE ACTIVITY LOGS (Super Admin)
  // ------------------------------------------------------------------
  router.get('/logs', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      const { page, limit } = parsePaginationParams(req, 50, 200);
      await syncFirestoreSnapshotIfAvailable(idToken);

      const q = String(req.query.q || '').trim().toLowerCase();
      const actionFilter = String(req.query.action || 'all').trim().toLowerCase();
      const adminFilter = String(req.query.adminId || 'all').trim();

      const rows = db
        .prepare(`
          SELECT a.*,
                 COALESCE(au.email, a.admin_id) as admin_email,
                 COALESCE(ap.username, '') as admin_username,
                 COALESCE(tp.username, tu.email, a.target_user_id) as target_label
          FROM audit_logs a
          LEFT JOIN users au ON au.id = a.admin_id
          LEFT JOIN profiles ap ON ap.id = a.admin_id
          LEFT JOIN users tu ON tu.id = a.target_user_id
          LEFT JOIN profiles tp ON tp.id = a.target_user_id
          ORDER BY a.created_at DESC
        `)
        .all() as any[];

      const filtered = rows.filter((l) => {
        if (actionFilter && actionFilter !== 'all' && String(l.action || '').toLowerCase() !== actionFilter) {
          return false;
        }
        if (adminFilter !== 'all' && l.admin_id !== adminFilter) return false;
        if (!q) return true;
        return (
          String(l.action || '').toLowerCase().includes(q) ||
          String(l.reason || '').toLowerCase().includes(q) ||
          String(l.admin_email || '').toLowerCase().includes(q) ||
          String(l.admin_username || '').toLowerCase().includes(q) ||
          String(l.target_label || '').toLowerCase().includes(q) ||
          String(l.target_user_id || '').toLowerCase().includes(q)
        );
      });

      const { items, meta } = paginateItems(filtered, page, limit);
      return res.json({ logs: items, ...meta });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load activity logs' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 8 & 9 SETTINGS: MAINTENANCE MODE, SOCIAL HANDLES & WARNING THRESHOLD (Super Admin)
  // ------------------------------------------------------------------
  async function syncAppConfigToFirestore(idToken: string | null | undefined, adminId: string) {
    const maintenanceMode = getAppSetting('maintenance_mode', 'false') === 'true';
    const maintenanceMessage = getAppSetting(
      'maintenance_message',
      'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
    );
    await fsRestSetOrPatchDoc(idToken, 'app_config/settings', {
      id: 'settings',
      maintenanceMode,
      maintenanceMessage,
      officialChatModeratorsEnabled: isOfficialChatModeratorsEnabled(),
      warningThreshold: Number(getAppSetting('warning_threshold', '3')) || 3,
      warningAutoAction: getAppSetting('warning_auto_action', 'suspend'),
      warningSuspendDays: Number(getAppSetting('warning_suspend_days', '7')) || 7,
      socialMediaHandles: getSocialMediaHandles(),
      updatedBy: adminId,
      updatedAt: new Date().toISOString(),
    });
  }

  router.get('/settings', requireRoles('super_admin'), async (req, res) => {
    const idToken = (req as any).firebaseIdToken as string | null;
    if (idToken) {
      const fsSettings = await fsRestGetDoc(idToken, 'app_config/settings');
      if (fsSettings) {
        const updatedBy = String(fsSettings.updatedBy || 'firestore_sync');
        if (typeof fsSettings.maintenanceMode === 'boolean') {
          setAppSetting('maintenance_mode', fsSettings.maintenanceMode ? 'true' : 'false', updatedBy);
        }
        if (typeof fsSettings.maintenanceMessage === 'string' && fsSettings.maintenanceMessage.trim()) {
          setAppSetting('maintenance_message', fsSettings.maintenanceMessage.trim().slice(0, 500), updatedBy);
        }
        if (typeof fsSettings.officialChatModeratorsEnabled === 'boolean') {
          setAppSetting(
            'official_chat_moderators_enabled',
            fsSettings.officialChatModeratorsEnabled ? 'true' : 'false',
            updatedBy
          );
        }
        if (fsSettings.warningThreshold !== undefined && Number(fsSettings.warningThreshold) >= 1) {
          setAppSetting('warning_threshold', String(Math.min(20, Math.max(1, Number(fsSettings.warningThreshold)))), updatedBy);
        }
        if (fsSettings.warningAutoAction === 'ban' || fsSettings.warningAutoAction === 'suspend') {
          setAppSetting('warning_auto_action', fsSettings.warningAutoAction, updatedBy);
        }
        if (fsSettings.warningSuspendDays !== undefined && Number(fsSettings.warningSuspendDays) >= 1) {
          setAppSetting('warning_suspend_days', String(Math.min(365, Math.max(1, Number(fsSettings.warningSuspendDays)))), updatedBy);
        }
        if (Array.isArray(fsSettings.socialMediaHandles)) {
          const currentHandles = getSocialMediaHandles();
          const currentAllBlank = currentHandles.every((h) => !h.url);
          const fsCheck = normalizeSocialMediaHandlesInput(fsSettings.socialMediaHandles);
          if (fsCheck.ok && (currentAllBlank || fsCheck.handles.some((h) => Boolean(h.url)))) {
            setAppSetting('social_media_handles', JSON.stringify(fsCheck.handles), updatedBy);
          }
        }
      }
    }
    return res.json({
      maintenanceMode: getAppSetting('maintenance_mode', 'false') === 'true',
      maintenanceMessage: getAppSetting(
        'maintenance_message',
        'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
      ),
      warningThreshold: Number(getAppSetting('warning_threshold', '3')) || 3,
      warningAutoAction: getAppSetting('warning_auto_action', 'suspend'),
      warningSuspendDays: Number(getAppSetting('warning_suspend_days', '7')) || 7,
      officialChatModeratorsEnabled: isOfficialChatModeratorsEnabled(),
      socialMediaHandles: getSocialMediaHandles(),
    });
  });

  router.post('/settings/maintenance', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { enabled, message } = req.body || {};

      const isEnabled = Boolean(enabled);
      const cleanMessage =
        String(
          message ||
            getAppSetting(
              'maintenance_message',
              'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.'
            )
        )
          .trim()
          .slice(0, 500) || 'LiveConnect is currently undergoing scheduled maintenance.';

      setAppSetting('maintenance_mode', isEnabled ? 'true' : 'false', adminId);
      setAppSetting('maintenance_message', cleanMessage, adminId);

      await syncAppConfigToFirestore(idToken, adminId);

      writeAuditLog({
        adminId,
        targetUserId: 'system_maintenance',
        action: isEnabled ? 'maintenance_enabled' : 'maintenance_disabled',
        reason: cleanMessage,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'system_maintenance',
        action: isEnabled ? 'maintenance_enabled' : 'maintenance_disabled',
        reason: cleanMessage,
      });

      return res.json({ success: true, maintenanceMode: isEnabled, maintenanceMessage: cleanMessage });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update maintenance mode' });
    }
  });

  router.post('/settings/official-chat-moderators', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const isEnabled = Boolean(req.body?.enabled);

      setAppSetting('official_chat_moderators_enabled', isEnabled ? 'true' : 'false', adminId);

      await syncAppConfigToFirestore(idToken, adminId);

      const offReason = isEnabled
        ? 'Enabled Official Chat access for Moderators'
        : 'Disabled Official Chat access for Moderators';
      writeAuditLog({
        adminId,
        targetUserId: 'official_chat',
        action: 'official_chat_access_updated',
        reason: offReason,
        details: { officialChatModeratorsEnabled: isEnabled },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'official_chat',
        action: 'official_chat_access_updated',
        reason: offReason,
      });

      return res.json({ success: true, officialChatModeratorsEnabled: isEnabled });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update Official Chat moderator access' });
    }
  });

  router.post('/settings/social-handles', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const validation = normalizeSocialMediaHandlesInput(req.body?.handles);
      if ('error' in validation) {
        return res.status(400).json({ error: validation.error });
      }

      setAppSetting('social_media_handles', JSON.stringify(validation.handles), adminId);
      await syncAppConfigToFirestore(idToken, adminId);

      const shReason = `Updated ${validation.handles.length} social media handle(s)`;
      writeAuditLog({
        adminId,
        targetUserId: 'social_media_handles',
        action: 'update_social_handles',
        reason: shReason,
        details: { handles: validation.handles.map((h) => ({ id: h.id, name: h.name, url: h.url, enabled: h.enabled })) },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'social_media_handles',
        action: 'update_social_handles',
        reason: shReason,
      });

      return res.json({ success: true, socialMediaHandles: validation.handles });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save social media handles' });
    }
  });

  router.post('/settings/warnings', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { warningThreshold, warningAutoAction, warningSuspendDays } = req.body || {};

      const nextThreshold = Math.min(20, Math.max(1, Number(warningThreshold || 3)));
      const nextAction = warningAutoAction === 'ban' ? 'ban' : 'suspend';
      const nextDays = Math.min(365, Math.max(1, Number(warningSuspendDays || 7)));

      setAppSetting('warning_threshold', String(nextThreshold), adminId);
      setAppSetting('warning_auto_action', nextAction, adminId);
      setAppSetting('warning_suspend_days', String(nextDays), adminId);

      await syncAppConfigToFirestore(idToken, adminId);

      const warnCfgReason = `Auto-${nextAction} after ${nextThreshold} warnings`;
      writeAuditLog({
        adminId,
        targetUserId: 'system_settings',
        action: 'update_warning_settings',
        reason: warnCfgReason,
        details: { nextThreshold, nextAction, nextDays },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'system_settings',
        action: 'update_warning_settings',
        reason: warnCfgReason,
      });

      return res.json({
        success: true,
        warningThreshold: nextThreshold,
        warningAutoAction: nextAction,
        warningSuspendDays: nextDays,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save warning settings' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 10: BAN APPEALS (Super Admin & Moderator)
  // ------------------------------------------------------------------
  router.get('/appeals', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      const { page, limit } = parsePaginationParams(req, 50, 200);
      await syncFirestoreSnapshotIfAvailable(idToken);

      const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
      const rows = db
        .prepare(`
          SELECT a.*, u.email, u.status as user_status, u.strike_count, u.ban_reason, u.rule_broken, u.ban_until,
                 p.username, p.display_name, p.avatar_url
          FROM appeals a
          LEFT JOIN users u ON u.id = a.user_id
          LEFT JOIN profiles p ON p.id = a.user_id
          ORDER BY CASE WHEN a.status = 'pending' THEN 0 ELSE 1 END, a.created_at DESC
        `)
        .all() as any[];

      const filtered = rows
        .filter((r) => statusFilter === 'all' || r.status === statusFilter)
        .map((r) => ({
          ...r,
          user: {
            id: r.user_id,
            username: r.username || 'user',
            display_name: r.display_name || r.email || 'User',
            email: r.email,
            avatar_url: r.avatar_url || null,
            status: r.user_status || 'active',
            strike_count: Number(r.strike_count || 0),
            ban_reason: r.ban_reason || null,
            rule_broken: r.rule_broken || null,
            ban_until: r.ban_until || null,
          },
        }));

      const { items, meta } = paginateItems(filtered, page, limit);
      return res.json({ appeals: items, ...meta });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load appeals' });
    }
  });

  router.post('/appeals/:appealId/review', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { appealId } = req.params;
      const { decision, note } = req.body || {};

      if (decision !== 'approved' && decision !== 'rejected') {
        return res.status(400).json({ error: 'decision must be approved or rejected' });
      }

      const appeal = db.prepare('SELECT * FROM appeals WHERE id = ?').get(appealId) as any;
      if (!appeal) return res.status(404).json({ error: 'Appeal not found' });
      if (appeal.status !== 'pending') {
        return res.status(409).json({ error: `Appeal already ${appeal.status}` });
      }

      const nowIso = new Date().toISOString();
      const adminNote = String(
        note || (decision === 'approved' ? 'Appeal approved — account unbanned.' : 'Appeal rejected.')
      )
        .trim()
        .slice(0, 500);

      db.prepare(
        'UPDATE appeals SET status = ?, admin_id = ?, admin_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?'
      ).run(decision, adminId, adminNote, nowIso, nowIso, appealId);

      await fsRestSetOrPatchDoc(
        idToken,
        `appeals/${appealId}`,
        { status: decision, adminNote },
        { updateMask: ['status', 'adminNote'], serverTimestampKeys: ['updatedAt'] }
      );

      const fbUid = getCallerFirestoreUid(req);
      if (decision === 'approved') {
        const restoreRes = await executeModerationAction({
          adminId,
          targetUserId: appeal.user_id,
          action: 'restore',
          reason: adminNote,
          onStatusUpdated: deps.onStatusUpdated,
        });
        deps.invalidateTokenCachesForUser(appeal.user_id);
        await fsRestSetOrPatchDoc(
          idToken,
          `users/${appeal.user_id}/private/info`,
          { status: 'active', banReason: '', banUntil: '', bannedUntil: '', restoredNoticePending: true },
          {
            updateMask: ['status', 'banReason', 'banUntil', 'bannedUntil', 'restoredNoticePending'],
            serverTimestampKeys: ['updatedAt'],
          }
        );
        if (restoreRes.banId) {
          const bRow = db.prepare('SELECT * FROM bans WHERE id = ? LIMIT 1').get(restoreRes.banId) as any;
          if (bRow) {
            mirrorBanToFirestore(idToken, fbUid, {
              id: bRow.id,
              userId: appeal.user_id,
              actionType: bRow.action_type,
              statusApplied: bRow.status_applied,
              reason: bRow.reason,
              ruleBroken: bRow.rule_broken,
              strikeNumber: bRow.strike_number,
              banUntil: bRow.ban_until,
              isActive: Boolean(bRow.is_active),
            });
          }
        }
        mirrorAuditLogToFirestore(idToken, fbUid, {
          targetUserId: appeal.user_id,
          action: 'restore',
          reason: adminNote,
        });
      } else {
        writeAuditLog({
          adminId,
          targetUserId: appeal.user_id,
          action: 'appeal_rejected',
          reason: adminNote,
          details: { appealId },
        });
        mirrorAuditLogToFirestore(idToken, fbUid, {
          targetUserId: appeal.user_id,
          action: 'appeal_rejected',
          reason: adminNote,
        });
      }

      return res.json({ success: true, appeal: db.prepare('SELECT * FROM appeals WHERE id = ?').get(appealId) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to review appeal' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 11: OFFICIAL CHAT (Super Admin + optional Moderator access)
  // ------------------------------------------------------------------
  function requireOfficialChatAccess(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const role = (req as any).adminRole as AdminPanelRole;
    if (role === 'super_admin') return next();
    if (role === 'moderator' && isOfficialChatModeratorsEnabled()) return next();
    return res.status(403).json({
      error: 'Official Chat access is restricted to Super Admin or enabled Moderators.',
    });
  }

  function formatOfficialRow(row: any) {
    return {
      id: row.id,
      text: row.text || '',
      imageUrl: row.image_url || null,
      senderId: row.sender_id,
      senderEmail: row.sender_email || null,
      senderRole: row.sender_role || 'super_admin',
      deliveredCount: Number(row.delivered_count || 0),
      isDeleted: Boolean(row.is_deleted),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async function dispatchOfficialChatNotificationsInBatches(params: {
    messageId: string;
    previewText: string;
    createdAt: string;
    idToken: string | null;
  }) {
    const { messageId, previewText, createdAt, idToken } = params;
    try {
      const sqliteUsers = db
        .prepare("SELECT id FROM users WHERE status NOT IN ('disabled', 'deactivated')")
        .all() as Array<{ id: string }>;

      const sqliteUserIds = sqliteUsers.map((u) => u.id).filter(Boolean);
      const allRecipientIds = new Set<string>(sqliteUserIds);

      // Include all Firebase-registered public_profiles so Firebase users always receive notifications
      let fsProfileIds: string[] = [];
      if (idToken && idToken.split('.').length === 3) {
        const fsProfiles = await fsRestListAllCollection(idToken, 'public_profiles', 5000);
        fsProfileIds = fsProfiles.map((p) => String(p.data?.id || p.id)).filter(Boolean);
        for (const uid of fsProfileIds) {
          allRecipientIds.add(uid);
        }
      }

      const actorJson = JSON.stringify({
        id: 'official_liveconnect',
        username: 'liveconnect',
        display_name: 'LiveConnect',
        avatar_url: '/icon.svg',
        is_verified: true,
      });

      const notifStmt = db.prepare(`
        INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
        VALUES (?, ?, 'official_liveconnect', 'official_chat', 'LiveConnect', ?, ?, ?, 0, ?)
      `);

      // Chunk SQLite inserts (100 rows per transaction) with yields so event loop stays responsive
      const recipientArray = Array.from(allRecipientIds);
      const SQLITE_CHUNK = 100;
      for (let i = 0; i < recipientArray.length; i += SQLITE_CHUNK) {
        const chunk = recipientArray.slice(i, i + SQLITE_CHUNK);
        db.exec('BEGIN');
        try {
          for (const uid of chunk) {
            notifStmt.run(
              `notif_off_${generateId().replace(/-/g, '').slice(0, 16)}`,
              uid,
              previewText,
              messageId,
              actorJson,
              createdAt
            );
          }
          db.exec('COMMIT');
        } catch {
          try {
            db.exec('ROLLBACK');
          } catch {}
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      // Batched Firestore REST notification writes (200 per :commit batch)
      if (idToken && idToken.split('.').length === 3 && recipientArray.length > 0) {
        const writeOps = recipientArray.map((uid) => {
          const notifId = `notif_off_${messageId}_${uid}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
          return {
            docPath: `users/${uid}/notifications/${notifId}`,
            fields: {
              id: notifId,
              userId: uid,
              actorId: 'official_liveconnect',
              actorDisplayName: 'LiveConnect',
              actorUsername: 'liveconnect',
              actorAvatarUrl: '/icon.svg',
              type: 'official_chat',
              title: 'LiveConnect',
              message: previewText,
              referenceId: messageId,
              isRead: false,
              createdAt,
            },
              serverTimestampKeys: ['createdAt'],
          };
        });
        await fsRestCommitBatchWrites(idToken, writeOps);
      }

      const finalDelivered = recipientArray.length;
      const doneIso = new Date().toISOString();
      db.prepare('UPDATE official_messages SET delivered_count = ?, updated_at = ? WHERE id = ? AND is_deleted = 0').run(
        finalDelivered,
        doneIso,
        messageId
      );

      if (idToken && idToken.split('.').length === 3) {
        await fsRestSetOrPatchDoc(
          idToken,
          `official_messages/${messageId}`,
          { deliveredCount: finalDelivered, updatedAt: doneIso },
          { updateMask: ['deliveredCount', 'updatedAt'], timestampKeys: ['updatedAt'] }
        );
      }
    } catch {
      // Non-fatal background fan-out guard
    }
  }

  router.get('/official-chat', requireOfficialChatAccess, async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      if (idToken && idToken.split('.').length === 3) {
        const fsMsgs = await fsRestListAllCollection(idToken, 'official_messages', 500);
        for (const item of fsMsgs) {
          const d = item.data || {};
          const msgId = String(d.id || item.id);
          if (!msgId || d.isDeleted) continue;
          const exists = db.prepare('SELECT id, is_deleted FROM official_messages WHERE id = ?').get(msgId) as
            | { id: string; is_deleted: number }
            | undefined;
          if (!exists) {
            const nowIso = new Date().toISOString();
            db.prepare(`
              INSERT OR IGNORE INTO official_messages (
                id, text, image_url, sender_id, sender_email, sender_role, delivered_count, is_deleted, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            `).run(
              msgId,
              String(d.text || ''),
              d.imageUrl || null,
              String(d.senderId || 'admin'),
              d.senderEmail || null,
              String(d.senderRole || 'super_admin'),
              Number(d.deliveredCount || 0),
              typeof d.createdAt === 'string' ? d.createdAt : nowIso,
              typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
            );
          }
        }
      }

      const rows = db
        .prepare('SELECT * FROM official_messages WHERE is_deleted = 0 ORDER BY created_at DESC LIMIT 200')
        .all();

      return res.json({
        messages: rows.map(formatOfficialRow),
        moderatorsEnabled: isOfficialChatModeratorsEnabled(),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load Official Chat messages' });
    }
  });

  router.post('/official-chat', requireOfficialChatAccess, async (req, res) => {
    try {
      const adminRow = (req as any).adminUserRow as DbUserRow;
      const adminRole = (req as any).adminRole as AdminPanelRole;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { text, imageUrl } = req.body || {};

      const cleanText = String(text || '').trim().slice(0, 4000);
      const cleanImageUrl = imageUrl ? String(imageUrl).trim().slice(0, 1024) : null;

      if (!cleanText && !cleanImageUrl) {
        return res.status(400).json({ error: 'Please enter a message or attach an image.' });
      }

      if (
        cleanImageUrl &&
        !cleanImageUrl.startsWith('/api/media/') &&
        !cleanImageUrl.startsWith('https://') &&
        !cleanImageUrl.startsWith('http://')
      ) {
        return res.status(400).json({ error: 'Invalid image URL. Upload the image first.' });
      }

      const id = `off_${generateId().replace(/-/g, '').slice(0, 18)}`;
      const nowIso = new Date().toISOString();

      const estRow = db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE status NOT IN ('disabled', 'deactivated')")
        .get() as { cnt: number };
      const initialEstimate = Number(estRow?.cnt || 0);

      db.prepare(`
        INSERT INTO official_messages (
          id, text, image_url, sender_id, sender_email, sender_role, delivered_count, is_deleted, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        id,
        cleanText,
        cleanImageUrl,
        adminRow.id,
        adminRow.email,
        adminRole === 'moderator' ? 'moderator' : 'super_admin',
        initialEstimate,
        nowIso,
        nowIso
      );

      await fsRestSetOrPatchDoc(
        idToken,
        `official_messages/${id}`,
        {
          id,
          text: cleanText,
          imageUrl: cleanImageUrl || null,
          senderId: adminRow.id,
          senderEmail: adminRow.email || null,
          senderRole: adminRole === 'moderator' ? 'moderator' : 'super_admin',
          deliveredCount: initialEstimate,
          isDeleted: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        { timestampKeys: ['createdAt', 'updatedAt'] }
      );

      const previewText = cleanText
        ? cleanText.slice(0, 500)
        : '📷 Sent a photo in Official Chat';

      writeAuditLog({
        adminId: adminRow.id,
        targetUserId: 'official_chat',
        action: 'official_chat_sent',
        reason: previewText.slice(0, 180),
        details: {
          messageId: id,
          hasImage: Boolean(cleanImageUrl),
          senderRole: adminRole,
          estimatedRecipients: initialEstimate,
        },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'official_chat',
        action: 'official_chat_sent',
        reason: previewText.slice(0, 180),
      });

      // Fan out push/in-app notifications asynchronously in batches so admin request never blocks
      setImmediate(() => {
        void dispatchOfficialChatNotificationsInBatches({
          messageId: id,
          previewText,
          createdAt: nowIso,
          idToken,
        });
      });

      const createdRow = db.prepare('SELECT * FROM official_messages WHERE id = ?').get(id);
      return res.json({
        success: true,
        message: formatOfficialRow(createdRow),
        estimatedRecipients: initialEstimate,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send Official Chat message' });
    }
  });

  router.delete('/official-chat/:messageId', requireOfficialChatAccess, async (req, res) => {
    try {
      const adminRow = (req as any).adminUserRow as DbUserRow;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { messageId } = req.params;

      const existing = db.prepare('SELECT * FROM official_messages WHERE id = ?').get(messageId) as any;
      if (!existing || existing.is_deleted) {
        return res.status(404).json({ error: 'Official message not found' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        'UPDATE official_messages SET is_deleted = 1, deleted_by = ?, deleted_at = ?, updated_at = ? WHERE id = ?'
      ).run(adminRow.id, nowIso, nowIso, messageId);

      // Remove global notifications linked to this deleted message in SQLite
      db.prepare("DELETE FROM notifications WHERE type = 'official_chat' AND reference_id = ?").run(messageId);

      // Delete Firestore document so it vanishes immediately for all users
      await fsRestDeleteDoc(idToken, `official_messages/${messageId}`);

      const delOfficialReason = existing.text
        ? `Deleted official message: "${String(existing.text).slice(0, 120)}"`
        : 'Deleted official image message for everyone';
      writeAuditLog({
        adminId: adminRow.id,
        targetUserId: 'official_chat',
        action: 'official_chat_deleted',
        reason: delOfficialReason,
        details: { messageId },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'official_chat',
        action: 'official_chat_deleted',
        reason: delOfficialReason,
      });

      return res.json({ success: true, messageId });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete Official Chat message' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 12: BANNED WORDS FILTER (Super Admin)
  // ------------------------------------------------------------------
  router.get('/banned-words', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      if (idToken && idToken.split('.').length === 3) {
        const fsWords = await fsRestListAllCollection(idToken, 'banned_words', 250).catch(() => []);
        const nowIso = new Date().toISOString();
        for (const item of fsWords) {
          const d = item.data || {};
          const wid = String(d.id || item.id);
          const word = String(d.word || '').trim().slice(0, 80);
          if (!wid || word.length < 2) continue;
          const wordLower = String(d.wordLower || word.toLowerCase()).trim().toLowerCase();
          const mode = d.matchMode === 'exact' ? 'exact' : 'substring';
          const act = d.action === 'flag' ? 'flag' : 'block';
          db.prepare(
            `INSERT OR IGNORE INTO banned_words (id, word, word_lower, match_mode, action, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            wid,
            word,
            wordLower,
            mode,
            act,
            typeof d.createdBy === 'string' ? d.createdBy : 'firestore_sync',
            typeof d.createdAt === 'string' ? d.createdAt : nowIso,
            typeof d.updatedAt === 'string' ? d.updatedAt : nowIso
          );
        }
      }
      return res.json({ words: listBannedWords() });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load banned words' });
    }
  });

  router.post('/banned-words', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { word, matchMode, action } = req.body || {};

      const cleanWord = String(word || '').trim().slice(0, 80);
      if (cleanWord.length < 2) {
        return res.status(400).json({ error: 'Word must be at least 2 characters.' });
      }
      const wordLower = cleanWord.toLowerCase();
      const dup = db.prepare('SELECT id FROM banned_words WHERE word_lower = ?').get(wordLower);
      if (dup) {
        return res.status(409).json({ error: 'This word is already in the blocked list.' });
      }

      const id = `bw_${generateId().replace(/-/g, '').slice(0, 16)}`;
      const nowIso = new Date().toISOString();
      const mode = matchMode === 'exact' ? 'exact' : 'substring';
      const act = action === 'flag' ? 'flag' : 'block';

      db.prepare(
        'INSERT INTO banned_words (id, word, word_lower, match_mode, action, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, cleanWord, wordLower, mode, act, adminId, nowIso, nowIso);

      await fsRestSetOrPatchDoc(idToken, `banned_words/${id}`, {
        id,
        word: cleanWord,
        wordLower,
        matchMode: mode,
        action: act,
        createdBy: adminId,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const addBwReason = `Added blocked word "${cleanWord}" (${mode}, ${act})`;
      writeAuditLog({
        adminId,
        targetUserId: 'banned_words',
        action: 'banned_word_added',
        reason: addBwReason,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'banned_words',
        action: 'banned_word_added',
        reason: addBwReason,
      });

      return res.json({ success: true, word: db.prepare('SELECT * FROM banned_words WHERE id = ?').get(id) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to add banned word' });
    }
  });

  router.put('/banned-words/:wordId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { wordId } = req.params;
      const { word, matchMode, action } = req.body || {};

      const existing = db.prepare('SELECT * FROM banned_words WHERE id = ?').get(wordId) as any;
      if (!existing) return res.status(404).json({ error: 'Word not found' });

      const cleanWord = String(word || existing.word).trim().slice(0, 80);
      const wordLower = cleanWord.toLowerCase();
      const conflict = db.prepare('SELECT id FROM banned_words WHERE word_lower = ? AND id != ?').get(wordLower, wordId);
      if (conflict) return res.status(409).json({ error: 'Duplicate blocked word.' });

      const mode = matchMode === 'exact' ? 'exact' : 'substring';
      const act = action === 'flag' ? 'flag' : 'block';
      const nowIso = new Date().toISOString();

      db.prepare(
        'UPDATE banned_words SET word = ?, word_lower = ?, match_mode = ?, action = ?, updated_at = ? WHERE id = ?'
      ).run(cleanWord, wordLower, mode, act, nowIso, wordId);

      await fsRestSetOrPatchDoc(idToken, `banned_words/${wordId}`, {
        id: wordId,
        word: cleanWord,
        wordLower,
        matchMode: mode,
        action: act,
        createdBy: existing.created_by || adminId,
        createdAt: existing.created_at || nowIso,
        updatedAt: nowIso,
      });

      const updBwReason = `Updated blocked word "${cleanWord}" (${mode}, ${act})`;
      writeAuditLog({
        adminId,
        targetUserId: 'banned_words',
        action: 'banned_word_updated',
        reason: updBwReason,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'banned_words',
        action: 'banned_word_updated',
        reason: updBwReason,
      });

      return res.json({ success: true, word: db.prepare('SELECT * FROM banned_words WHERE id = ?').get(wordId) });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update banned word' });
    }
  });

  router.delete('/banned-words/:wordId', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { wordId } = req.params;

      const existing = db.prepare('SELECT * FROM banned_words WHERE id = ?').get(wordId) as any;
      if (!existing) return res.status(404).json({ error: 'Word not found' });

      db.prepare('DELETE FROM banned_words WHERE id = ?').run(wordId);
      await fsRestDeleteDoc(idToken, `banned_words/${wordId}`);

      const delBwReason = `Removed blocked word "${existing.word}"`;
      writeAuditLog({
        adminId,
        targetUserId: 'banned_words',
        action: 'banned_word_removed',
        reason: delBwReason,
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: 'banned_words',
        action: 'banned_word_removed',
        reason: delBwReason,
      });

      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to delete banned word' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 13: ADMIN ROLES MANAGEMENT (Super Admin only)
  // ------------------------------------------------------------------
  router.get('/roles', requireRoles('super_admin'), async (req, res) => {
    const idToken = (req as any).firebaseIdToken as string | null;
    await syncFirestoreSnapshotIfAvailable(idToken, true);
    const staff = db
      .prepare(`
        SELECT u.id, u.email, u.role, u.admin_role, u.is_verified, u.created_at,
               p.username, p.display_name, p.avatar_url,
               CASE WHEN u.pin_hash IS NOT NULL THEN 1 ELSE 0 END as has_pin
        FROM users u
        LEFT JOIN profiles p ON p.id = u.id
        WHERE LOWER(u.email) = ? OR u.admin_role IN ('super_admin', 'moderator', 'support')
        ORDER BY CASE WHEN LOWER(u.email) = ? THEN 0 WHEN u.admin_role = 'moderator' THEN 1 ELSE 2 END, u.updated_at DESC
      `)
      .all(SUPER_ADMIN_EMAIL, SUPER_ADMIN_EMAIL) as any[];

    return res.json({
      staff: staff.map((s) => ({
        ...s,
        admin_role: resolveEffectiveAdminRole(s),
        has_pin: Boolean(s.has_pin),
      })),
    });
  });

  router.post('/roles', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { userId, identifier, role } = req.body || {};

      if (!['none', 'moderator', 'support'].includes(String(role))) {
        return res.status(400).json({ error: 'Role must be "moderator", "support", or "none" (remove).' });
      }

      let target: DbUserRow | undefined;
      if (userId) {
        target = findUserById(String(userId));
      } else if (identifier) {
        const clean = String(identifier).trim().toLowerCase().replace(/^@/, '');
        target = findUserByEmail(clean);
        if (!target) {
          const prof = db
            .prepare('SELECT id FROM profiles WHERE LOWER(username) = ? LIMIT 1')
            .get(clean) as { id: string } | undefined;
          if (prof) target = findUserById(prof.id);
        }
      }

      if (!target) {
        return res.status(404).json({ error: 'User not found. Make sure they have signed in at least once.' });
      }
      if (String(target.email || '').trim().toLowerCase() === SUPER_ADMIN_EMAIL) {
        return res.status(403).json({ error: 'Cannot change or remove the Super Admin role.' });
      }

      const nextAdminRole = role as AdminPanelRole;
      const nextLegacyRole = nextAdminRole === 'moderator' ? 'moderator' : 'user';
      const nowIso = new Date().toISOString();

      db.prepare('UPDATE users SET admin_role = ?, role = ?, updated_at = ? WHERE id = ?').run(
        nextAdminRole,
        nextLegacyRole,
        nowIso,
        target.id
      );

      if (nextAdminRole === 'none') {
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(target.id);
        await fsRestDeleteDoc(idToken, `admins/${target.id}`);
      } else {
        await fsRestSetOrPatchDoc(idToken, `admins/${target.id}`, {
          id: target.id,
          uid: target.id,
          email: target.email,
          role: nextAdminRole,
          assignedBy: getCallerFirestoreUid(req),
          updatedAt: nowIso,
        });
      }

      const roleAction = nextAdminRole === 'none' ? 'admin_role_removed' : 'admin_role_assigned';
      const roleReason =
        nextAdminRole === 'none'
          ? `Removed admin access from ${target.email}`
          : `Assigned role "${nextAdminRole}" to ${target.email}`;
      writeAuditLog({
        adminId,
        targetUserId: target.id,
        action: roleAction,
        reason: roleReason,
        details: { nextAdminRole },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: target.id,
        action: roleAction,
        reason: roleReason,
      });

      return res.json({ success: true, userId: target.id, adminRole: nextAdminRole });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update admin role' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE 15: SUPPORT TICKETS (Super Admin & Support)
  // ------------------------------------------------------------------
  router.get('/tickets', requireRoles('super_admin', 'support'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);
      const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
      const rows = db
        .prepare(`
          SELECT t.*, p.avatar_url, p.username as live_username, p.display_name as live_display_name, u.is_verified
          FROM support_tickets t
          LEFT JOIN profiles p ON p.id = t.user_id
          LEFT JOIN users u ON u.id = t.user_id
          ORDER BY CASE WHEN t.status = 'open' THEN 0 ELSE 1 END, t.updated_at DESC
        `)
        .all() as any[];

      const filteredRows = rows.filter((t) => statusFilter === 'all' || t.status === statusFilter);
      if (idToken && idToken.split('.').length === 3 && filteredRows.length > 0) {
        await Promise.all(
          filteredRows.slice(0, 40).map(async (t) => {
            const fsReplies = await fsRestListCollection(idToken, `support_tickets/${t.id}/replies`, 50).catch(() => []);
            for (const r of fsReplies) {
              const d = r.data || {};
              const rid = String(d.id || r.id);
              if (!rid || !d.message) continue;
              db.prepare(`
                INSERT OR IGNORE INTO support_ticket_replies (id, ticket_id, sender_id, sender_role, sender_name, message, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
              `).run(
                rid,
                t.id,
                String(d.senderId || 'admin'),
                String(d.senderRole || 'admin'),
                String(d.senderName || 'LiveConnect Support'),
                String(d.message),
                typeof d.createdAt === 'string' ? d.createdAt : new Date().toISOString()
              );
            }
          })
        );
      }

      const tickets = filteredRows.map((t) => {
        const replies = db
          .prepare('SELECT * FROM support_ticket_replies WHERE ticket_id = ? ORDER BY created_at ASC')
          .all(t.id);
        return {
          ...t,
          username: t.live_username || t.username || 'user',
          display_name: t.live_display_name || t.display_name || t.user_email || 'User',
          is_verified: Boolean(t.is_verified),
          replies,
        };
      });

      return res.json({ tickets });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load support tickets' });
    }
  });

  router.post('/tickets/:ticketId/reply', requireRoles('super_admin', 'support'), async (req, res) => {
    try {
      const adminRow = (req as any).adminUserRow as DbUserRow;
      const adminRole = (req as any).adminRole as AdminPanelRole;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const { ticketId } = req.params;
      const { message, closeTicket } = req.body || {};

      const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as any;
      if (!ticket) return res.status(404).json({ error: 'Support ticket not found' });

      const cleanMsg = String(message || '').trim().slice(0, 2000);
      if (!cleanMsg) return res.status(400).json({ error: 'Reply message is required.' });

      const replyId = `trep_${generateId().replace(/-/g, '').slice(0, 18)}`;
      const notifId = `notif_sup_${generateId().replace(/-/g, '').slice(0, 16)}`;
      const nowIso = new Date().toISOString();
      const senderName = adminRole === 'super_admin' ? 'LiveConnect Admin' : 'LiveConnect Support';

      db.prepare(
        'INSERT INTO support_ticket_replies (id, ticket_id, sender_id, sender_role, sender_name, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(replyId, ticketId, adminRow.id, 'admin', senderName, cleanMsg, nowIso);

      const nextStatus = closeTicket ? 'closed' : ticket.status;
      db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        nowIso,
        ticketId
      );

      // Notify user in-app about support reply
      db.prepare(`
        INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
        VALUES (?, ?, ?, 'support_reply', ?, ?, ?, ?, 0, ?)
      `).run(
        notifId,
        ticket.user_id,
        adminRow.id,
        `Support Reply: ${ticket.subject}`,
        cleanMsg.slice(0, 500),
        ticketId,
        JSON.stringify({ id: adminRow.id, username: 'support', display_name: senderName, avatar_url: null }),
        nowIso
      );

      await Promise.all([
        fsRestSetOrPatchDoc(
          idToken,
          `support_tickets/${ticketId}/replies/${replyId}`,
          {
            id: replyId,
            ticketId,
            senderId: fbUid,
            senderRole: 'admin',
            senderName,
            message: cleanMsg,
            createdAt: nowIso,
          },
          { timestampKeys: [] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `support_tickets/${ticketId}`,
          { status: nextStatus, updatedAt: nowIso },
          { updateMask: ['status', 'updatedAt'], timestampKeys: [] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${ticket.user_id}/notifications/${notifId}`,
          {
            id: notifId,
            userId: ticket.user_id,
            actorId: fbUid,
            actorDisplayName: senderName,
            actorUsername: 'support',
            actorAvatarUrl: '/icon.svg',
            type: 'support_reply',
            title: `Support Reply: ${ticket.subject}`,
            message: cleanMsg.slice(0, 500),
            referenceId: ticketId,
            isRead: false,
          },
          { serverTimestampKeys: ['createdAt'] }
        ),
      ]);

      const supReason = `Replied to support ticket "${ticket.subject}"`;
      writeAuditLog({
        adminId: adminRow.id,
        targetUserId: ticket.user_id,
        action: 'support_ticket_reply',
        reason: supReason,
        details: { ticketId, closed: Boolean(closeTicket) },
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: ticket.user_id,
        action: 'support_ticket_reply',
        reason: supReason,
      });

      const replies = db
        .prepare('SELECT * FROM support_ticket_replies WHERE ticket_id = ? ORDER BY created_at ASC')
        .all(ticketId);

      return res.json({
        success: true,
        ticket: { ...db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId), replies },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to reply to ticket' });
    }
  });

  router.patch('/tickets/:ticketId/status', requireRoles('super_admin', 'support'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { ticketId } = req.params;
      const { status } = req.body || {};

      if (status !== 'open' && status !== 'closed') {
        return res.status(400).json({ error: 'status must be open or closed' });
      }

      const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as any;
      if (!ticket) return res.status(404).json({ error: 'Support ticket not found' });

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso, ticketId);
      await fsRestSetOrPatchDoc(
        idToken,
        `support_tickets/${ticketId}`,
        { status, updatedAt: nowIso },
        { updateMask: ['status', 'updatedAt'], timestampKeys: [] }
      );

      const tktAction = status === 'closed' ? 'support_ticket_closed' : 'support_ticket_reopened';
      const tktReason = `Marked ticket "${ticket.subject}" as ${status}`;
      writeAuditLog({
        adminId,
        targetUserId: ticket.user_id,
        action: tktAction,
        reason: tktReason,
        details: { ticketId },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: ticket.user_id,
        action: tktAction,
        reason: tktReason,
      });

      return res.json({ success: true, status });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update ticket status' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE: VERIFICATION REQUESTS (Super Admin & Moderator)
  // ------------------------------------------------------------------
  async function pushVerificationNotification(params: {
    userId: string;
    type: 'verification_approved' | 'verification_rejected';
    title: string;
    message: string;
    requestId: string;
    idToken: string | null;
  }) {
    const notifId = generateId();
    const nowIso = new Date().toISOString();
    const actorPayload = {
      id: 'official_liveconnect',
      username: 'liveconnect',
      display_name: 'LiveConnect',
      avatar_url: '/icon.svg',
      is_verified: true,
    };

    try {
      db.prepare(`
        INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
        VALUES (?, ?, 'official_liveconnect', ?, ?, ?, ?, ?, 0, ?)
      `).run(
        notifId,
        params.userId,
        params.type,
        params.title,
        params.message,
        params.requestId,
        JSON.stringify(actorPayload),
        nowIso
      );
    } catch {}

    await fsRestSetOrPatchDoc(
      params.idToken,
      `users/${params.userId}/notifications/${notifId}`,
      {
        id: notifId,
        userId: params.userId,
        actorId: 'official_liveconnect',
        actorDisplayName: 'LiveConnect',
        actorUsername: 'liveconnect',
        actorAvatarUrl: '/icon.svg',
        type: params.type,
        title: params.title,
        message: params.message,
        referenceId: params.requestId,
        isRead: false,
      },
      { serverTimestampKeys: ['createdAt'] }
    ).catch(() => false);
  }

  router.get('/verification-requests', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);

      const statusFilter = String(req.query.status || 'pending').trim().toLowerCase();
      const whereClause =
        statusFilter !== 'all' && ['pending', 'approved', 'rejected'].includes(statusFilter)
          ? 'WHERE vr.status = ?'
          : '';
      const params = whereClause ? [statusFilter] : [];

      const rows = db
        .prepare(`
          SELECT vr.*,
                 u.email as user_email, u.status as user_status, u.is_verified as user_is_verified,
                 p.username as user_username, p.display_name as user_display_name, p.avatar_url as user_avatar_url
          FROM verification_requests vr
          LEFT JOIN users u ON u.id = vr.user_id
          LEFT JOIN profiles p ON p.id = vr.user_id
          ${whereClause}
          ORDER BY vr.created_at DESC
          LIMIT 250
        `)
        .all(...params) as any[];

      const requests = rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        fullName: r.full_name,
        reason: r.reason,
        link: r.link || null,
        status: r.status,
        rejectionReason: r.rejection_reason || null,
        reviewedBy: r.reviewed_by || null,
        reviewedAt: r.reviewed_at || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        user: {
          id: r.user_id,
          email: r.user_email || null,
          username: r.user_username || 'user',
          displayName: r.user_display_name || r.full_name || 'User',
          avatarUrl: r.user_avatar_url || null,
          status: r.user_status || 'active',
          isVerified: Boolean(r.user_is_verified),
        },
      }));

      return res.json({ requests });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load verification requests' });
    }
  });

  router.post('/verification-requests/:requestId/approve', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { requestId } = req.params;

      const reqRow = db.prepare('SELECT * FROM verification_requests WHERE id = ? LIMIT 1').get(requestId) as any;
      if (!reqRow) return res.status(404).json({ error: 'Verification request not found' });
      if (reqRow.status !== 'pending') {
        return res.status(409).json({ error: `Request is already ${reqRow.status}.` });
      }

      const targetUser = findUserById(reqRow.user_id);
      if (!targetUser) return res.status(404).json({ error: 'Applicant user not found' });

      const nowIso = new Date().toISOString();

      db.prepare(`
        UPDATE verification_requests
        SET status = 'approved', rejection_reason = NULL, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(adminId, nowIso, nowIso, requestId);

      db.prepare('UPDATE users SET is_verified = 1, updated_at = ? WHERE id = ?').run(nowIso, reqRow.user_id);
      db.prepare('UPDATE profiles SET is_verified = 1, updated_at = ? WHERE id = ?').run(nowIso, reqRow.user_id);
      deps.refreshProfileCache?.(reqRow.user_id);

      await Promise.all([
        fsRestSetOrPatchDoc(
          idToken,
          `verification_requests/${requestId}`,
          {
            status: 'approved',
            rejectionReason: null,
            reviewedBy: adminId,
          },
          {
            updateMask: ['status', 'rejectionReason', 'reviewedBy'],
            serverTimestampKeys: ['reviewedAt', 'updatedAt'],
          }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `public_profiles/${reqRow.user_id}`,
          { isVerified: true },
          { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
        ),
        fsRestSetOrPatchDoc(
          idToken,
          `users/${reqRow.user_id}/private/info`,
          { isVerified: true },
          { updateMask: ['isVerified'], serverTimestampKeys: ['updatedAt'] }
        ),
      ]);

      await pushVerificationNotification({
        userId: reqRow.user_id,
        type: 'verification_approved',
        title: 'Verification Approved',
        message: 'Congratulations! Your account has been verified and your blue badge is now visible across LiveConnect.',
        requestId,
        idToken,
      });

      const appReason = `Approved verification request from ${reqRow.full_name}`;
      writeAuditLog({
        adminId,
        targetUserId: reqRow.user_id,
        action: 'verification_request_approved',
        reason: appReason,
        details: { requestId, fullName: reqRow.full_name },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: reqRow.user_id,
        action: 'verification_request_approved',
        reason: appReason,
      });

      return res.json({ success: true, status: 'approved', userId: reqRow.user_id });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to approve verification request' });
    }
  });

  router.post('/verification-requests/:requestId/reject', requireRoles('super_admin', 'moderator'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const { requestId } = req.params;
      const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';

      const reqRow = db.prepare('SELECT * FROM verification_requests WHERE id = ? LIMIT 1').get(requestId) as any;
      if (!reqRow) return res.status(404).json({ error: 'Verification request not found' });
      if (reqRow.status !== 'pending') {
        return res.status(409).json({ error: `Request is already ${reqRow.status}.` });
      }

      const nowIso = new Date().toISOString();
      const rejectionReason = rawReason || null;

      db.prepare(`
        UPDATE verification_requests
        SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(rejectionReason, adminId, nowIso, nowIso, requestId);

      await fsRestSetOrPatchDoc(
        idToken,
        `verification_requests/${requestId}`,
        {
          status: 'rejected',
          rejectionReason,
          reviewedBy: adminId,
        },
        {
          updateMask: ['status', 'rejectionReason', 'reviewedBy'],
          serverTimestampKeys: ['reviewedAt', 'updatedAt'],
        }
      );

      const notifMsg = rejectionReason
        ? `Your verification request was not approved. Reason: ${rejectionReason}. You can apply again after 14 days.`
        : 'Your verification request was not approved at this time. You can apply again after 14 days.';

      await pushVerificationNotification({
        userId: reqRow.user_id,
        type: 'verification_rejected',
        title: 'Verification Request Update',
        message: notifMsg,
        requestId,
        idToken,
      });

      const rejReason = rejectionReason || `Rejected verification request from ${reqRow.full_name}`;
      writeAuditLog({
        adminId,
        targetUserId: reqRow.user_id,
        action: 'verification_request_rejected',
        reason: rejReason,
        details: { requestId, fullName: reqRow.full_name, rejectionReason },
      });
      mirrorAuditLogToFirestore(idToken, getCallerFirestoreUid(req), {
        targetUserId: reqRow.user_id,
        action: 'verification_request_rejected',
        reason: rejReason,
      });

      return res.json({ success: true, status: 'rejected', rejectionReason });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to reject verification request' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE: BROADCAST IN-APP NOTIFICATIONS TO ALL USERS (Super Admin)
  // ------------------------------------------------------------------
  async function dispatchBroadcastNotificationsInBatches(params: {
    announcementId: string;
    title: string;
    message: string;
    createdAt: string;
    idToken: string | null;
  }) {
    const { announcementId, title, message, createdAt, idToken } = params;
    try {
      const sqliteUsers = db
        .prepare("SELECT id FROM users WHERE status NOT IN ('disabled', 'deactivated')")
        .all() as Array<{ id: string }>;
      const allRecipientIds = new Set<string>(sqliteUsers.map((u) => u.id).filter(Boolean));

      if (idToken && idToken.split('.').length === 3) {
        const fsProfiles = await fsRestListAllCollection(idToken, 'public_profiles', 5000);
        for (const p of fsProfiles) {
          const uid = String(p.data?.id || p.id);
          if (uid) allRecipientIds.add(uid);
        }
      }

      const actorJson = JSON.stringify({
        id: 'official_liveconnect',
        username: 'liveconnect',
        display_name: 'LiveConnect',
        avatar_url: '/icon.svg',
        is_verified: true,
      });

      const notifStmt = db.prepare(`
        INSERT INTO notifications (id, user_id, actor_id, type, title, message, reference_id, actor_json, is_read, created_at)
        VALUES (?, ?, 'official_liveconnect', 'announcement', ?, ?, ?, ?, 0, ?)
      `);

      const recipientArray = Array.from(allRecipientIds);
      const SQLITE_CHUNK = 100;
      for (let i = 0; i < recipientArray.length; i += SQLITE_CHUNK) {
        const chunk = recipientArray.slice(i, i + SQLITE_CHUNK);
        db.exec('BEGIN');
        try {
          for (const uid of chunk) {
            notifStmt.run(
              `notif_ann_${generateId().replace(/-/g, '').slice(0, 16)}`,
              uid,
              title.slice(0, 160),
              message.slice(0, 1000),
              announcementId,
              actorJson,
              createdAt
            );
          }
          db.exec('COMMIT');
        } catch {
          try {
            db.exec('ROLLBACK');
          } catch {}
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      if (idToken && idToken.split('.').length === 3 && recipientArray.length > 0) {
        const writeOps = recipientArray.map((uid) => {
          const notifId = `notif_ann_${announcementId}_${uid}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
          return {
            docPath: `users/${uid}/notifications/${notifId}`,
            fields: {
              id: notifId,
              userId: uid,
              actorId: 'official_liveconnect',
              actorDisplayName: 'LiveConnect',
              actorUsername: 'liveconnect',
              actorAvatarUrl: '/icon.svg',
              type: 'announcement',
              title: title.slice(0, 160),
              message: message.slice(0, 1000),
              referenceId: announcementId,
              isRead: false,
              createdAt,
            },
              serverTimestampKeys: ['createdAt'],
          };
        });
        await fsRestCommitBatchWrites(idToken, writeOps);
      }
    } catch {
      // Non-fatal background fan-out guard
    }
  }

  router.get('/broadcasts', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      await syncFirestoreSnapshotIfAvailable(idToken);
      const estRow = db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE status NOT IN ('disabled', 'deactivated')")
        .get() as { cnt: number };
      const rows = db
        .prepare('SELECT id, title, message, created_by as createdBy, created_by_email as createdByEmail, created_at as createdAt FROM announcements ORDER BY created_at DESC LIMIT 100')
        .all();
      return res.json({
        broadcasts: rows,
        estimatedRecipients: Number(estRow?.cnt || 0),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load broadcasts' });
    }
  });

  router.post('/broadcasts', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminRow = (req as any).adminUserRow as DbUserRow;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const cleanTitle = String(req.body?.title || '').trim().slice(0, 160);
      const cleanMessage = String(req.body?.message || '').trim().slice(0, 1000);

      if (cleanTitle.length < 2) {
        return res.status(400).json({ error: 'Title must be at least 2 characters.' });
      }
      if (cleanMessage.length < 2) {
        return res.status(400).json({ error: 'Message must be at least 2 characters.' });
      }

      const id = `ann_${generateId().replace(/-/g, '').slice(0, 18)}`;
      const nowIso = new Date().toISOString();

      db.prepare(
        'INSERT INTO announcements (id, title, message, created_by, created_by_email, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(id, cleanTitle, cleanMessage, adminRow.id, adminRow.email || null, nowIso);

      await fsRestSetOrPatchDoc(idToken, `announcements/${id}`, {
        id,
        title: cleanTitle,
        message: cleanMessage,
        createdBy: fbUid,
        createdByEmail: adminRow.email || null,
        createdAt: nowIso,
      });

      const estRow = db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE status NOT IN ('disabled', 'deactivated')")
        .get() as { cnt: number };
      const estimatedRecipients = Number(estRow?.cnt || 0);

      writeAuditLog({
        adminId: adminRow.id,
        targetUserId: 'all_users',
        action: 'broadcast_notification_sent',
        reason: `${cleanTitle}: ${cleanMessage.slice(0, 120)}`,
        details: { announcementId: id, estimatedRecipients },
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: 'all_users',
        action: 'broadcast_notification_sent',
        reason: `${cleanTitle}: ${cleanMessage.slice(0, 120)}`,
      });

      setImmediate(() => {
        void dispatchBroadcastNotificationsInBatches({
          announcementId: id,
          title: cleanTitle,
          message: cleanMessage,
          createdAt: nowIso,
          idToken,
        });
      });

      return res.json({
        success: true,
        broadcast: {
          id,
          title: cleanTitle,
          message: cleanMessage,
          createdBy: adminRow.id,
          createdByEmail: adminRow.email || null,
          createdAt: nowIso,
        },
        estimatedRecipients,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send broadcast notification' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE: APP UPDATE POPUP ON/OFF CONFIG (Super Admin)
  // ------------------------------------------------------------------
  router.get('/app-update', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      if (idToken) {
        const fsDoc = await fsRestGetDoc(idToken, 'app_config/app_update').catch(() => null);
        if (fsDoc) {
          const clean = sanitizeAppUpdateConfig(fsDoc);
          setAppSetting('app_update_config', JSON.stringify(clean), String(fsDoc.updatedBy || 'firestore_sync'));
        }
      }
      const raw = getAppSetting('app_update_config', '');
      let parsed = DEFAULT_APP_UPDATE_CONFIG;
      if (raw) {
        try {
          parsed = sanitizeAppUpdateConfig(JSON.parse(raw));
        } catch {}
      }
      return res.json({ config: parsed });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load app update config' });
    }
  });

  router.post('/app-update', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const rawUrl = String(req.body?.downloadUrl || '').trim();
      if (rawUrl && !sanitizeSafeHttpUrl(rawUrl)) {
        return res.status(400).json({ error: 'Download URL must start with http:// or https://.' });
      }
      const clean = sanitizeAppUpdateConfig(req.body);
      const nowIso = new Date().toISOString();
      setAppSetting('app_update_config', JSON.stringify(clean), adminId);

      await fsRestSetOrPatchDoc(idToken, 'app_config/app_update', {
        ...clean,
        updatedBy: fbUid,
        updatedAt: nowIso,
      });

      const reason = clean.enabled
        ? `Enabled App Update popup (v${clean.latestVersion || 'latest'}${clean.forceUpdate ? ', forced' : ''})`
        : 'Disabled App Update popup';
      writeAuditLog({
        adminId,
        targetUserId: 'app_update_config',
        action: 'app_update_config_updated',
        reason,
        details: clean,
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: 'app_update_config',
        action: 'app_update_config_updated',
        reason,
      });

      return res.json({ success: true, config: clean });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save app update config' });
    }
  });

  // ------------------------------------------------------------------
  // FEATURE: ADMIN CHAT THEMES MANAGER (Super Admin)
  // ------------------------------------------------------------------
  router.get('/chat-themes', requireRoles('super_admin'), async (req, res) => {
    try {
      const idToken = (req as any).firebaseIdToken as string | null;
      if (idToken) {
        const fsDoc = await fsRestGetDoc(idToken, 'app_config/chat_themes').catch(() => null);
        if (fsDoc) {
          const clean = sanitizeChatThemesConfig(fsDoc);
          setAppSetting('chat_themes_config', JSON.stringify(clean), String(fsDoc.updatedBy || 'firestore_sync'));
        }
      }
      const raw = getAppSetting('chat_themes_config', '');
      let parsed = { customThemes: [] as any[], disabledThemeIds: [] as string[] };
      if (raw) {
        try {
          parsed = sanitizeChatThemesConfig(JSON.parse(raw));
        } catch {}
      }
      return res.json(parsed);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load chat themes config' });
    }
  });

  router.post('/chat-themes', requireRoles('super_admin'), async (req, res) => {
    try {
      const adminId = (req as any).adminUserId as string;
      const idToken = (req as any).firebaseIdToken as string | null;
      const fbUid = getCallerFirestoreUid(req);
      const clean = sanitizeChatThemesConfig(req.body);
      const nowIso = new Date().toISOString();

      setAppSetting('chat_themes_config', JSON.stringify(clean), adminId);
      await fsRestSetOrPatchDoc(idToken, 'app_config/chat_themes', {
        customThemes: clean.customThemes,
        disabledThemeIds: clean.disabledThemeIds,
        updatedBy: fbUid,
        updatedAt: nowIso,
      });

      const reason = `Updated chat themes (${clean.customThemes.length} custom, ${clean.disabledThemeIds.length} disabled)`;
      writeAuditLog({
        adminId,
        targetUserId: 'chat_themes_config',
        action: 'chat_themes_updated',
        reason,
        details: {
          customCount: clean.customThemes.length,
          disabledCount: clean.disabledThemeIds.length,
        },
      });
      mirrorAuditLogToFirestore(idToken, fbUid, {
        targetUserId: 'chat_themes_config',
        action: 'chat_themes_updated',
        reason,
      });

      return res.json({ success: true, ...clean });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save chat themes config' });
    }
  });

  return router;
}
