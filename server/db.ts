import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DEFAULT_BUBBLE_ID, isValidBubbleId } from '../src/lib/chatBubbles';

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'liveconnect.db');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export const db = new DatabaseSync(DB_PATH);

// Enable WAL mode & foreign-key safety
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT,
    email_confirmed INTEGER DEFAULT 0,
    phone TEXT,
    user_metadata TEXT,
    banned_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS revoked_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    revoked_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_revoked_sessions_user ON revoked_sessions(user_id);

  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    bio TEXT,
    gender TEXT,
    country TEXT,
    email TEXT,
    phone_number TEXT,
    cloudinary_public_id TEXT,
    b2_file_id TEXT,
    b2_file_name TEXT,
    is_online INTEGER DEFAULT 0,
    last_seen TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_profiles_username ON profiles(username);

  CREATE TABLE IF NOT EXISTS user_otps (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    otp_code TEXT NOT NULL,
    type TEXT DEFAULT 'signup',
    verified INTEGER DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_otps_email ON user_otps(email);

  CREATE TABLE IF NOT EXISTS follows (
    follower_id TEXT NOT NULL,
    following_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (follower_id, following_id)
  );
  CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id);
  CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);

  CREATE TABLE IF NOT EXISTS blocked_users (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );
  CREATE INDEX IF NOT EXISTS idx_blocked_blocker ON blocked_users(blocker_id);
  CREATE INDEX IF NOT EXISTS idx_blocked_blocked ON blocked_users(blocked_id);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT,
    description TEXT,
    avatar_url TEXT,
    owner_id TEXT,
    pinned_message_id TEXT,
    removed_members_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT DEFAULT 'member',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id);

  CREATE TABLE IF NOT EXISTS deleted_conversations (
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, conversation_id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT NOT NULL,
    reply_to_message_id TEXT,
    reactions_json TEXT,
    mentions_json TEXT,
    media_type TEXT,
    cloudinary_public_id TEXT,
    b2_file_id TEXT,
    b2_file_name TEXT,
    is_read INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

  CREATE TABLE IF NOT EXISTS message_reads (
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_msg_reads_msg ON message_reads(message_id);

  CREATE TABLE IF NOT EXISTS deleted_messages (
    message_id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    caller_id TEXT NOT NULL,
    callee_id TEXT NOT NULL,
    call_type TEXT NOT NULL,
    status TEXT NOT NULL,
    room_name TEXT,
    caller_device_id TEXT,
    callee_device_id TEXT,
    started_at TEXT NOT NULL,
    answered_at TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls(caller_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_calls_callee ON calls(callee_id, created_at);

  CREATE TABLE IF NOT EXISTS deleted_calls (
    user_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, call_id)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    actor_id TEXT,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    reference_id TEXT,
    actor_json TEXT,
    is_read INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);

  CREATE TABLE IF NOT EXISTS problem_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT DEFAULT 'submitted',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    reported_user_id TEXT NOT NULL,
    reported_username TEXT,
    reported_display_name TEXT,
    category TEXT NOT NULL,
    details TEXT,
    source TEXT NOT NULL DEFAULT 'profile',
    conversation_id TEXT,
    also_blocked INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    admin_id TEXT,
    admin_note TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_reports_reporter ON user_reports(reporter_id);
  CREATE INDEX IF NOT EXISTS idx_user_reports_reported ON user_reports(reported_user_id);
  CREATE INDEX IF NOT EXISTS idx_user_reports_status ON user_reports(status, created_at);

  CREATE TABLE IF NOT EXISTS media_files (
    id TEXT PRIMARY KEY,
    mime_type TEXT NOT NULL,
    file_name TEXT,
    size INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    mp3_path TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS media_assets (
    asset_key TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    provider TEXT,
    category TEXT,
    resource_type TEXT,
    url TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_media_assets_owner ON media_assets(owner_user_id);

  CREATE TABLE IF NOT EXISTS bans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    admin_id TEXT,
    action_type TEXT NOT NULL,
    status_applied TEXT NOT NULL,
    reason TEXT NOT NULL,
    rule_broken TEXT NOT NULL,
    severity TEXT NOT NULL,
    strike_number INTEGER NOT NULL DEFAULT 0,
    duration_days INTEGER,
    ban_until TEXT,
    scheduled_deletion_at TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bans_user ON bans(user_id);
  CREATE INDEX IF NOT EXISTS idx_bans_status ON bans(status_applied, is_active);

  CREATE TABLE IF NOT EXISTS appeals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ban_id TEXT,
    reason TEXT NOT NULL,
    verification_doc_url TEXT,
    verification_doc_name TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    admin_id TEXT,
    admin_note TEXT,
    decision_due_at TEXT NOT NULL,
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_appeals_user ON appeals(user_id);
  CREATE INDEX IF NOT EXISTS idx_appeals_status ON appeals(status);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(target_user_id);
  CREATE INDEX IF NOT EXISTS idx_audit_admin ON audit_logs(admin_id);

  CREATE TABLE IF NOT EXISTS banned_identifiers (
    id TEXT PRIMARY KEY,
    identifier_type TEXT NOT NULL,
    identifier_value TEXT NOT NULL,
    user_id TEXT NOT NULL,
    ban_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(identifier_type, identifier_value)
  );
  CREATE INDEX IF NOT EXISTS idx_banned_id_lookup ON banned_identifiers(identifier_type, identifier_value);

  -- ==========================================
  -- FAMILY GROUP TABLES
  -- ==========================================
  CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    photo_url TEXT,
    owner_id TEXT NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 1,
    max_members INTEGER NOT NULL DEFAULT 5000,
    join_approval_required INTEGER NOT NULL DEFAULT 1,
    only_admins_can_send INTEGER NOT NULL DEFAULT 0,
    invite_code TEXT,
    invite_link_enabled INTEGER NOT NULL DEFAULT 1,
    pinned_messages_json TEXT NOT NULL DEFAULT '[]',
    last_message_id TEXT,
    last_message_text TEXT,
    last_message_sender_id TEXT,
    last_message_sender_name TEXT,
    last_message_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_families_invite_code ON families(invite_code);

  CREATE TABLE IF NOT EXISTS family_members (
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'active',
    relation_tag TEXT,
    display_name TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    muted_until TEXT,
    is_muted_always INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT,
    cleared_at TEXT,
    joined_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    removed_at TEXT,
    removed_by TEXT,
    PRIMARY KEY (family_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_family_members_family_status ON family_members(family_id, status, display_name);
  CREATE INDEX IF NOT EXISTS idx_family_members_user_status ON family_members(user_id, status, updated_at);

  CREATE TABLE IF NOT EXISTS family_requests (
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    invite_code TEXT,
    created_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by TEXT,
    PRIMARY KEY (family_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_family_requests_family_status ON family_requests(family_id, status, created_at);

  CREATE TABLE IF NOT EXISTS family_invites (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    family_name TEXT NOT NULL,
    family_photo_url TEXT,
    inviter_id TEXT NOT NULL,
    inviter_name TEXT NOT NULL,
    invitee_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_family_invites_invitee ON family_invites(invitee_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_family_invites_family ON family_invites(family_id, status);

  CREATE TABLE IF NOT EXISTS family_invite_daily_limits (
    user_id TEXT NOT NULL,
    day_key TEXT NOT NULL,
    invite_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day_key)
  );

  CREATE TABLE IF NOT EXISTS family_messages (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    sender_username TEXT,
    sender_avatar TEXT,
    sender_role TEXT,
    sender_relation_tag TEXT,
    type TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL,
    media_url TEXT,
    media_type TEXT,
    cloudinary_public_id TEXT,
    b2_file_id TEXT,
    b2_file_name TEXT,
    reply_to_message_id TEXT,
    reply_to_json TEXT,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    reactions_json TEXT NOT NULL DEFAULT '{}',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_by TEXT,
    deleted_by_role TEXT,
    safe_checkin_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_family_messages_family_created ON family_messages(family_id, created_at);

  CREATE TABLE IF NOT EXISTS family_message_reads (
    message_id TEXT NOT NULL,
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    display_name TEXT,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_family_reads_family_msg ON family_message_reads(family_id, message_id);

  CREATE TABLE IF NOT EXISTS family_typing_status (
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (family_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS family_polls (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    allow_multiple INTEGER NOT NULL DEFAULT 0,
    votes_json TEXT NOT NULL DEFAULT '{}',
    is_closed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_family_polls_family ON family_polls(family_id, created_at);

  CREATE TABLE IF NOT EXISTS family_events (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    starts_at TEXT NOT NULL,
    rsvps_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_family_events_family ON family_events(family_id, starts_at);

  CREATE TABLE IF NOT EXISTS family_lists (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    items_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_family_lists_family ON family_lists(family_id, updated_at);

  CREATE TABLE IF NOT EXISTS family_albums (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    uploader_id TEXT NOT NULL,
    uploader_name TEXT NOT NULL DEFAULT '',
    uploader_avatar_url TEXT,
    media_url TEXT NOT NULL,
    cloudinary_public_id TEXT,
    b2_file_id TEXT,
    caption TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_family_albums_family ON family_albums(family_id, created_at);

  CREATE TABLE IF NOT EXISTS deleted_accounts (
    user_id TEXT PRIMARY KEY,
    email TEXT,
    deleted_by TEXT NOT NULL,
    reason TEXT,
    deleted_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    admin_role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_activity_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(user_id);

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS banned_words (
    id TEXT PRIMARY KEY,
    word TEXT NOT NULL,
    word_lower TEXT UNIQUE NOT NULL,
    match_mode TEXT NOT NULL DEFAULT 'substring',
    action TEXT NOT NULL DEFAULT 'block',
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_banned_words_lower ON banned_words(word_lower);

  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_by_email TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at);

  CREATE TABLE IF NOT EXISTS official_messages (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    sender_id TEXT NOT NULL,
    sender_email TEXT,
    sender_role TEXT NOT NULL DEFAULT 'super_admin',
    delivered_count INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_by TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_official_messages_created ON official_messages(created_at);

  CREATE TABLE IF NOT EXISTS official_chat_user_state (
    user_id TEXT PRIMARY KEY,
    cleared_at TEXT,
    last_read_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS official_chat_user_deleted (
    user_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, message_id)
  );

  CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    user_email TEXT,
    username TEXT,
    display_name TEXT,
    category TEXT NOT NULL DEFAULT 'general',
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tickets_user ON support_tickets(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_tickets_status ON support_tickets(status, updated_at);

  CREATE TABLE IF NOT EXISTS support_ticket_replies (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_role TEXT NOT NULL DEFAULT 'user',
    sender_name TEXT NOT NULL DEFAULT 'Support',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ticket_replies_ticket ON support_ticket_replies(ticket_id, created_at);

  CREATE TABLE IF NOT EXISTS user_warnings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    admin_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    rule_broken TEXT NOT NULL DEFAULT 'community_guidelines',
    acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_warnings_user ON user_warnings(user_id, created_at);

  CREATE TABLE IF NOT EXISTS activity_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    user_id TEXT,
    family_id TEXT,
    call_type TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_activity_events_type_created ON activity_events(event_type, created_at);

  CREATE TABLE IF NOT EXISTS verification_requests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    reason TEXT NOT NULL,
    link TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by TEXT,
    rejection_reason TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_verif_req_user ON verification_requests(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_verif_req_status ON verification_requests(status, created_at);

  CREATE TABLE IF NOT EXISTS follow_requests (
    requester_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    PRIMARY KEY (requester_id, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_follow_requests_target ON follow_requests(target_id, status);
  CREATE INDEX IF NOT EXISTS idx_follow_requests_requester ON follow_requests(requester_id, status);

  CREATE TABLE IF NOT EXISTS friendships (
    user_a TEXT NOT NULL,
    user_b TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_a, user_b)
  );
  CREATE INDEX IF NOT EXISTS idx_friendships_a ON friendships(user_a);
  CREATE INDEX IF NOT EXISTS idx_friendships_b ON friendships(user_b);

  CREATE TABLE IF NOT EXISTS friend_requests (
    requester_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    PRIMARY KEY (requester_id, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_friend_requests_target ON friend_requests(target_id, status);
  CREATE INDEX IF NOT EXISTS idx_friend_requests_requester ON friend_requests(requester_id, status);

  CREATE TABLE IF NOT EXISTS friend_request_resolutions (
    user_id TEXT NOT NULL,
    peer_id TEXT NOT NULL,
    action TEXT NOT NULL,
    resolved_at TEXT NOT NULL,
    PRIMARY KEY (user_id, peer_id)
  );
  CREATE INDEX IF NOT EXISTS idx_friend_resolutions_user ON friend_request_resolutions(user_id, resolved_at);

  CREATE TABLE IF NOT EXISTS dismissed_suggestions (
    user_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_dismissed_suggestions_user ON dismissed_suggestions(user_id);

  CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    credential_id TEXT UNIQUE NOT NULL,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);

  CREATE TABLE IF NOT EXISTS webauthn_challenges (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    challenge TEXT NOT NULL,
    type TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_exp ON webauthn_challenges(expires_at);

  CREATE TABLE IF NOT EXISTS security_alerts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT,
    device_label TEXT,
    city TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_security_alerts_user ON security_alerts(user_id, created_at);

  CREATE TABLE IF NOT EXISTS user_security (
    user_id TEXT PRIMARY KEY,
    two_step_enabled INTEGER NOT NULL DEFAULT 0,
    two_step_method TEXT NULL,
    totp_secret_enc TEXT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS backup_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    code_enc TEXT,
    used_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_backup_codes_user ON backup_codes(user_id);

  CREATE TABLE IF NOT EXISTS step_up_link_challenges (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    email TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    verified_at TEXT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_step_up_links_user ON step_up_link_challenges(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_step_up_links_exp ON step_up_link_challenges(expires_at);
`);

export const SUPER_ADMIN_EMAIL = 'ravikantsharma92547@gmail.com';
export type AdminPanelRole = 'none' | 'super_admin' | 'moderator' | 'support';

// Safe idempotent column migrations for existing SQLite databases
function ensureColumn(tableName: string, columnName: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

ensureColumn('users', 'status', "TEXT NOT NULL DEFAULT 'active'");
ensureColumn('users', 'strike_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'ban_reason', 'TEXT');
ensureColumn('users', 'rule_broken', 'TEXT');
ensureColumn('users', 'ban_until', 'TEXT');
ensureColumn('users', 'restricted_until', 'TEXT');
ensureColumn('users', 'scheduled_deletion_at', 'TEXT');
ensureColumn('users', 'restored_at', 'TEXT');
ensureColumn('users', 'restored_notice_pending', 'INTEGER DEFAULT 0');
ensureColumn('users', 'role', "TEXT NOT NULL DEFAULT 'user'");
ensureColumn('users', 'last_device_id', 'TEXT');
ensureColumn('users', 'admin_role', "TEXT NOT NULL DEFAULT 'none'");
ensureColumn('users', 'is_verified', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'force_logout_after', 'TEXT');
ensureColumn('users', 'last_active_at', 'TEXT');
ensureColumn('users', 'pin_hash', 'TEXT');
ensureColumn('users', 'pin_failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'pin_locked_until', 'TEXT');
ensureColumn('users', 'password_failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'password_locked_until', 'TEXT');
ensureColumn('users', 'two_step_failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'two_step_locked_until', 'TEXT');
ensureColumn('users', 'sessions_invalidated_before', 'TEXT');
ensureColumn('users', 'sessions_exempt_hash', 'TEXT');

ensureColumn('profiles', 'is_verified', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('profiles', 'phone_hash', 'TEXT');
ensureColumn('profiles', 'age', 'INTEGER');
ensureColumn('profiles', 'is_private', 'INTEGER NOT NULL DEFAULT 1');
try {
  db.prepare('UPDATE profiles SET is_private = 1 WHERE is_private != 1').run();
} catch {}
ensureColumn('profiles', 'find_friends_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('profiles', 'city', 'TEXT');
ensureColumn('profiles', 'region', 'TEXT');
ensureColumn('profiles', 'location_source', 'TEXT');
ensureColumn('profiles', 'use_my_location', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('profiles', 'bubble_style', "TEXT DEFAULT 'default'");

ensureColumn('families', 'is_suspended', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('families', 'suspended_reason', 'TEXT');
ensureColumn('families', 'suspended_at', 'TEXT');
ensureColumn('backup_codes', 'code_enc', 'TEXT');
ensureColumn('user_security', 'cloud_synced_at', 'TEXT');
ensureColumn('user_security', 'password_updated_at', 'TEXT');
ensureColumn('user_security', 'passkeys_updated_at', 'TEXT');
ensureColumn('user_security', 'credentials_cloud_synced_at', 'TEXT');
ensureColumn('families', 'suspended_by', 'TEXT');

ensureColumn('family_members', 'is_pinned', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('family_members', 'pinned_at', 'TEXT');

ensureColumn('conversation_members', 'is_pinned', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversation_members', 'pinned_at', 'TEXT');
ensureColumn('conversation_members', 'muted_until', 'TEXT');
ensureColumn('conversation_members', 'is_muted_always', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversation_members', 'cleared_at', 'TEXT');
ensureColumn('conversation_members', 'theme_id', 'TEXT NULL');

// Safe idempotent migration: older schema had theme_id TEXT NOT NULL DEFAULT 'default';
// rebuild conversation_members if theme_id is NOT NULL so NULL cleanly represents Default.
try {
  const cmCols = db.prepare('PRAGMA table_info(conversation_members)').all() as Array<{
    name: string;
    notnull?: number;
  }>;
  const themeCol = cmCols.find((c) => c.name === 'theme_id');
  if (themeCol && Number(themeCol.notnull || 0) === 1) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE conversation_members_migrated (
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT DEFAULT 'member',
        joined_at TEXT NOT NULL,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        pinned_at TEXT,
        muted_until TEXT,
        is_muted_always INTEGER NOT NULL DEFAULT 0,
        cleared_at TEXT,
        theme_id TEXT NULL,
        PRIMARY KEY (conversation_id, user_id)
      );
      INSERT INTO conversation_members_migrated (
        conversation_id, user_id, role, joined_at,
        is_pinned, pinned_at, muted_until, is_muted_always, cleared_at, theme_id
      )
      SELECT
        conversation_id, user_id, role, joined_at,
        COALESCE(is_pinned, 0), pinned_at, muted_until, COALESCE(is_muted_always, 0), cleared_at,
        CASE WHEN theme_id IS NULL OR theme_id = '' OR theme_id = 'default' THEN NULL ELSE theme_id END
      FROM conversation_members;
      DROP TABLE conversation_members;
      ALTER TABLE conversation_members_migrated RENAME TO conversation_members;
      CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id);
      CREATE INDEX IF NOT EXISTS idx_conv_members_user_pinned ON conversation_members(user_id, is_pinned, pinned_at);
      COMMIT;
    `);
  }
} catch (migErr: any) {
  try {
    db.exec('ROLLBACK');
  } catch {}
  console.warn('[DB Migration] conversation_members.theme_id nullable migration notice:', migErr?.message);
}

ensureColumn('conversations', 'disappearing_seconds', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'theme_id', "TEXT NOT NULL DEFAULT 'default'");
ensureColumn('messages', 'expires_at', 'TEXT');
ensureColumn('messages', 'bubble_style', 'TEXT');
ensureColumn('family_messages', 'bubble_style', 'TEXT');

ensureColumn('sessions', 'token_scope', "TEXT NOT NULL DEFAULT 'full'");
ensureColumn('sessions', 'device_id', 'TEXT');
ensureColumn('sessions', 'device_name', 'TEXT');
ensureColumn('sessions', 'platform', 'TEXT');
ensureColumn('sessions', 'user_agent', 'TEXT');
ensureColumn('sessions', 'ip', 'TEXT');
ensureColumn('sessions', 'city', 'TEXT');
ensureColumn('sessions', 'last_active_at', 'TEXT');
ensureColumn('user_otps', 'attempts', 'INTEGER NOT NULL DEFAULT 0');

ensureColumn('user_reports', 'family_id', 'TEXT');
ensureColumn('user_reports', 'family_name', 'TEXT');
ensureColumn('user_reports', 'reported_message_id', 'TEXT');
ensureColumn('user_reports', 'reported_message_content', 'TEXT');
ensureColumn('user_reports', 'reported_message_media_url', 'TEXT');
ensureColumn('user_reports', 'target_type', "TEXT NOT NULL DEFAULT 'user'");

ensureColumn('friendships', 'firestore_synced', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('friend_requests', 'firestore_synced', 'INTEGER NOT NULL DEFAULT 0');

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
  CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
  CREATE INDEX IF NOT EXISTS idx_users_admin_role ON users(admin_role);
  CREATE INDEX IF NOT EXISTS idx_profiles_phone_hash ON profiles(phone_hash);
  CREATE INDEX IF NOT EXISTS idx_profiles_location ON profiles(country, region, city);
  CREATE INDEX IF NOT EXISTS idx_profiles_find_friends ON profiles(find_friends_enabled);
  CREATE INDEX IF NOT EXISTS idx_conv_members_user_pinned ON conversation_members(user_id, is_pinned, pinned_at);
  CREATE INDEX IF NOT EXISTS idx_messages_conv_expires ON messages(conversation_id, expires_at);
  CREATE INDEX IF NOT EXISTS idx_messages_expires_at ON messages(expires_at);
  UPDATE users SET status = 'suspended', ban_until = COALESCE(ban_until, banned_until)
    WHERE banned_until IS NOT NULL AND banned_until != '' AND status = 'active';
  UPDATE users SET role = 'admin', admin_role = 'super_admin'
    WHERE LOWER(email) = 'ravikantsharma92547@gmail.com' AND email_confirmed = 1;
`);

// Enforce 1 phone number = 1 account in SQLite (safe dedupe on legacy rows first)
try {
  db.exec(`
    UPDATE profiles
    SET phone_hash = NULL, phone_number = NULL
    WHERE phone_number IS NOT NULL AND phone_number != ''
      AND id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY phone_number ORDER BY updated_at DESC, created_at DESC) as rn
          FROM profiles
          WHERE phone_number IS NOT NULL AND phone_number != ''
        ) WHERE rn = 1
      );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_phone_hash_unique
      ON profiles(phone_hash)
      WHERE phone_hash IS NOT NULL AND phone_hash != '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_phone_number_unique
      ON profiles(phone_number)
      WHERE phone_number IS NOT NULL AND phone_number != '';
  `);
} catch {}

// Seed default app_settings if missing
const initSettingStmt = db.prepare(
  'INSERT OR IGNORE INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)'
);
const initNow = new Date().toISOString();
initSettingStmt.run('maintenance_mode', 'false', 'system', initNow);
initSettingStmt.run(
  'maintenance_message',
  'LiveConnect is currently undergoing scheduled maintenance. Please check back shortly.',
  'system',
  initNow
);
initSettingStmt.run('warning_threshold', '3', 'system', initNow);
initSettingStmt.run('warning_auto_action', 'suspend', 'system', initNow);
initSettingStmt.run('warning_suspend_days', '7', 'system', initNow);
initSettingStmt.run('official_chat_moderators_enabled', 'false', 'system', initNow);

export type SocialHandleIconType =
  | 'instagram_custom'
  | 'liveconnect'
  | 'youtube'
  | 'twitter'
  | 'telegram'
  | 'website';

export interface SocialMediaHandleRecord {
  id: string;
  name: string;
  handle: string;
  url: string;
  iconType: SocialHandleIconType;
  enabled: boolean;
}

export const DEFAULT_SOCIAL_MEDIA_HANDLES: SocialMediaHandleRecord[] = [
  {
    id: 'instagram',
    name: 'Instagram',
    handle: '@liveconnect',
    url: '',
    iconType: 'instagram_custom',
    enabled: true,
  },
  {
    id: 'liveconnect',
    name: 'LiveConnect',
    handle: '@liveconnect.app',
    url: '',
    iconType: 'liveconnect',
    enabled: true,
  },
];

const VALID_SOCIAL_ICON_TYPES = new Set<SocialHandleIconType>([
  'instagram_custom',
  'liveconnect',
  'youtube',
  'twitter',
  'telegram',
  'website',
]);

export function sanitizeSocialHandleUrl(
  rawUrl: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return { ok: true, url: '' };
  if (trimmed.length > 500) {
    return { ok: false, error: 'Social media link URL cannot exceed 500 characters.' };
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) {
    return { ok: false, error: 'Only http:// or https:// links are allowed.' };
  }
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// or https:// links are allowed.' };
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return { ok: false, error: `Invalid URL "${trimmed}". Please enter a full domain link.` };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: `Invalid URL "${trimmed}". Please check the link format.` };
  }
}

export function normalizeSocialMediaHandlesInput(
  input: unknown
): { ok: true; handles: SocialMediaHandleRecord[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) {
    return { ok: false, error: 'Social media handles must be a list.' };
  }
  if (input.length === 0) {
    return { ok: false, error: 'Keep at least one social media handle entry.' };
  }
  if (input.length > 15) {
    return { ok: false, error: 'Maximum 15 social media handles are allowed.' };
  }

  const seenIds = new Set<string>();
  const normalized: SocialMediaHandleRecord[] = [];

  for (let i = 0; i < input.length; i++) {
    const item = input[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Invalid social handle item.' };
    }

    const name = String(item.name ?? '').trim().slice(0, 48);
    if (!name) {
      return { ok: false, error: `Handle #${i + 1} requires a display name (e.g. Instagram).` };
    }

    const handle = String(item.handle ?? '').trim().slice(0, 80);
    const urlCheck = sanitizeSocialHandleUrl(item.url);
    if ('error' in urlCheck) {
      return { ok: false, error: `${name}: ${urlCheck.error}` };
    }

    const rawId = String(item.id ?? name)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    let safeId = rawId || `social_${i + 1}`;
    while (seenIds.has(safeId)) {
      safeId = `${safeId}_${i + 1}`;
    }
    seenIds.add(safeId);

    const iconRaw = String(item.iconType ?? 'website') as SocialHandleIconType;
    const iconType: SocialHandleIconType = VALID_SOCIAL_ICON_TYPES.has(iconRaw)
      ? iconRaw
      : safeId.includes('insta')
        ? 'instagram_custom'
        : safeId.includes('liveconnect')
          ? 'liveconnect'
          : 'website';

    normalized.push({
      id: safeId,
      name,
      handle,
      url: urlCheck.url,
      iconType,
      enabled: item.enabled !== false,
    });
  }

  return { ok: true, handles: normalized };
}

initSettingStmt.run(
  'social_media_handles',
  JSON.stringify(DEFAULT_SOCIAL_MEDIA_HANDLES),
  'system',
  initNow
);

export interface DbUserRow {
  id: string;
  email: string;
  password_hash: string | null;
  email_confirmed: number;
  phone: string | null;
  user_metadata: string | null;
  banned_until: string | null;
  status: string;
  strike_count: number;
  ban_reason: string | null;
  rule_broken: string | null;
  ban_until: string | null;
  restricted_until: string | null;
  scheduled_deletion_at: string | null;
  restored_at: string | null;
  restored_notice_pending: number;
  role: string;
  admin_role: string;
  is_verified: number;
  force_logout_after: string | null;
  last_active_at: string | null;
  pin_hash: string | null;
  pin_failed_attempts: number;
  pin_locked_until: string | null;
  password_failed_attempts?: number;
  password_locked_until?: string | null;
  two_step_failed_attempts?: number;
  two_step_locked_until?: string | null;
  sessions_invalidated_before?: string | null;
  sessions_exempt_hash?: string | null;
  last_device_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbProfileRow {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  bio: string | null;
  gender: string | null;
  country: string | null;
  email: string | null;
  phone_number: string | null;
  phone_hash: string | null;
  age: number | null;
  is_private: number;
  find_friends_enabled: number;
  city: string | null;
  region: string | null;
  location_source: string | null;
  use_my_location: number;
  cloudinary_public_id: string | null;
  b2_file_id: string | null;
  b2_file_name: string | null;
  is_verified: number;
  is_online: number;
  bubble_style?: string | null;
  last_seen: string;
  created_at: string;
  updated_at: string;
}

export function generateId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function resolveEffectiveAdminRole(row?: Partial<DbUserRow> | null): AdminPanelRole {
  if (!row) return 'none';
  if (String(row.email || '').trim().toLowerCase() === SUPER_ADMIN_EMAIL && Boolean(row.email_confirmed)) {
    return 'super_admin';
  }
  const ar = String(row.admin_role || '').toLowerCase();
  if (ar === 'super_admin' || ar === 'moderator' || ar === 'support') {
    return ar as AdminPanelRole;
  }
  if (row.role === 'moderator') return 'moderator';
  return 'none';
}

export function isAccountHiddenStatus(status?: string | null): boolean {
  return status === 'suspended' || status === 'disabled' || status === 'deactivated';
}

export function formatAuthUser(row: DbUserRow) {
  let metadata: Record<string, any> = {};
  if (row.user_metadata) {
    try {
      metadata = JSON.parse(row.user_metadata);
    } catch {
      metadata = {};
    }
  }
  const adminRole = resolveEffectiveAdminRole(row);
  return {
    id: row.id,
    email: row.email,
    phone: row.phone || undefined,
    email_confirmed: Boolean(row.email_confirmed),
    user_metadata: metadata,
    status: (row.status || 'active') as 'active' | 'restricted' | 'suspended' | 'disabled' | 'deactivated',
    strike_count: Number(row.strike_count || 0),
    ban_reason: row.ban_reason || null,
    rule_broken: row.rule_broken || null,
    banned_until: row.ban_until || row.banned_until || null,
    ban_until: row.ban_until || row.banned_until || null,
    restricted_until: row.restricted_until || null,
    scheduled_deletion_at: row.scheduled_deletion_at || null,
    restored_at: row.restored_at || null,
    restored_notice_pending: Boolean(row.restored_notice_pending),
    role: (adminRole === 'super_admin' ? 'admin' : row.role || 'user') as 'user' | 'moderator' | 'admin',
    admin_role: adminRole,
    is_verified: Boolean(row.is_verified),
    created_at: row.created_at,
  };
}

export function formatProfile(
  row: DbProfileRow | undefined | null,
  options?: { viewerCanSeeFull?: boolean }
) {
  if (!row) return null;
  const userRow = db
    .prepare('SELECT email, status, strike_count, role, admin_role, is_verified FROM users WHERE id = ? LIMIT 1')
    .get(row.id) as {
      email?: string;
      status?: string;
      strike_count?: number;
      role?: string;
      admin_role?: string;
      is_verified?: number;
    } | undefined;

  const adminRole = resolveEffectiveAdminRole(userRow);
  const viewerCanSeeFull = options?.viewerCanSeeFull !== false;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    avatar_url: row.avatar_url || null,
    bio: viewerCanSeeFull ? (row.bio ?? 'Hey there! I am using LiveConnect.') : null,
    gender: viewerCanSeeFull ? (row.gender || null) : null,
    country: viewerCanSeeFull ? (row.country || null) : null,
    cloudinary_public_id: viewerCanSeeFull ? (row.cloudinary_public_id || undefined) : undefined,
    b2_file_id: viewerCanSeeFull ? (row.b2_file_id || undefined) : undefined,
    b2_file_name: viewerCanSeeFull ? (row.b2_file_name || undefined) : undefined,
    status: (userRow?.status || 'active') as 'active' | 'restricted' | 'suspended' | 'disabled' | 'deactivated',
    strike_count: viewerCanSeeFull ? Number(userRow?.strike_count || 0) : 0,
    role: (adminRole === 'super_admin' ? 'admin' : userRow?.role || 'user') as 'user' | 'moderator' | 'admin',
    admin_role: adminRole,
    is_verified: Boolean(userRow?.is_verified || row.is_verified),
    is_private: true,
    is_online: isAccountHiddenStatus(userRow?.status) ? false : Boolean(row.is_online),
    bubble_style:
      row.bubble_style && isValidBubbleId(row.bubble_style)
        ? row.bubble_style
        : DEFAULT_BUBBLE_ID,
    last_seen: row.last_seen,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function recordMediaAssetOwner(params: {
  keys: Array<string | null | undefined>;
  ownerUserId: string;
  provider?: string | null;
  category?: string | null;
  resourceType?: string | null;
  url?: string | null;
}): void {
  const ownerId = String(params.ownerUserId || '').trim();
  if (!ownerId) return;
  const nowIso = new Date().toISOString();
  const keySet = new Set<string>();
  for (const raw of params.keys) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    keySet.add(trimmed);
    const withoutB2 = trimmed.replace(/^b2:/i, '');
    if (withoutB2) {
      keySet.add(withoutB2);
      if (params.provider === 'b2' || /^b2:/i.test(trimmed)) {
        keySet.add(`b2:${withoutB2}`);
      }
    }
  }
  const stmt = db.prepare(`
    INSERT INTO media_assets (asset_key, owner_user_id, provider, category, resource_type, url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_key) DO NOTHING
  `);
  for (const k of keySet) {
    stmt.run(
      k,
      ownerId,
      params.provider || null,
      params.category || null,
      params.resourceType || null,
      params.url || null,
      nowIso
    );
  }
}

export function getMediaAssetOwner(rawRef: string): { found: boolean; ownerUserId: string | null } {
  const trimmed = String(rawRef || '').trim();
  if (!trimmed) return { found: false, ownerUserId: null };
  const withoutB2 = trimmed.replace(/^b2:/i, '');
  const withB2 = `b2:${withoutB2}`;
  const row = db
    .prepare(
      `SELECT owner_user_id FROM media_assets
       WHERE asset_key IN (?, ?, ?) OR (url IS NOT NULL AND url = ?)
       LIMIT 1`
    )
    .get(trimmed, withoutB2, withB2, trimmed) as { owner_user_id: string } | undefined;
  if (!row) return { found: false, ownerUserId: null };
  return { found: true, ownerUserId: row.owner_user_id || null };
}

// ---------- User & Session Helpers ----------

export interface SessionDeviceMeta {
  deviceName?: string | null;
  platform?: string | null;
  userAgent?: string | null;
  ip?: string | null;
  city?: string | null;
}

interface SignedSessionPayload {
  v: 1;
  tid: string;
  uid: string;
  sc: 'full' | 'appeal_only';
  iat: number;
  exp: number;
  em?: string;
  ec?: number;
  rl?: string;
  ar?: string;
  iv?: number;
  pr?: string;
  un?: string;
  dn?: string;
  av?: string;
  bi?: string;
  gn?: string;
  cn?: string;
  ipr?: number;
  bs?: string;
  pv?: string;
  did?: string;
  dnm?: string;
  pl?: string;
  ts?: string;
  cr?: string;
}

let cachedSessionSecret: string | null = null;
let cachedProjectConfigFingerprint: string | null = null;

function readRawEnvOrDotEnv(key: string): string {
  const fromProc = (process.env[key] || '').trim();
  if (fromProc) return fromProc;
  const envCandidates = [
    path.join(process.cwd(), '.env'),
    ...(typeof __dirname !== 'undefined'
      ? [path.resolve(__dirname, '.env'), path.resolve(__dirname, '..', '.env')]
      : []),
  ];
  for (const envPath of envCandidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const raw = fs.readFileSync(envPath, 'utf8');
      const regex = new RegExp(`^\\s*${key}\\s*=\\s*(.*)\\s*$`, 'm');
      const m = raw.match(regex);
      if (m && m[1]) {
        const val = m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
        if (val) return val;
      }
    } catch {}
  }
  return '';
}

function getProjectConfigFingerprint(): string {
  if (cachedProjectConfigFingerprint) return cachedProjectConfigFingerprint;
  const parts: string[] = [];
  const cfgCandidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    ...(typeof __dirname !== 'undefined'
      ? [
          path.resolve(__dirname, 'firebase-applet-config.json'),
          path.resolve(__dirname, '..', 'firebase-applet-config.json'),
        ]
      : []),
  ];
  for (const cfgPath of cfgCandidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        appId?: string;
        firestoreDatabaseId?: string;
      };
      if (parsed?.projectId || parsed?.appId) {
        parts.push(
          String(parsed.projectId || ''),
          String(parsed.appId || ''),
          String(parsed.firestoreDatabaseId || '(default)')
        );
        break;
      }
    } catch {}
  }
  if (parts.length === 0) {
    const envProj =
      readRawEnvOrDotEnv('FIREBASE_PROJECT_ID') ||
      readRawEnvOrDotEnv('GOOGLE_CLOUD_PROJECT') ||
      readRawEnvOrDotEnv('VITE_FIREBASE_PROJECT_ID') ||
      readRawEnvOrDotEnv('APP_URL');
    if (envProj) parts.push(envProj);
  }
  cachedProjectConfigFingerprint =
    parts.filter(Boolean).join('|') || 'liveconnect-stable-default-project-key-v1';
  return cachedProjectConfigFingerprint;
}

export function getDeterministicProjectSecret(domain = 'liveconnect-default-v1'): string {
  const dedicatedKeys = ['SESSION_SECRET', 'TWO_STEP_ENC_KEY', 'OTP_HMAC_SECRET', 'PHONE_HASH_SECRET'];
  for (const k of dedicatedKeys) {
    const val = readRawEnvOrDotEnv(k);
    if (val.length >= 16) {
      return crypto.createHmac('sha256', val).update(domain).digest('hex');
    }
  }
  return crypto
    .createHmac('sha256', `lc_proj_v1:${getProjectConfigFingerprint()}`)
    .update(domain)
    .digest('hex');
}

export function getSessionSigningSecret(): string {
  if (cachedSessionSecret) return cachedSessionSecret;

  const dedicatedKeys = ['SESSION_SECRET', 'TWO_STEP_ENC_KEY', 'OTP_HMAC_SECRET', 'PHONE_HASH_SECRET'];
  for (const k of dedicatedKeys) {
    const val = readRawEnvOrDotEnv(k);
    if (val.length >= 16) {
      cachedSessionSecret = crypto
        .createHmac('sha256', val)
        .update('liveconnect-session-signing-v1')
        .digest('hex');
      return cachedSessionSecret;
    }
  }

  cachedSessionSecret = getDeterministicProjectSecret('liveconnect-session-signing-v1');
  return cachedSessionSecret;
}

export function hashSessionTokenKey(token: string): string {
  return crypto.createHash('sha256').update(`sess:${token}`).digest('hex');
}

function getSessionAesKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(`lcs1-aes-v1:${getSessionSigningSecret()}`)
    .digest();
}

function encryptSessionPriv(obj: Record<string, any>): string | null {
  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getSessionAesKey(), iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${enc.toString('base64url')}.${tag.toString('base64url')}`;
  } catch {
    return null;
  }
}

function decryptSessionPriv<T = { p?: string; a?: number; ff?: number; ul?: number }>(blob: string | undefined): T | null {
  try {
    if (!blob || typeof blob !== 'string') return null;
    const parts = blob.split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const enc = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getSessionAesKey(), iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(dec) as T;
  } catch {
    return null;
  }
}

interface SessionTwoStepSnapshot {
  e: 0 | 1;
  m?: string | null;
  t?: string | null;
  u: string;
  c?: string | null;
  b?: Array<[string, string | null]>;
}

export function buildSessionTwoStepSnapshotBlob(userId: string): string | null {
  if (!userId) return null;
  try {
    const secRow = db
      .prepare('SELECT two_step_enabled, two_step_method, totp_secret_enc, updated_at, cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userId) as
      | {
          two_step_enabled?: number;
          two_step_method?: string | null;
          totp_secret_enc?: string | null;
          updated_at?: string;
          cloud_synced_at?: string | null;
        }
      | undefined;
    if (!secRow) return null;

    const enabled = Boolean(secRow.two_step_enabled);
    const nowIso = new Date().toISOString();
    if (!enabled) {
      return encryptSessionPriv({
        e: 0,
        u: secRow.updated_at || nowIso,
        ...(secRow.cloud_synced_at ? { c: secRow.cloud_synced_at } : {}),
      });
    }

    const rawMethod = typeof secRow.two_step_method === 'string' ? secRow.two_step_method : 'email';
    const method =
      rawMethod === 'google' || rawMethod === 'email' || rawMethod === 'password' || rawMethod === 'totp'
        ? rawMethod
        : 'email';
    const totpSecretEnc =
      method === 'totp' && typeof secRow.totp_secret_enc === 'string' && secRow.totp_secret_enc.trim()
        ? secRow.totp_secret_enc.trim().slice(0, 512)
        : null;

    const backupRows = db
      .prepare(
        'SELECT code_hash, code_enc FROM backup_codes WHERE user_id = ? AND used_at IS NULL ORDER BY created_at ASC, rowid ASC LIMIT 10'
      )
      .all(userId) as Array<{ code_hash?: string; code_enc?: string | null }>;

    const compactBackups: Array<[string, string | null]> = [];
    for (const row of backupRows) {
      const h = String(row.code_hash || '').trim();
      if (h.length >= 16 && h.length <= 128) {
        const enc = typeof row.code_enc === 'string' && row.code_enc.trim() ? row.code_enc.trim().slice(0, 256) : null;
        compactBackups.push([h, enc]);
      }
    }

    const snap: SessionTwoStepSnapshot = {
      e: 1,
      m: method,
      ...(totpSecretEnc ? { t: totpSecretEnc } : {}),
      u: secRow.updated_at || nowIso,
      ...(secRow.cloud_synced_at ? { c: secRow.cloud_synced_at } : {}),
      ...(compactBackups.length > 0 ? { b: compactBackups } : {}),
    };
    return encryptSessionPriv(snap);
  } catch {
    return null;
  }
}

export function restoreUserSecurityFromSnapshotBlob(userId: string, blob?: string | null): boolean {
  if (!userId || !blob || typeof blob !== 'string') return false;
  const snap = decryptSessionPriv<SessionTwoStepSnapshot>(blob);
  if (!snap || (snap.e !== 0 && snap.e !== 1)) return false;

  const existing = db
    .prepare('SELECT user_id, two_step_enabled, updated_at, cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1')
    .get(userId) as
    | { user_id?: string; two_step_enabled?: number; updated_at?: string | null; cloud_synced_at?: string | null }
    | undefined;

  const snapMs = snap.u ? Date.parse(snap.u) : 0;
  const existingMs = existing?.updated_at ? Date.parse(String(existing.updated_at)) : 0;
  const existingEnabled = Boolean(existing?.two_step_enabled);
  const snapEnabled = snap.e === 1;

  // Never let an older disabled snapshot turn off an enabled SQLite row, and require strict newer timestamp if disabling
  let isNewerThanExisting = false;
  if (!existing) {
    isNewerThanExisting = true;
  } else if (Number.isFinite(snapMs) && snapMs > 0) {
    if (!Number.isFinite(existingMs) || existingMs <= 0) {
      isNewerThanExisting = snapEnabled || !existingEnabled;
    } else if (snapEnabled && !existingEnabled) {
      isNewerThanExisting = snapMs > existingMs;
    } else if (!snapEnabled && existingEnabled) {
      isNewerThanExisting = snapMs > existingMs + 1500;
    } else {
      isNewerThanExisting = snapMs > existingMs + 500;
    }
  }

  const unusedRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM backup_codes WHERE user_id = ? AND used_at IS NULL')
    .get(userId) as { cnt?: number } | undefined;
  const unusedCount = Number(unusedRow?.cnt || 0);

  const enabled = snap.e === 1;
  const method =
    enabled &&
    (snap.m === 'google' || snap.m === 'email' || snap.m === 'password' || snap.m === 'totp')
      ? snap.m
      : enabled
        ? 'email'
        : null;
  const totpSecretEnc =
    enabled && method === 'totp' && typeof snap.t === 'string' && snap.t.trim()
      ? snap.t.trim().slice(0, 512)
      : null;
  const effectiveUpdatedAt = snap.u || new Date().toISOString();
  const snapCloudSyncedAt = typeof snap.c === 'string' && snap.c.trim() ? snap.c.trim() : null;

  if (!isNewerThanExisting) {
    if (snapCloudSyncedAt && existing?.user_id && !existing.cloud_synced_at && (!Number.isFinite(existingMs) || Math.abs(existingMs - snapMs) <= 1000)) {
      try {
        db.prepare('UPDATE user_security SET cloud_synced_at = ? WHERE user_id = ?').run(snapCloudSyncedAt, userId);
      } catch {}
    }
    // Still backfill missing unused backup codes if SQLite has enabled 2-step with 0 unused codes at identical timestamp
    if (
      enabled &&
      Boolean(existing?.two_step_enabled) &&
      unusedCount === 0 &&
      Array.isArray(snap.b) &&
      snap.b.length > 0 &&
      (!Number.isFinite(existingMs) || Math.abs(existingMs - snapMs) <= 1000)
    ) {
      const insertBackup = db.prepare(
        'INSERT INTO backup_codes (id, user_id, code_hash, code_enc, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
      );
      for (const pair of snap.b.slice(0, 10)) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        const codeHash = pair[0].trim();
        const codeEnc = typeof pair[1] === 'string' && pair[1].trim() ? pair[1].trim().slice(0, 256) : null;
        if (codeHash.length >= 16 && codeHash.length <= 128) {
          insertBackup.run(generateId(), userId, codeHash, codeEnc, effectiveUpdatedAt);
        }
      }
      return true;
    }
    return false;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO user_security (user_id, two_step_enabled, two_step_method, totp_secret_enc, updated_at, cloud_synced_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         two_step_enabled = excluded.two_step_enabled,
         two_step_method = excluded.two_step_method,
         totp_secret_enc = excluded.totp_secret_enc,
         updated_at = excluded.updated_at,
         cloud_synced_at = excluded.cloud_synced_at`
    ).run(userId, enabled ? 1 : 0, method, totpSecretEnc, effectiveUpdatedAt, snapCloudSyncedAt);

    if (!enabled) {
      db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);
    } else if (Array.isArray(snap.b)) {
      db.prepare('DELETE FROM backup_codes WHERE user_id = ? AND used_at IS NULL').run(userId);
      const insertBackup = db.prepare(
        'INSERT INTO backup_codes (id, user_id, code_hash, code_enc, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
      );
      for (const pair of snap.b.slice(0, 10)) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        const codeHash = pair[0].trim();
        const codeEnc = typeof pair[1] === 'string' && pair[1].trim() ? pair[1].trim().slice(0, 256) : null;
        if (codeHash.length >= 16 && codeHash.length <= 128) {
          insertBackup.run(generateId(), userId, codeHash, codeEnc, effectiveUpdatedAt);
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    return false;
  }
  return true;
}

interface SessionPasskeyCompact {
  i: string;
  c: string;
  p: string;
  n: number;
  t?: string | null;
  m: string;
  ca: string;
  la?: string | null;
}

interface SessionCredentialsSnapshot {
  pw?: string | null;
  pu?: string | null;
  pk?: SessionPasskeyCompact[];
  pku?: string | null;
  cs?: string | null;
}

export function buildSessionCredentialsSnapshotBlob(userId: string): string | null {
  if (!userId) return null;
  try {
    const userRow = db
      .prepare('SELECT password_hash, updated_at FROM users WHERE id = ? LIMIT 1')
      .get(userId) as { password_hash?: string | null; updated_at?: string | null } | undefined;
    const secRow = db
      .prepare(
        'SELECT password_updated_at, passkeys_updated_at, credentials_cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1'
      )
      .get(userId) as
      | {
          password_updated_at?: string | null;
          passkeys_updated_at?: string | null;
          credentials_cloud_synced_at?: string | null;
        }
      | undefined;

    const pkRows = db
      .prepare(
        'SELECT id, credential_id, public_key, counter, transports, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC LIMIT 8'
      )
      .all(userId) as Array<{
      id: string;
      credential_id: string;
      public_key: string;
      counter: number;
      transports?: string | null;
      name: string;
      created_at: string;
      last_used_at?: string | null;
    }>;

    const passwordHash =
      typeof userRow?.password_hash === 'string' && userRow.password_hash.trim()
        ? userRow.password_hash.trim()
        : null;
    const passkeysUpdatedAt = secRow?.passkeys_updated_at || (pkRows.length > 0 ? pkRows[0].created_at : null);
    const passwordUpdatedAt = secRow?.password_updated_at || (passwordHash ? userRow?.updated_at || null : null);

    if (!passwordHash && pkRows.length === 0 && !passkeysUpdatedAt && !passwordUpdatedAt) {
      return null;
    }

    const compactPk: SessionPasskeyCompact[] = pkRows.map((r) => ({
      i: String(r.id),
      c: String(r.credential_id),
      p: String(r.public_key),
      n: Number(r.counter || 0),
      ...(r.transports ? { t: String(r.transports).slice(0, 256) } : {}),
      m: String(r.name || 'Passkey').slice(0, 64),
      ca: String(r.created_at || new Date().toISOString()),
      ...(r.last_used_at ? { la: String(r.last_used_at) } : {}),
    }));

    const snap: SessionCredentialsSnapshot = {
      ...(passwordHash ? { pw: passwordHash } : {}),
      ...(passwordUpdatedAt ? { pu: passwordUpdatedAt } : {}),
      ...(compactPk.length > 0 || passkeysUpdatedAt ? { pk: compactPk } : {}),
      ...(passkeysUpdatedAt ? { pku: passkeysUpdatedAt } : {}),
      ...(secRow?.credentials_cloud_synced_at ? { cs: secRow.credentials_cloud_synced_at } : {}),
    };
    return encryptSessionPriv(snap);
  } catch {
    return null;
  }
}

export function restoreUserCredentialsFromSnapshotBlob(userId: string, blob?: string | null): boolean {
  if (!userId || !blob || typeof blob !== 'string') return false;
  const snap = decryptSessionPriv<SessionCredentialsSnapshot>(blob);
  if (!snap || typeof snap !== 'object') return false;

  let changed = false;
  const nowIso = new Date().toISOString();

  const existingUser = db
    .prepare('SELECT id, password_hash FROM users WHERE id = ? LIMIT 1')
    .get(userId) as { id?: string; password_hash?: string | null } | undefined;
  if (!existingUser?.id) return false;

  const existingSec = db
    .prepare(
      'SELECT user_id, password_updated_at, passkeys_updated_at, credentials_cloud_synced_at FROM user_security WHERE user_id = ? LIMIT 1'
    )
    .get(userId) as
    | {
        user_id?: string;
        password_updated_at?: string | null;
        passkeys_updated_at?: string | null;
        credentials_cloud_synced_at?: string | null;
      }
    | undefined;

  const snapPuMs = snap.pu ? Date.parse(String(snap.pu)) : 0;
  const localPuMs = existingSec?.password_updated_at ? Date.parse(String(existingSec.password_updated_at)) : 0;
  const snapPassword = typeof snap.pw === 'string' && snap.pw.trim().length >= 20 ? snap.pw.trim() : null;

  if (snapPassword) {
    const shouldRestorePw =
      !existingUser.password_hash ||
      (Number.isFinite(snapPuMs) &&
        snapPuMs > 0 &&
        (!Number.isFinite(localPuMs) || localPuMs <= 0 || snapPuMs > localPuMs + 500));
    if (shouldRestorePw) {
      const effectivePwAt = snap.pu || nowIso;
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(snapPassword, userId);
      db.prepare(
        `INSERT INTO user_security (user_id, two_step_enabled, updated_at, password_updated_at)
         VALUES (?, 0, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           password_updated_at = excluded.password_updated_at`
      ).run(userId, nowIso, effectivePwAt);
      changed = true;
    }
  }

  const snapPkuMs = snap.pku ? Date.parse(String(snap.pku)) : 0;
  const localPkuMs = existingSec?.passkeys_updated_at ? Date.parse(String(existingSec.passkeys_updated_at)) : 0;
  const snapPasskeys = Array.isArray(snap.pk)
    ? snap.pk.filter((item) => item && typeof item.c === 'string' && typeof item.p === 'string' && item.c && item.p)
    : [];

  const localPkRows = db
    .prepare('SELECT id, credential_id, counter, last_used_at FROM passkeys WHERE user_id = ?')
    .all(userId) as Array<{ id: string; credential_id: string; counter: number; last_used_at?: string | null }>;

  let shouldApplyPasskeys = false;
  if (snapPasskeys.length > 0 && localPkRows.length === 0 && !existingSec?.passkeys_updated_at) {
    shouldApplyPasskeys = true;
  } else if (
    Array.isArray(snap.pk) &&
    Number.isFinite(snapPkuMs) &&
    snapPkuMs > 0 &&
    (!Number.isFinite(localPkuMs) || localPkuMs <= 0 || snapPkuMs > localPkuMs + 1000)
  ) {
    shouldApplyPasskeys = snapPasskeys.length > 0 || snapPkuMs > localPkuMs + 1500;
  }

  if (shouldApplyPasskeys) {
    const existingByCred = new Map(localPkRows.map((r) => [r.credential_id, r]));
    const effectivePkuAt = snap.pku || nowIso;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId);
      const insertPk = db.prepare(
        `INSERT OR REPLACE INTO passkeys (id, user_id, credential_id, public_key, counter, transports, name, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const pk of snapPasskeys.slice(0, 20)) {
        const prev = existingByCred.get(pk.c);
        const counter = Math.max(Number(pk.n || 0), Number(prev?.counter || 0));
        const lastUsedAt = pk.la || prev?.last_used_at || null;
        insertPk.run(
          pk.i || `pk_${generateId().replace(/-/g, '').slice(0, 20)}`,
          userId,
          pk.c,
          pk.p,
          counter,
          pk.t || null,
          String(pk.m || 'Passkey').slice(0, 64),
          pk.ca || effectivePkuAt,
          lastUsedAt
        );
      }
      db.prepare(
        `INSERT INTO user_security (user_id, two_step_enabled, updated_at, passkeys_updated_at)
         VALUES (?, 0, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           passkeys_updated_at = excluded.passkeys_updated_at`
      ).run(userId, nowIso, effectivePkuAt);
      db.exec('COMMIT');
      changed = true;
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {}
    }
  }

  if (snap.cs && existingSec?.user_id && !existingSec.credentials_cloud_synced_at) {
    try {
      db.prepare('UPDATE user_security SET credentials_cloud_synced_at = ? WHERE user_id = ?').run(
        String(snap.cs),
        userId
      );
    } catch {}
  }

  return changed;
}

export function verifySignedSessionToken(token: string): SignedSessionPayload | null {
  try {
    if (!token || typeof token !== 'string' || !token.startsWith('lcs1.')) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [, payloadB64, sig] = parts;
    if (!payloadB64 || !sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSigningSecret())
      .update(`lcs1:${payloadB64}`)
      .digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SignedSessionPayload;
    if (!parsed || parsed.v !== 1 || !parsed.uid || !parsed.exp || parsed.exp * 1000 <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isSessionTokenRevoked(
  token: string,
  userId?: string | null,
  issuedAtMs?: number | null,
  firebaseAuthTimeMs?: number | null
): boolean {
  if (!token) return true;
  const tokHash = hashSessionTokenKey(token);
  const revRow = db
    .prepare('SELECT revoked_at FROM revoked_sessions WHERE token_hash = ? LIMIT 1')
    .get(tokHash) as { revoked_at?: string } | undefined;
  if (revRow) {
    const revokedMs = revRow.revoked_at ? Date.parse(revRow.revoked_at) : 0;
    if (!firebaseAuthTimeMs || !Number.isFinite(revokedMs) || firebaseAuthTimeMs <= revokedMs + 2000) {
      return true;
    }
    return false;
  }

  const targetUid = userId || verifySignedSessionToken(token)?.uid;
  if (!targetUid) return false;

  const userRow = db
    .prepare('SELECT force_logout_after, sessions_invalidated_before, sessions_exempt_hash FROM users WHERE id = ? LIMIT 1')
    .get(targetUid) as
    | {
        force_logout_after?: string | null;
        sessions_invalidated_before?: string | null;
        sessions_exempt_hash?: string | null;
      }
    | undefined;
  if (!userRow) return false;

  const effectiveIssuedMs =
    issuedAtMs && firebaseAuthTimeMs
      ? Math.max(issuedAtMs, firebaseAuthTimeMs)
      : issuedAtMs || firebaseAuthTimeMs || 0;

  if (userRow.force_logout_after) {
    const cutoffMs = Date.parse(userRow.force_logout_after);
    if (Number.isFinite(cutoffMs) && (!effectiveIssuedMs || effectiveIssuedMs < cutoffMs - 2000)) {
      return true;
    }
  }

  if (userRow.sessions_invalidated_before && tokHash !== userRow.sessions_exempt_hash) {
    const invMs = Date.parse(userRow.sessions_invalidated_before);
    if (Number.isFinite(invMs) && (!effectiveIssuedMs || effectiveIssuedMs < invMs)) {
      return true;
    }
  }

  return false;
}

function recordRevokedTokenHash(token: string, userId: string, expiresAtIso?: string | null) {
  if (!token) return;
  const nowIso = new Date().toISOString();
  const expIso =
    expiresAtIso && Number.isFinite(Date.parse(expiresAtIso))
      ? expiresAtIso
      : new Date(Date.now() + 35 * 24 * 60 * 60 * 1000).toISOString();
  try {
    db.prepare(
      'INSERT OR REPLACE INTO revoked_sessions (token_hash, user_id, revoked_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run(hashSessionTokenKey(token), userId, nowIso, expIso);
    db.prepare('DELETE FROM revoked_sessions WHERE expires_at < ?').run(nowIso);
  } catch {}
}

export function createSessionForUser(
  userId: string,
  ttlDays = 30,
  tokenScope: 'full' | 'appeal_only' = 'full',
  deviceId?: string | null,
  meta?: SessionDeviceMeta
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtDate = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
  const expiresAt = expiresAtDate.toISOString();

  const userRow = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbUserRow
    | undefined;
  const profileRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbProfileRow
    | undefined;

  const payload: SignedSessionPayload = {
    v: 1,
    tid: crypto.randomBytes(12).toString('hex'),
    uid: userId,
    sc: tokenScope,
    iat: Math.floor(now.getTime() / 1000),
    exp: Math.floor(expiresAtDate.getTime() / 1000),
  };

  if (userRow?.email) payload.em = userRow.email;
  if (userRow?.email_confirmed) payload.ec = 1;
  if (userRow?.role && userRow.role !== 'user') payload.rl = userRow.role;
  if (userRow?.admin_role && userRow.admin_role !== 'none') payload.ar = userRow.admin_role;
  if (userRow?.is_verified || profileRow?.is_verified) payload.iv = 1;
  try {
    const md = userRow?.user_metadata ? JSON.parse(userRow.user_metadata) : null;
    if (md?.provider) payload.pr = String(md.provider).slice(0, 32);
  } catch {}

  if (profileRow?.username) {
    payload.un = profileRow.username;
    payload.dn = (profileRow.display_name || profileRow.username).slice(0, 80);
    if (profileRow.avatar_url) payload.av = String(profileRow.avatar_url).slice(0, 512);
    if (profileRow.bio) payload.bi = String(profileRow.bio).slice(0, 300);
    if (profileRow.gender) payload.gn = String(profileRow.gender).slice(0, 32);
    if (profileRow.country) payload.cn = String(profileRow.country).slice(0, 64);
    if (profileRow.is_private) payload.ipr = 1;
    if (profileRow.bubble_style && profileRow.bubble_style !== DEFAULT_BUBBLE_ID) {
      payload.bs = profileRow.bubble_style;
    }
    if (profileRow.phone_number && profileRow.age && Number(profileRow.age) >= 18) {
      const encPriv = encryptSessionPriv({
        p: String(profileRow.phone_number),
        a: Number(profileRow.age),
        ff: profileRow.find_friends_enabled !== 0 ? 1 : 0,
        ul: profileRow.use_my_location !== 0 ? 1 : 0,
      });
      if (encPriv) payload.pv = encPriv;
    }
  }
  if (deviceId) payload.did = String(deviceId).slice(0, 128);
  if (meta?.deviceName) payload.dnm = String(meta.deviceName).slice(0, 120);
  if (meta?.platform) payload.pl = String(meta.platform).slice(0, 32);
  const tsBlob = buildSessionTwoStepSnapshotBlob(userId);
  if (tsBlob) payload.ts = tsBlob;
  const crBlob = buildSessionCredentialsSnapshotBlob(userId);
  if (crBlob) payload.cr = crBlob;

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`lcs1:${payloadB64}`)
    .digest('base64url');
  const token = `lcs1.${payloadB64}.${sig}`;

  db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, user_agent, ip, city, last_active_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    token,
    userId,
    expiresAt,
    nowIso,
    tokenScope,
    deviceId || null,
    meta?.deviceName ? String(meta.deviceName).slice(0, 120) : null,
    meta?.platform ? String(meta.platform).slice(0, 32) : null,
    meta?.userAgent ? String(meta.userAgent).slice(0, 500) : null,
    meta?.ip ? String(meta.ip).slice(0, 64) : null,
    meta?.city ? String(meta.city).slice(0, 120) : null,
    nowIso
  );

  if (deviceId) {
    db.prepare('UPDATE users SET last_device_id = ? WHERE id = ?').run(deviceId, userId);
  }

  return {
    access_token: token,
    expires_at: expiresAt,
    token_scope: tokenScope,
    user_id: userId,
  };
}

export function refreshSessionTokenForUserProfile(
  currentToken: string | null | undefined,
  userId: string,
  options?: { createIfMissing?: boolean; deviceId?: string | null; meta?: SessionDeviceMeta }
): string | null {
  if (!userId) return null;

  if (!currentToken || !currentToken.startsWith('lcs1.')) {
    if (options?.createIfMissing) {
      return createSessionForUser(userId, 30, 'full', options.deviceId, options.meta).access_token;
    }
    return null;
  }

  const parsed = verifySignedSessionToken(currentToken);
  if (!parsed || parsed.uid !== userId) {
    if (options?.createIfMissing) {
      return createSessionForUser(userId, 30, 'full', options.deviceId, options.meta).access_token;
    }
    return null;
  }
  if (isSessionTokenRevoked(currentToken, userId, parsed.iat * 1000)) {
    return null;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbUserRow
    | undefined;
  const profileRow = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbProfileRow
    | undefined;

  const updatedPayload: SignedSessionPayload = {
    v: 1,
    tid: parsed.tid || crypto.randomBytes(12).toString('hex'),
    uid: userId,
    sc: parsed.sc || 'full',
    iat: parsed.iat,
    exp: parsed.exp,
  };

  if (userRow?.email || parsed.em) updatedPayload.em = userRow?.email || parsed.em;
  if (userRow?.email_confirmed || parsed.ec) updatedPayload.ec = 1;
  if (userRow?.role && userRow.role !== 'user') updatedPayload.rl = userRow.role;
  else if (!userRow && parsed.rl) updatedPayload.rl = parsed.rl;
  if (userRow?.admin_role && userRow.admin_role !== 'none') updatedPayload.ar = userRow.admin_role;
  else if (!userRow && parsed.ar) updatedPayload.ar = parsed.ar;
  if (userRow?.is_verified || profileRow?.is_verified) updatedPayload.iv = 1;
  try {
    const md = userRow?.user_metadata ? JSON.parse(userRow.user_metadata) : null;
    if (md?.provider) updatedPayload.pr = String(md.provider).slice(0, 32);
    else if (parsed.pr) updatedPayload.pr = parsed.pr;
  } catch {
    if (parsed.pr) updatedPayload.pr = parsed.pr;
  }

  if (profileRow?.username) {
    updatedPayload.un = profileRow.username;
    updatedPayload.dn = (profileRow.display_name || profileRow.username).slice(0, 80);
    if (profileRow.avatar_url) updatedPayload.av = String(profileRow.avatar_url).slice(0, 512);
    if (profileRow.bio) updatedPayload.bi = String(profileRow.bio).slice(0, 300);
    if (profileRow.gender) updatedPayload.gn = String(profileRow.gender).slice(0, 32);
    if (profileRow.country) updatedPayload.cn = String(profileRow.country).slice(0, 64);
    if (profileRow.is_private) updatedPayload.ipr = 1;
    const styleId =
      profileRow.bubble_style && isValidBubbleId(profileRow.bubble_style)
        ? profileRow.bubble_style
        : DEFAULT_BUBBLE_ID;
    if (styleId && styleId !== DEFAULT_BUBBLE_ID) {
      updatedPayload.bs = styleId;
    }
    if (profileRow.phone_number && profileRow.age && Number(profileRow.age) >= 18) {
      const encPriv = encryptSessionPriv({
        p: String(profileRow.phone_number),
        a: Number(profileRow.age),
        ff: profileRow.find_friends_enabled !== 0 ? 1 : 0,
        ul: profileRow.use_my_location !== 0 ? 1 : 0,
      });
      if (encPriv) updatedPayload.pv = encPriv;
    }
  } else {
    if (parsed.un) updatedPayload.un = parsed.un;
    if (parsed.dn) updatedPayload.dn = parsed.dn;
    if (parsed.av) updatedPayload.av = parsed.av;
    if (parsed.bi) updatedPayload.bi = parsed.bi;
    if (parsed.gn) updatedPayload.gn = parsed.gn;
    if (parsed.cn) updatedPayload.cn = parsed.cn;
    if (parsed.ipr) updatedPayload.ipr = parsed.ipr;
    if (parsed.bs) updatedPayload.bs = parsed.bs;
    if (parsed.pv) updatedPayload.pv = parsed.pv;
  }

  if (parsed.did) updatedPayload.did = parsed.did;
  if (parsed.dnm) updatedPayload.dnm = parsed.dnm;
  if (parsed.pl) updatedPayload.pl = parsed.pl;
  const freshTsBlob = buildSessionTwoStepSnapshotBlob(userId);
  if (freshTsBlob) {
    updatedPayload.ts = freshTsBlob;
  } else if (parsed.ts) {
    updatedPayload.ts = parsed.ts;
  }
  const freshCrBlob = buildSessionCredentialsSnapshotBlob(userId);
  if (freshCrBlob) {
    updatedPayload.cr = freshCrBlob;
  } else if (parsed.cr) {
    updatedPayload.cr = parsed.cr;
  }

  const payloadB64 = Buffer.from(JSON.stringify(updatedPayload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`lcs1:${payloadB64}`)
    .digest('base64url');
  const nextToken = `lcs1.${payloadB64}.${sig}`;
  if (nextToken === currentToken) {
    return currentToken;
  }

  try {
    const info = db.prepare('UPDATE sessions SET token = ? WHERE token = ? AND user_id = ?').run(
      nextToken,
      currentToken,
      userId
    );
    if (!info?.changes) {
      const nowIso = new Date().toISOString();
      const createdIso = new Date(parsed.iat * 1000).toISOString();
      const expiresIso = new Date(parsed.exp * 1000).toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, user_agent, ip, city, last_active_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        nextToken,
        userId,
        expiresIso,
        createdIso,
        parsed.sc || 'full',
        options?.deviceId || parsed.did || null,
        parsed.dnm || null,
        parsed.pl || null,
        options?.meta?.userAgent ? String(options.meta.userAgent).slice(0, 500) : null,
        options?.meta?.ip ? String(options.meta.ip).slice(0, 64) : null,
        options?.meta?.city ? String(options.meta.city).slice(0, 120) : null,
        nowIso
      );
    }
  } catch {
    return null;
  }

  return nextToken;
}

export function refreshSessionTokenForBubbleStyle(
  currentToken: string | null | undefined,
  userId: string
): string | null {
  return refreshSessionTokenForUserProfile(currentToken, userId);
}

export function revokeAllSessionsForUser(userId: string) {
  if (!userId) return;
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare('SELECT token, expires_at FROM sessions WHERE user_id = ?')
    .all(userId) as Array<{ token: string; expires_at: string }>;
  for (const r of rows) {
    recordRevokedTokenHash(r.token, userId, r.expires_at);
  }
  db.prepare('UPDATE users SET sessions_invalidated_before = ?, sessions_exempt_hash = NULL WHERE id = ?').run(
    nowIso,
    userId
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function revokeOtherSessionsForUser(userId: string, keepToken?: string | null): number {
  if (!userId) return 0;
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare('SELECT token, expires_at FROM sessions WHERE user_id = ?')
    .all(userId) as Array<{ token: string; expires_at: string }>;
  for (const r of rows) {
    if (!keepToken || r.token !== keepToken) {
      recordRevokedTokenHash(r.token, userId, r.expires_at);
    }
  }
  const keepHash = keepToken ? hashSessionTokenKey(keepToken) : null;
  db.prepare('UPDATE users SET sessions_invalidated_before = ?, sessions_exempt_hash = ? WHERE id = ?').run(
    nowIso,
    keepHash,
    userId
  );
  if (keepToken) {
    const info = db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?')
      .run(userId, keepToken);
    return Number(info?.changes || 0);
  }
  const info = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return Number(info?.changes || 0);
}

export function revokeSingleSession(userId: string, token: string, expiresAtIso?: string | null) {
  if (!userId || !token) return;
  recordRevokedTokenHash(token, userId, expiresAtIso);
  db.prepare('DELETE FROM sessions WHERE token = ? AND user_id = ?').run(token, userId);
}

export function updateSessionLastActive(token: string, nowIso?: string) {
  if (!token) return;
  try {
    db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(
      nowIso || new Date().toISOString(),
      token
    );
  } catch {}
}

export function hydrateWipedUserAndProfileFromSignedPayload(
  parsed: SignedSessionPayload,
  targetUserIdOverride?: string
): DbUserRow | undefined {
  const effectiveLookupUid = targetUserIdOverride || parsed.uid;
  let userRow = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(effectiveLookupUid) as unknown as
    | DbUserRow
    | undefined;

  const nowIso = new Date().toISOString();
  const createdAtIso = parsed.iat ? new Date(parsed.iat * 1000).toISOString() : nowIso;

  if (!userRow) {
    const cleanEmail = (parsed.em || `${parsed.uid}@restored.liveconnect.local`).trim().toLowerCase();
    const existingByEmail = db
      .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')
      .get(cleanEmail) as unknown as DbUserRow | undefined;

    if (existingByEmail) {
      userRow = existingByEmail;
    } else {
      const isSuperAdmin = cleanEmail === SUPER_ADMIN_EMAIL && Boolean(parsed.ec);
      const assignedAdminRole = isSuperAdmin ? 'super_admin' : parsed.ar || 'none';
      const assignedRole = isSuperAdmin ? 'admin' : parsed.rl || 'user';
      const metaObj: Record<string, any> = {
        full_name: parsed.dn || parsed.un || cleanEmail.split('@')[0],
        display_name: parsed.dn || parsed.un || cleanEmail.split('@')[0],
        ...(parsed.av ? { avatar_url: parsed.av } : {}),
        ...(parsed.pr ? { provider: parsed.pr } : {}),
      };

      db.prepare(
        `INSERT OR IGNORE INTO users (
          id, email, password_hash, email_confirmed, user_metadata, role, admin_role, is_verified, last_active_at, last_device_id, created_at, updated_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        effectiveLookupUid,
        cleanEmail,
        parsed.ec ? 1 : 0,
        JSON.stringify(metaObj),
        assignedRole,
        assignedAdminRole,
        parsed.iv ? 1 : 0,
        nowIso,
        parsed.did || null,
        createdAtIso,
        nowIso
      );
      userRow = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(effectiveLookupUid) as unknown as
        | DbUserRow
        | undefined;
    }
  }

  if (userRow && parsed.un) {
    const existingProf = db
      .prepare('SELECT id FROM profiles WHERE id = ? LIMIT 1')
      .get(userRow.id) as { id?: string } | undefined;
    if (!existingProf) {
      const priv = decryptSessionPriv(parsed.pv);
      let safeUsername = parsed.un;
      const taken = db
        .prepare('SELECT id FROM profiles WHERE LOWER(username) = LOWER(?) LIMIT 1')
        .get(safeUsername) as { id?: string } | undefined;
      if (taken && taken.id !== userRow.id) {
        safeUsername = `${parsed.un}_${userRow.id.slice(0, 4)}`.slice(0, 32);
      }
      try {
        db.prepare(
          `INSERT OR IGNORE INTO profiles (
            id, username, display_name, avatar_url, bio, gender, country, email, phone_number, age,
            is_private, find_friends_enabled, use_my_location, bubble_style, is_verified, is_online, last_seen, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
        ).run(
          userRow.id,
          safeUsername,
          parsed.dn || parsed.un,
          parsed.av || null,
          parsed.bi || 'Hey there! I am using LiveConnect.',
          parsed.gn || null,
          parsed.cn || null,
          userRow.email || parsed.em || null,
          priv?.p || null,
          priv?.a ?? null,
          parsed.ipr ? 1 : 0,
          priv?.ff !== undefined ? priv.ff : 1,
          priv?.ul !== undefined ? priv.ul : 1,
          parsed.bs && isValidBubbleId(parsed.bs) ? parsed.bs : DEFAULT_BUBBLE_ID,
          parsed.iv || userRow.is_verified ? 1 : 0,
          nowIso,
          createdAtIso,
          nowIso
        );
      } catch {}
    }
  }

  if (userRow && parsed.ts) {
    restoreUserSecurityFromSnapshotBlob(userRow.id, parsed.ts);
  }
  if (userRow && parsed.cr) {
    restoreUserCredentialsFromSnapshotBlob(userRow.id, parsed.cr);
  }

  return userRow;
}

export function restoreFirebaseSessionRow(
  token: string,
  userId: string,
  meta?: SessionDeviceMeta,
  deviceId?: string | null,
  fallbackIssuedAtMs?: number,
  firebaseAuthTimeMs?: number
): { ok: boolean; revoked?: boolean; replaced?: boolean; token: string } {
  if (!userId) return { ok: false, revoked: false, token };

  if (!token) {
    const fresh = createSessionForUser(userId, 30, 'full', deviceId, meta);
    return { ok: true, revoked: false, replaced: true, token: fresh.access_token };
  }

  const existing = db
    .prepare('SELECT token, user_id, expires_at FROM sessions WHERE token = ? LIMIT 1')
    .get(token) as { token: string; user_id: string; expires_at: string } | undefined;
  if (existing) {
    if (isSessionTokenRevoked(token, userId, fallbackIssuedAtMs, firebaseAuthTimeMs)) {
      return { ok: false, revoked: true, token };
    }
    if (existing.user_id !== userId || new Date(existing.expires_at).getTime() <= Date.now()) {
      const fresh = createSessionForUser(userId, 30, 'full', deviceId, meta);
      return { ok: true, revoked: false, replaced: true, token: fresh.access_token };
    }
    return { ok: true, revoked: false, replaced: false, token };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const parsed = token.startsWith('lcs1.') ? verifySignedSessionToken(token) : null;
  const tokIssuedMs = parsed?.iat ? parsed.iat * 1000 : fallbackIssuedAtMs;

  if (isSessionTokenRevoked(token, userId, tokIssuedMs, firebaseAuthTimeMs)) {
    return { ok: false, revoked: true, token };
  }

  if (parsed && parsed.uid === userId) {
    hydrateWipedUserAndProfileFromSignedPayload(parsed, userId);
    const createdIso = new Date(parsed.iat * 1000).toISOString();
    const expiresIso = new Date(parsed.exp * 1000).toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, user_agent, ip, city, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      token,
      userId,
      expiresIso,
      createdIso,
      parsed.sc || 'full',
      deviceId || parsed.did || null,
      meta?.deviceName ? String(meta.deviceName).slice(0, 120) : parsed.dnm || null,
      meta?.platform ? String(meta.platform).slice(0, 32) : parsed.pl || null,
      meta?.userAgent ? String(meta.userAgent).slice(0, 500) : null,
      meta?.ip ? String(meta.ip).slice(0, 64) : null,
      meta?.city ? String(meta.city).slice(0, 120) : null,
      nowIso
    );
    return { ok: true, revoked: false, replaced: false, token };
  }

  // Token was signed with an older ephemeral pre-deploy secret, expired >30d, legacy lc_, or previous UID:
  // Firebase Auth is actively verified and token is NOT revoked, so silently issue a fresh durable lcs1. token.
  const fresh = createSessionForUser(userId, 30, 'full', deviceId, meta);
  return { ok: true, revoked: false, replaced: true, token: fresh.access_token };
}

export function getUserBySessionToken(token: string, deviceMetaOverride?: SessionDeviceMeta & { deviceId?: string | null }) {
  if (!token) return null;
  let sess = db
    .prepare(
      'SELECT token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, city, last_active_at FROM sessions WHERE token = ?'
    )
    .get(token) as
    | {
        token: string;
        user_id: string;
        expires_at: string;
        created_at?: string;
        token_scope?: string;
        device_id?: string | null;
        device_name?: string | null;
        platform?: string | null;
        city?: string | null;
        last_active_at?: string | null;
      }
    | undefined;

  if (!sess && token.startsWith('lcs1.')) {
    const parsed = verifySignedSessionToken(token);
    if (!parsed) return null;
    if (isSessionTokenRevoked(token, parsed.uid, parsed.iat * 1000)) {
      return null;
    }

    const hydratedUser = hydrateWipedUserAndProfileFromSignedPayload(parsed);
    if (!hydratedUser) return null;

    const nowIso = new Date().toISOString();
    const createdIso = new Date(parsed.iat * 1000).toISOString();
    const expiresIso = new Date(parsed.exp * 1000).toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, user_agent, ip, city, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      token,
      hydratedUser.id,
      expiresIso,
      createdIso,
      parsed.sc || 'full',
      deviceMetaOverride?.deviceId || parsed.did || null,
      deviceMetaOverride?.deviceName ? String(deviceMetaOverride.deviceName).slice(0, 120) : parsed.dnm || null,
      deviceMetaOverride?.platform ? String(deviceMetaOverride.platform).slice(0, 32) : parsed.pl || null,
      deviceMetaOverride?.userAgent ? String(deviceMetaOverride.userAgent).slice(0, 500) : null,
      deviceMetaOverride?.ip ? String(deviceMetaOverride.ip).slice(0, 64) : null,
      deviceMetaOverride?.city ? String(deviceMetaOverride.city).slice(0, 120) : null,
      nowIso
    );

    sess = db
      .prepare(
        'SELECT token, user_id, expires_at, created_at, token_scope, device_id, device_name, platform, city, last_active_at FROM sessions WHERE token = ?'
      )
      .get(token) as typeof sess;
  }

  if (!sess) return null;
  if (new Date(sess.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const issuedMs = sess.created_at ? Date.parse(sess.created_at) : verifySignedSessionToken(token)?.iat ? verifySignedSessionToken(token)!.iat * 1000 : undefined;
  if (isSessionTokenRevoked(token, sess.user_id, issuedMs)) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) as unknown as
    | DbUserRow
    | undefined;
  if (!userRow) return null;
  if (token.startsWith('lcs1.')) {
    const secRow = db
      .prepare('SELECT two_step_enabled FROM user_security WHERE user_id = ? LIMIT 1')
      .get(userRow.id) as { two_step_enabled?: number } | undefined;
    if (!secRow || !secRow.two_step_enabled) {
      const parsedTok = verifySignedSessionToken(token);
      if (parsedTok?.ts) {
        restoreUserSecurityFromSnapshotBlob(userRow.id, parsedTok.ts);
      }
    }
  }
  return {
    session: {
      access_token: sess.token,
      expires_at: sess.expires_at,
      created_at: sess.created_at || undefined,
      token_scope: (sess.token_scope || 'full') as 'full' | 'appeal_only',
      device_id: sess.device_id || null,
      device_name: sess.device_name || null,
      platform: sess.platform || null,
      city: sess.city || null,
      last_active_at: sess.last_active_at || sess.created_at || undefined,
    },
    userRow,
    user: formatAuthUser(userRow),
  };
}

export function deleteSessionToken(token: string) {
  if (!token) return;
  const row = db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ? LIMIT 1')
    .get(token) as { user_id?: string; expires_at?: string } | undefined;
  const parsed = !row && token.startsWith('lcs1.') ? verifySignedSessionToken(token) : null;
  const targetUid = row?.user_id || parsed?.uid || null;
  if (row || token.startsWith('lc_') || token.startsWith('lcs1.')) {
    recordRevokedTokenHash(
      token,
      targetUid || 'unknown',
      row?.expires_at || (parsed?.exp ? new Date(parsed.exp * 1000).toISOString() : null)
    );
  }
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function recordBannedIdentifiers(
  userId: string,
  banId: string | null,
  identifiers: { email?: string | null; phone?: string | null; deviceId?: string | null }
) {
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO banned_identifiers (id, identifier_type, identifier_value, user_id, ban_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  if (identifiers.email && identifiers.email.trim()) {
    stmt.run(generateId(), 'email', identifiers.email.trim().toLowerCase(), userId, banId, nowIso);
  }
  if (identifiers.phone && identifiers.phone.trim()) {
    const cleanPhone = identifiers.phone.replace(/\s+/g, '').trim();
    if (cleanPhone) stmt.run(generateId(), 'phone', cleanPhone, userId, banId, nowIso);
  }
  if (identifiers.deviceId && identifiers.deviceId.trim()) {
    stmt.run(generateId(), 'device', identifiers.deviceId.trim(), userId, banId, nowIso);
  }
}

export function clearBannedIdentifiersForUser(userId: string) {
  db.prepare('DELETE FROM banned_identifiers WHERE user_id = ?').run(userId);
}

export function findPermanentBanByIdentifier(identifiers: {
  email?: string | null;
  phone?: string | null;
  deviceId?: string | null;
}) {
  if (identifiers.email && identifiers.email.trim()) {
    const row = db
      .prepare("SELECT * FROM banned_identifiers WHERE identifier_type = 'email' AND identifier_value = ? LIMIT 1")
      .get(identifiers.email.trim().toLowerCase()) as any;
    if (row) return { type: 'email', ...row };
  }
  if (identifiers.phone && identifiers.phone.trim()) {
    const cleanPhone = identifiers.phone.replace(/\s+/g, '').trim();
    if (cleanPhone) {
      const row = db
        .prepare("SELECT * FROM banned_identifiers WHERE identifier_type = 'phone' AND identifier_value = ? LIMIT 1")
        .get(cleanPhone) as any;
      if (row) return { type: 'phone', ...row };
    }
  }
  if (identifiers.deviceId && identifiers.deviceId.trim()) {
    const row = db
      .prepare("SELECT * FROM banned_identifiers WHERE identifier_type = 'device' AND identifier_value = ? LIMIT 1")
      .get(identifiers.deviceId.trim()) as any;
    if (row) return { type: 'device', ...row };
  }
  return null;
}

export function findUserByEmail(email: string): DbUserRow | undefined {
  return db
    .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')
    .get(email.trim()) as unknown as DbUserRow | undefined;
}

export function findUserById(userId: string): DbUserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbUserRow
    | undefined;
}

export function getProfileById(userId: string) {
  const row = db.prepare('SELECT * FROM profiles WHERE id = ? LIMIT 1').get(userId) as unknown as
    | DbProfileRow
    | undefined;
  return formatProfile(row);
}

export function getProfileByUsername(username: string) {
  const row = db
    .prepare('SELECT * FROM profiles WHERE LOWER(username) = LOWER(?) LIMIT 1')
    .get(username.trim()) as unknown as DbProfileRow | undefined;
  return formatProfile(row);
}

export function findOtherUserByPhone(
  phoneHash: string | null | undefined,
  e164Phone: string | null | undefined,
  excludeUserId: string
): { id: string; username: string } | null {
  const cleanHash = typeof phoneHash === 'string' ? phoneHash.trim() : '';
  const cleanPhone = typeof e164Phone === 'string' ? e164Phone.trim() : '';
  if (!cleanHash && !cleanPhone) return null;

  if (cleanHash && cleanPhone) {
    const row = db
      .prepare('SELECT id, username FROM profiles WHERE id != ? AND (phone_hash = ? OR phone_number = ?) LIMIT 1')
      .get(excludeUserId, cleanHash, cleanPhone) as { id: string; username: string } | undefined;
    return row || null;
  }
  if (cleanHash) {
    const row = db
      .prepare('SELECT id, username FROM profiles WHERE id != ? AND phone_hash = ? LIMIT 1')
      .get(excludeUserId, cleanHash) as { id: string; username: string } | undefined;
    return row || null;
  }
  const row = db
    .prepare('SELECT id, username FROM profiles WHERE id != ? AND phone_number = ? LIMIT 1')
    .get(excludeUserId, cleanPhone) as { id: string; username: string } | undefined;
  return row || null;
}

export function upsertProfile(data: {
  id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  bio?: string | null;
  gender?: string | null;
  country?: string | null;
  email?: string | null;
  phone_number?: string | null;
  phone_hash?: string | null;
  age?: number | null;
  is_private?: boolean | number;
  find_friends_enabled?: boolean | number;
  city?: string | null;
  region?: string | null;
  location_source?: string | null;
  use_my_location?: boolean | number;
  cloudinary_public_id?: string | null;
  b2_file_id?: string | null;
  b2_file_name?: string | null;
  is_online?: boolean;
  is_verified?: boolean | number;
  bubble_style?: string | null;
  last_seen?: string;
}) {
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(data.id) as unknown as
    | DbProfileRow
    | undefined;
  const nowIso = new Date().toISOString();
  const cleanUsername = String(data.username || existing?.username || `user_${data.id.slice(0, 6)}`)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');

  const toBit = (val: boolean | number | undefined, fallback: number) =>
    val === undefined ? fallback : val ? 1 : 0;

  const resolvedBubbleStyle =
    data.bubble_style && isValidBubbleId(data.bubble_style)
      ? data.bubble_style
      : existing?.bubble_style && isValidBubbleId(existing.bubble_style)
        ? existing.bubble_style
        : DEFAULT_BUBBLE_ID;

  if (existing) {
    db.prepare(`
      UPDATE profiles SET
        username = ?,
        display_name = ?,
        avatar_url = ?,
        bio = ?,
        gender = ?,
        country = ?,
        email = ?,
        phone_number = ?,
        phone_hash = ?,
        age = ?,
        is_private = ?,
        find_friends_enabled = ?,
        city = ?,
        region = ?,
        location_source = ?,
        use_my_location = ?,
        cloudinary_public_id = ?,
        b2_file_id = ?,
        b2_file_name = ?,
        is_online = ?,
        is_verified = ?,
        bubble_style = ?,
        last_seen = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      cleanUsername,
      data.display_name ?? existing.display_name,
      data.avatar_url !== undefined ? data.avatar_url : existing.avatar_url,
      data.bio !== undefined ? data.bio : existing.bio,
      data.gender !== undefined ? data.gender : existing.gender,
      data.country !== undefined ? data.country : existing.country,
      data.email !== undefined ? data.email : existing.email,
      data.phone_number !== undefined ? data.phone_number : existing.phone_number,
      data.phone_hash !== undefined ? data.phone_hash : existing.phone_hash,
      data.age !== undefined ? data.age : existing.age,
      1,
      toBit(data.find_friends_enabled, existing.find_friends_enabled ?? 1),
      data.city !== undefined ? data.city : existing.city,
      data.region !== undefined ? data.region : existing.region,
      data.location_source !== undefined ? data.location_source : existing.location_source,
      toBit(data.use_my_location, existing.use_my_location ?? 1),
      data.cloudinary_public_id !== undefined
        ? data.cloudinary_public_id
        : existing.cloudinary_public_id,
      data.b2_file_id !== undefined ? data.b2_file_id : existing.b2_file_id,
      data.b2_file_name !== undefined ? data.b2_file_name : existing.b2_file_name,
      data.is_online !== undefined ? (data.is_online ? 1 : 0) : existing.is_online,
      toBit(data.is_verified, existing.is_verified ?? 0),
      resolvedBubbleStyle,
      data.last_seen || nowIso,
      nowIso,
      data.id
    );
  } else {
    db.prepare(`
      INSERT INTO profiles (
        id, username, display_name, avatar_url, bio, gender, country,
        email, phone_number, phone_hash, age, is_private, find_friends_enabled,
        city, region, location_source, use_my_location,
        cloudinary_public_id, b2_file_id, b2_file_name,
        is_online, is_verified, bubble_style, last_seen, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.id,
      cleanUsername,
      data.display_name || cleanUsername,
      data.avatar_url ?? null,
      data.bio ?? 'Hey there! I am using LiveConnect.',
      data.gender ?? null,
      data.country ?? 'India',
      data.email ?? null,
      data.phone_number ?? null,
      data.phone_hash ?? null,
      data.age ?? null,
      1,
      toBit(data.find_friends_enabled, 1),
      data.city ?? null,
      data.region ?? null,
      data.location_source ?? null,
      toBit(data.use_my_location, 1),
      data.cloudinary_public_id ?? null,
      data.b2_file_id ?? null,
      data.b2_file_name ?? null,
      data.is_online ? 1 : 0,
      toBit(data.is_verified, 0),
      resolvedBubbleStyle,
      data.last_seen || nowIso,
      nowIso,
      nowIso
    );
  }
  return getProfileById(data.id)!;
}

export function getProfileBubbleStyle(userId: string): string {
  if (!userId) return DEFAULT_BUBBLE_ID;
  const row = db
    .prepare('SELECT bubble_style FROM profiles WHERE id = ? LIMIT 1')
    .get(userId) as { bubble_style?: string | null } | undefined;
  const raw = row?.bubble_style;
  return raw && isValidBubbleId(raw) ? raw : DEFAULT_BUBBLE_ID;
}

export function updateProfileBubbleStyle(userId: string, bubbleId: string): string {
  if (!isValidBubbleId(bubbleId)) {
    throw new Error('Invalid bubble style id');
  }
  const nowIso = new Date().toISOString();
  db.prepare('UPDATE profiles SET bubble_style = ?, updated_at = ? WHERE id = ?').run(
    bubbleId,
    nowIso,
    userId
  );
  return bubbleId;
}

export function handleOwnerDepartureFromFamilies(userId: string) {
  const ownedFamilies = db
    .prepare('SELECT id, name, owner_id FROM families WHERE owner_id = ?')
    .all(userId) as Array<{ id: string; name: string; owner_id: string }>;

  const nowIso = new Date().toISOString();

  for (const fam of ownedFamilies) {
    // 1. Oldest active Admin (earliest joined_at)
    let successor = db
      .prepare(
        `SELECT user_id, display_name, username FROM family_members
         WHERE family_id = ? AND status = 'active' AND role = 'admin' AND user_id != ?
         ORDER BY joined_at ASC LIMIT 1`
      )
      .get(fam.id, userId) as { user_id: string; display_name: string; username: string } | undefined;

    // 2. Fallback: Oldest active Member (earliest joined_at)
    if (!successor) {
      successor = db
        .prepare(
          `SELECT user_id, display_name, username FROM family_members
           WHERE family_id = ? AND status = 'active' AND role = 'member' AND user_id != ?
           ORDER BY joined_at ASC LIMIT 1`
        )
        .get(fam.id, userId) as { user_id: string; display_name: string; username: string } | undefined;
    }

    if (successor) {
      db.prepare("UPDATE family_members SET role = 'owner', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
        nowIso,
        fam.id,
        successor.user_id
      );
      db.prepare("UPDATE family_members SET status = 'left', role = 'member', updated_at = ? WHERE family_id = ? AND user_id = ?").run(
        nowIso,
        fam.id,
        userId
      );
      const countRow = db
        .prepare("SELECT COUNT(*) as cnt FROM family_members WHERE family_id = ? AND status = 'active'")
        .get(fam.id) as { cnt: number };
      const sysMsgId = `fmsg_${generateId().replace(/-/g, '').slice(0, 20)}`;
      const successorName = successor.display_name || successor.username || 'Member';
      const sysText = `Ownership transferred to ${successorName}`;
      db.prepare(`
        INSERT INTO family_messages (
          id, family_id, sender_id, sender_name, type, content, mentions_json, reactions_json, is_pinned, is_deleted, created_at, updated_at
        ) VALUES (?, ?, 'system', 'System', 'system', ?, '[]', '{}', 0, 0, ?, ?)
      `).run(sysMsgId, fam.id, sysText, nowIso, nowIso);
      db.prepare(`
        UPDATE families SET
          owner_id = ?,
          member_count = ?,
          last_message_id = ?,
          last_message_text = ?,
          last_message_sender_id = 'system',
          last_message_sender_name = 'System',
          last_message_at = ?,
          updated_at = ?
        WHERE id = ?
      `).run(successor.user_id, Number(countRow?.cnt || 1), sysMsgId, sysText, nowIso, nowIso, fam.id);
    } else {
      // No active members left -> clean up empty Family
      db.prepare('DELETE FROM family_polls WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_events WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_lists WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_albums WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_message_reads WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_typing_status WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_messages WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_requests WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_invites WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM family_members WHERE family_id = ?').run(fam.id);
      db.prepare('DELETE FROM families WHERE id = ?').run(fam.id);
    }
  }
}

export function isAccountDeleted(userId: string): boolean {
  if (!userId) return false;
  const row = db
    .prepare('SELECT 1 FROM deleted_accounts WHERE user_id = ? LIMIT 1')
    .get(userId);
  return Boolean(row);
}

export function recordDeletedAccountTombstone(params: {
  userId: string;
  email?: string | null;
  deletedBy: string;
  reason?: string | null;
  deletedAt?: string;
}) {
  if (!params.userId) return;
  db.prepare(
    `INSERT OR REPLACE INTO deleted_accounts (user_id, email, deleted_by, reason, deleted_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    params.userId,
    params.email ? String(params.email).trim().toLowerCase() : null,
    params.deletedBy || params.userId,
    params.reason ? String(params.reason).slice(0, 300) : null,
    params.deletedAt || new Date().toISOString()
  );
}

export function deleteAccountCompletely(userId: string, preserveBannedIdentifiers = false) {
  handleOwnerDepartureFromFamilies(userId);

  const memberFamilies = db
    .prepare("SELECT family_id FROM family_members WHERE user_id = ? AND status = 'active'")
    .all(userId) as Array<{ family_id: string }>;

  db.prepare('DELETE FROM family_message_reads WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM family_typing_status WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM family_requests WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM family_invites WHERE inviter_id = ? OR invitee_id = ?').run(userId, userId);
  db.prepare('DELETE FROM family_members WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM family_invite_daily_limits WHERE user_id = ?').run(userId);

  const nowIso = new Date().toISOString();
  for (const row of memberFamilies) {
    const cnt = db
      .prepare("SELECT COUNT(*) as cnt FROM family_members WHERE family_id = ? AND status = 'active'")
      .get(row.family_id) as { cnt: number };
    db.prepare('UPDATE families SET member_count = ?, updated_at = ? WHERE id = ?').run(
      Number(cnt?.cnt || 0),
      nowIso,
      row.family_id
    );
  }

  db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM webauthn_challenges WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM user_security WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM step_up_link_challenges WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM security_alerts WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM revoked_sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM user_warnings WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM support_ticket_replies WHERE sender_id = ?').run(userId);
  db.prepare('DELETE FROM support_tickets WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM follows WHERE follower_id = ? OR following_id = ?').run(userId, userId);
  db.prepare('DELETE FROM follow_requests WHERE requester_id = ? OR target_id = ?').run(userId, userId);
  db.prepare('DELETE FROM friendships WHERE user_a = ? OR user_b = ?').run(userId, userId);
  db.prepare('DELETE FROM friend_requests WHERE requester_id = ? OR target_id = ?').run(userId, userId);
  db.prepare('DELETE FROM dismissed_suggestions WHERE user_id = ? OR target_id = ?').run(userId, userId);
  db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? OR blocked_id = ?').run(userId, userId);
  db.prepare('DELETE FROM notifications WHERE user_id = ? OR actor_id = ?').run(userId, userId);
  db.prepare('DELETE FROM official_chat_user_state WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM official_chat_user_deleted WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM calls WHERE caller_id = ? OR callee_id = ?').run(userId, userId);
  db.prepare('DELETE FROM deleted_calls WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM message_reads WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM conversation_members WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM deleted_conversations WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM messages WHERE sender_id = ?').run(userId);
  db.prepare('DELETE FROM appeals WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM verification_requests WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM bans WHERE user_id = ?').run(userId);
  if (!preserveBannedIdentifiers) {
    db.prepare('DELETE FROM banned_identifiers WHERE user_id = ?').run(userId);
  }
  db.prepare(
    'UPDATE profiles SET phone_number = NULL, phone_hash = NULL, age = NULL, city = NULL, region = NULL, location_source = NULL, use_my_location = 0 WHERE id = ?'
  ).run(userId);
  db.prepare('DELETE FROM profiles WHERE id = ?').run(userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
}

// ---------- App Settings, Banned Words & Analytics Helpers ----------

export function getAppSetting(key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ? LIMIT 1').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : fallback;
}

export function setAppSetting(key: string, value: string, updatedBy: string) {
  db.prepare(
    'INSERT OR REPLACE INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)'
  ).run(key, String(value), updatedBy, new Date().toISOString());
}

export function getSocialMediaHandles(): SocialMediaHandleRecord[] {
  const raw = getAppSetting('social_media_handles', '');
  if (!raw) return DEFAULT_SOCIAL_MEDIA_HANDLES;
  try {
    const parsed = JSON.parse(raw);
    const res = normalizeSocialMediaHandlesInput(parsed);
    return res.ok ? res.handles : DEFAULT_SOCIAL_MEDIA_HANDLES;
  } catch {
    return DEFAULT_SOCIAL_MEDIA_HANDLES;
  }
}

export function listBannedWords() {
  return db
    .prepare('SELECT id, word, word_lower, match_mode, action, created_by, created_at, updated_at FROM banned_words ORDER BY word_lower ASC')
    .all() as Array<{
      id: string;
      word: string;
      word_lower: string;
      match_mode: 'substring' | 'exact';
      action: 'block' | 'flag';
      created_by: string | null;
      created_at: string;
      updated_at: string;
    }>;
}

export function findMatchedBannedWords(text: string): Array<{ id: string; word: string; action: 'block' | 'flag' }> {
  const clean = String(text || '').trim().toLowerCase();
  if (!clean) return [];
  const words = listBannedWords();
  const matched: Array<{ id: string; word: string; action: 'block' | 'flag' }> = [];
  for (const w of words) {
    const term = w.word_lower;
    if (!term) continue;
    if (w.match_mode === 'exact') {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(^|[^a-z0-9_])${escaped}($|[^a-z0-9_])`, 'i');
      if (regex.test(clean)) {
        matched.push({ id: w.id, word: w.word, action: w.action });
      }
    } else if (clean.includes(term)) {
      matched.push({ id: w.id, word: w.word, action: w.action });
    }
  }
  return matched;
}

export function recordActivityEvent(
  eventTypeOrPayload:
    | string
    | { eventType: string; userId?: string | null; familyId?: string | null; callType?: string | null },
  userId?: string | null,
  familyId?: string | null,
  callType?: string | null
) {
  try {
    const resolvedType =
      typeof eventTypeOrPayload === 'string' ? eventTypeOrPayload : eventTypeOrPayload.eventType;
    const resolvedUserId =
      typeof eventTypeOrPayload === 'string' ? userId ?? null : eventTypeOrPayload.userId ?? null;
    const resolvedFamilyId =
      typeof eventTypeOrPayload === 'string' ? familyId ?? null : eventTypeOrPayload.familyId ?? null;
    const resolvedCallType =
      typeof eventTypeOrPayload === 'string' ? callType ?? null : eventTypeOrPayload.callType ?? null;
    if (!resolvedType) return;
    db.prepare(
      'INSERT INTO activity_events (id, event_type, user_id, family_id, call_type, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      generateId(),
      resolvedType,
      resolvedUserId,
      resolvedFamilyId,
      resolvedCallType,
      new Date().toISOString()
    );
  } catch {}
}

export const SERVER_BOOT_ID = crypto.randomBytes(8).toString('hex');

export type FriendResolutionAction = 'accepted' | 'rejected' | 'cancelled' | 'removed';

interface SignedSocialFriendEntry {
  p: string;
  cb: string;
  ca: string;
  fs?: 1;
  un?: string;
  dn?: string;
  av?: string | null;
}

interface SignedSocialRequestEntry {
  p: string;
  ca: string;
  fs?: 1;
  un?: string;
  dn?: string;
  av?: string | null;
}

interface SignedSocialResolutionEntry {
  p: string;
  a: FriendResolutionAction;
  at: string;
}

interface SignedSocialSnapshotPayload {
  v: 1;
  uid: string;
  iat: number;
  fr: SignedSocialFriendEntry[];
  out: SignedSocialRequestEntry[];
  inc: SignedSocialRequestEntry[];
  res: SignedSocialResolutionEntry[];
}

const snapshotPeerHints = new Map<
  string,
  { id: string; username: string; display_name: string; avatar_url: string | null }
>();

export function getSnapshotPeerHint(peerId: string) {
  return snapshotPeerHints.get(peerId) || null;
}

function getSocialSnapshotSigningSecret(): string {
  return getDeterministicProjectSecret('liveconnect-social-snapshot-v1');
}

function orderedFriendPair(u1: string, u2: string): [string, string] {
  return u1 < u2 ? [u1, u2] : [u2, u1];
}

export function recordFriendResolution(
  userId: string,
  peerId: string,
  action: FriendResolutionAction,
  resolvedAtIso?: string
): void {
  if (!userId || !peerId || userId === peerId) return;
  const at = resolvedAtIso || new Date().toISOString();
  try {
    const existing = db
      .prepare('SELECT resolved_at FROM friend_request_resolutions WHERE user_id = ? AND peer_id = ? LIMIT 1')
      .get(userId, peerId) as { resolved_at?: string } | undefined;
    if (existing?.resolved_at && Date.parse(existing.resolved_at) > Date.parse(at)) {
      return;
    }
    db.prepare(
      `INSERT INTO friend_request_resolutions (user_id, peer_id, action, resolved_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, peer_id) DO UPDATE SET action = excluded.action, resolved_at = excluded.resolved_at`
    ).run(userId, peerId, action, at);
  } catch {}
}

export function clearFriendResolution(userId: string, peerId: string): void {
  if (!userId || !peerId) return;
  try {
    db.prepare('DELETE FROM friend_request_resolutions WHERE user_id = ? AND peer_id = ?').run(userId, peerId);
  } catch {}
}

export function getFriendResolution(
  userId: string,
  peerId: string
): { action: FriendResolutionAction; resolved_at: string } | null {
  if (!userId || !peerId) return null;
  try {
    const row = db
      .prepare('SELECT action, resolved_at FROM friend_request_resolutions WHERE user_id = ? AND peer_id = ? LIMIT 1')
      .get(userId, peerId) as { action: FriendResolutionAction; resolved_at: string } | undefined;
    return row || null;
  } catch {
    return null;
  }
}

export function isRequestStaleByResolution(
  userId: string,
  peerId: string,
  reqCreatedAtIso?: string | null
): { stale: boolean; action?: FriendResolutionAction; resolvedAt?: string } {
  const r1 = getFriendResolution(userId, peerId);
  const r2 = getFriendResolution(peerId, userId);
  const candidates = [r1, r2].filter(Boolean) as Array<{ action: FriendResolutionAction; resolved_at: string }>;
  if (candidates.length === 0) return { stale: false };
  candidates.sort((a, b) => Date.parse(b.resolved_at) - Date.parse(a.resolved_at));
  const latest = candidates[0];
  const resolvedMs = Date.parse(latest.resolved_at);
  const reqMs = reqCreatedAtIso ? Date.parse(reqCreatedAtIso) : 0;
  // Note: if createdAt is missing or <= resolvedAt (+2s clock slack tolerance only when same second, actually strict >= is safe when both ISO are from server/now)
  if (!reqCreatedAtIso || !Number.isFinite(reqMs) || resolvedMs >= reqMs) {
    return { stale: true, action: latest.action, resolvedAt: latest.resolved_at };
  }
  return { stale: false };
}

function getPeerProfileBrief(peerId: string): { un?: string; dn?: string; av?: string | null } {
  try {
    const row = db
      .prepare('SELECT username, display_name, avatar_url FROM profiles WHERE id = ? LIMIT 1')
      .get(peerId) as { username?: string; display_name?: string; avatar_url?: string | null } | undefined;
    if (row?.username) {
      return {
        un: String(row.username).slice(0, 32),
        dn: String(row.display_name || row.username).slice(0, 80),
        av: row.avatar_url && String(row.avatar_url).length <= 512 ? String(row.avatar_url) : undefined,
      };
    }
  } catch {}
  const hint = snapshotPeerHints.get(peerId);
  if (hint?.username) {
    return {
      un: hint.username.slice(0, 32),
      dn: hint.display_name.slice(0, 80),
      av: hint.avatar_url && hint.avatar_url.length <= 512 ? hint.avatar_url : undefined,
    };
  }
  return {};
}

export function buildSignedSocialSnapshotToken(userId: string): string {
  const frRows = db
    .prepare(
      'SELECT user_a, user_b, created_by, created_at, firestore_synced FROM friendships WHERE user_a = ? OR user_b = ? ORDER BY created_at DESC LIMIT 300'
    )
    .all(userId, userId) as Array<{
      user_a: string;
      user_b: string;
      created_by: string;
      created_at: string;
      firestore_synced?: number;
    }>;

  const fr: SignedSocialFriendEntry[] = frRows
    .map((r) => {
      const peerId = r.user_a === userId ? r.user_b : r.user_a;
      if (!peerId || peerId === userId) return null;
      const brief = getPeerProfileBrief(peerId);
      const entry: SignedSocialFriendEntry = {
        p: peerId,
        cb: String(r.created_by || userId),
        ca: String(r.created_at || new Date().toISOString()),
        ...(r.firestore_synced ? { fs: 1 as const } : {}),
        ...brief,
      };
      return entry;
    })
    .filter(Boolean) as SignedSocialFriendEntry[];

  const outRows = db
    .prepare(
      "SELECT target_id, created_at, firestore_synced FROM friend_requests WHERE requester_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 150"
    )
    .all(userId) as Array<{ target_id: string; created_at: string; firestore_synced?: number }>;

  const out: SignedSocialRequestEntry[] = outRows
    .filter((r) => r.target_id && r.target_id !== userId)
    .map((r) => ({
      p: r.target_id,
      ca: String(r.created_at || new Date().toISOString()),
      ...(r.firestore_synced ? { fs: 1 as const } : {}),
    }));

  const incRows = db
    .prepare(
      "SELECT requester_id, created_at, firestore_synced FROM friend_requests WHERE target_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 150"
    )
    .all(userId) as Array<{ requester_id: string; created_at: string; firestore_synced?: number }>;

  const inc: SignedSocialRequestEntry[] = incRows
    .filter((r) => r.requester_id && r.requester_id !== userId)
    .map((r) => {
      const brief = getPeerProfileBrief(r.requester_id);
      return {
        p: r.requester_id,
        ca: String(r.created_at || new Date().toISOString()),
        ...(r.firestore_synced ? { fs: 1 as const } : {}),
        ...brief,
      };
    });

  const resRows = db
    .prepare(
      'SELECT peer_id, action, resolved_at FROM friend_request_resolutions WHERE user_id = ? ORDER BY resolved_at DESC LIMIT 150'
    )
    .all(userId) as Array<{ peer_id: string; action: FriendResolutionAction; resolved_at: string }>;

  const res: SignedSocialResolutionEntry[] = resRows
    .filter((r) => r.peer_id && r.action && r.resolved_at)
    .map((r) => ({
      p: r.peer_id,
      a: r.action,
      at: r.resolved_at,
    }));

  const payload: SignedSocialSnapshotPayload = {
    v: 1,
    uid: userId,
    iat: Math.floor(Date.now() / 1000),
    fr,
    out,
    inc,
    res,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSocialSnapshotSigningSecret())
    .update(`lcsoc1:${payloadB64}`)
    .digest('base64url');
  return `lcsoc1.${payloadB64}.${sig}`;
}

export function hydrateSocialSnapshotFromToken(
  token: string | null | undefined,
  expectedUserId: string
): boolean {
  if (!token || typeof token !== 'string' || !token.startsWith('lcsoc1.') || !expectedUserId) {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSocialSnapshotSigningSecret())
    .update(`lcsoc1:${payloadB64}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  let parsed: SignedSocialSnapshotPayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  if (!parsed || parsed.v !== 1 || parsed.uid !== expectedUserId) {
    return false;
  }

  const isPairBlocked = (peerId: string): boolean => {
    try {
      return Boolean(
        db
          .prepare(
            'SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1'
          )
          .get(expectedUserId, peerId, peerId, expectedUserId)
      );
    } catch {
      return false;
    }
  };

  const cacheHint = (entry: { p: string; un?: string; dn?: string; av?: string | null }) => {
    if (entry.p && entry.un) {
      snapshotPeerHints.set(entry.p, {
        id: entry.p,
        username: entry.un,
        display_name: entry.dn || entry.un,
        avatar_url: entry.av || null,
      });
    }
  };

  // 1. Restore explicit resolutions (newest timestamp wins)
  if (Array.isArray(parsed.res)) {
    for (const r of parsed.res) {
      if (!r?.p || r.p === expectedUserId || !r.a || !r.at) continue;
      if (!['accepted', 'rejected', 'cancelled', 'removed'].includes(r.a)) continue;
      recordFriendResolution(expectedUserId, r.p, r.a, r.at);
    }
  }

  const insertFriend = db.prepare(
    'INSERT OR IGNORE INTO friendships (user_a, user_b, created_by, created_at, firestore_synced) VALUES (?, ?, ?, ?, ?)'
  );
  const deletePairReq = db.prepare(
    'DELETE FROM friend_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)'
  );
  const insertReq = db.prepare(
    "INSERT OR IGNORE INTO friend_requests (requester_id, target_id, status, created_at, firestore_synced) VALUES (?, ?, 'pending', ?, ?)"
  );

  // 2. Restore confirmed friendships unless explicitly removed AFTER createdAt
  if (Array.isArray(parsed.fr)) {
    for (const f of parsed.fr) {
      if (!f?.p || f.p === expectedUserId) continue;
      cacheHint(f);
      if (isPairBlocked(f.p)) continue;

      const r1 = getFriendResolution(expectedUserId, f.p);
      const r2 = getFriendResolution(f.p, expectedUserId);
      const friendMs = Date.parse(f.ca || '') || 0;
      const wasRemovedAfter = [r1, r2].some(
        (res) => res?.action === 'removed' && Date.parse(res.resolved_at) > friendMs
      );
      if (wasRemovedAfter) continue;

      const [a, b] = orderedFriendPair(expectedUserId, f.p);
      insertFriend.run(a, b, f.cb || expectedUserId, f.ca || new Date().toISOString(), f.fs ? 1 : 0);
      deletePairReq.run(a, b, b, a);
    }
  }

  // 3. Enforce resolutions over any SQLite friend_requests
  const activeResRows = db
    .prepare('SELECT peer_id, resolved_at FROM friend_request_resolutions WHERE user_id = ?')
    .all(expectedUserId) as Array<{ peer_id: string; resolved_at: string }>;
  for (const resRow of activeResRows) {
    db.prepare(
      'DELETE FROM friend_requests WHERE ((requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)) AND created_at <= ?'
    ).run(expectedUserId, resRow.peer_id, resRow.peer_id, expectedUserId, resRow.resolved_at);
  }

  // 4. Restore outgoing requests unless already friends or resolved after req.createdAt
  if (Array.isArray(parsed.out)) {
    for (const o of parsed.out) {
      if (!o?.p || o.p === expectedUserId) continue;
      if (isPairBlocked(o.p)) continue;
      const [a, b] = orderedFriendPair(expectedUserId, o.p);
      const alreadyFr = db.prepare('SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? LIMIT 1').get(a, b);
      if (alreadyFr) continue;
      const stale = isRequestStaleByResolution(expectedUserId, o.p, o.ca);
      if (stale.stale) continue;
      insertReq.run(expectedUserId, o.p, o.ca || new Date().toISOString(), o.fs ? 1 : 0);
    }
  }

  // 5. Restore incoming requests unless already friends or resolved after req.createdAt
  if (Array.isArray(parsed.inc)) {
    for (const incItem of parsed.inc) {
      if (!incItem?.p || incItem.p === expectedUserId) continue;
      cacheHint(incItem);
      if (isPairBlocked(incItem.p)) continue;
      const [a, b] = orderedFriendPair(expectedUserId, incItem.p);
      const alreadyFr = db.prepare('SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? LIMIT 1').get(a, b);
      if (alreadyFr) continue;
      const stale = isRequestStaleByResolution(expectedUserId, incItem.p, incItem.ca);
      if (stale.stale) continue;
      insertReq.run(incItem.p, expectedUserId, incItem.ca || new Date().toISOString(), incItem.fs ? 1 : 0);
    }
  }

  return true;
}
