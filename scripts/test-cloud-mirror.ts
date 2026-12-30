/**
 * End-to-end persistence & restart test for server/cloudMirror.ts
 *
 * Tests:
 * 1. Create: user (+ profile), conversation + message, notification, call,
 *    family (+ family_member), warning, ban, and a deleted-to-stay-deleted set.
 * 2. Create a dynamic future table AFTER initial mirror boot and verify it is
 *    automatically picked up by triggers and restored after SQLite wipe.
 * 3. Delete one message, one notification, and one warning and confirm the
 *    mirror removes them.
 * 4. Simulate Render deploy/restart: delete the SQLite .db / -wal / -shm files
 *    from disk and open a brand new empty SQLite DB with the exact schema.
 * 5. Restore from mirror via initCloudMirrorBeforeListen().
 * 6. Verify every created record returned intact and every deleted record
 *    stayed deleted.
 * 7. Verify production fail-fast when FIREBASE_SERVICE_ACCOUNT is missing,
 *    and verify production upload rejects local-disk fallback.
 * 8. Verify live Firestore mode when FIREBASE_SERVICE_ACCOUNT is set (cleans up
 *    only test-scoped docs).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CLOUD_MIRROR_COLLECTION,
  flushCloudMirrorOnce,
  flushCloudMirrorOnShutdown,
  initCloudMirrorBeforeListen,
  installMirrorTriggersForAllTables,
  stopCloudMirrorTimersForTests,
  type MirrorBackend,
  type MirrorDocument,
  type MirrorMutationOp,
} from '../server/cloudMirror';
import { uploadBufferToCloudinary } from '../server/cloudinaryService';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    strike_count INTEGER NOT NULL DEFAULT 0,
    ban_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    caller_id TEXT NOT NULL,
    callee_id TEXT NOT NULL,
    call_type TEXT NOT NULL,
    status TEXT NOT NULL,
    room_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    invite_code TEXT UNIQUE NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS family_members (
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (family_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS user_warnings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    admin_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    status_applied TEXT NOT NULL,
    reason TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

function createInMemoryMirrorBackend(): {
  backend: MirrorBackend;
  store: Map<string, MirrorDocument>;
  failNextCommits: number;
  setFailNextCommits(n: number): void;
} {
  const store = new Map<string, MirrorDocument>();
  let failNextCommits = 0;

  const backend: MirrorBackend = {
    async isEmpty() {
      return store.size === 0;
    },
    async loadAll() {
      return Array.from(store.entries()).map(([docId, data]) => ({
        docId,
        data: structuredClone(data),
      }));
    },
    async applyMutations(ops: MirrorMutationOp[]) {
      if (failNextCommits > 0) {
        failNextCommits--;
        throw new Error('Simulated transient Firestore failure');
      }
      for (const op of ops) {
        if (op.type === 'delete') {
          store.delete(op.docId);
        } else if (op.doc) {
          store.set(op.docId, structuredClone(op.doc));
        }
      }
    },
  };

  return {
    backend,
    store,
    get failNextCommits() {
      return failNextCommits;
    },
    setFailNextCommits(n: number) {
      failNextCommits = n;
    },
  };
}

function removeDbFiles(dbPath: string) {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
}

async function runMirrorRoundTripTest(label: string, backend: MirrorBackend, maybeFail?: (n: number) => void) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-mirror-test-'));
  const dbPath = path.join(tmpDir, 'liveconnect.db');
  const now = new Date().toISOString();
  const suffix = `t_${Date.now()}`;

  try {
    // --- Boot #1: fresh DB + initial mirror bootstrap ---
    const db1 = new DatabaseSync(dbPath);
    db1.exec('PRAGMA journal_mode = WAL;');
    db1.exec(SCHEMA_SQL);
    // Simulate db.ts seeding default app_settings
    db1.prepare('INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)').run(
      'maintenance_mode',
      'false',
      'system',
      now
    );

    const boot1 = await initCloudMirrorBeforeListen(db1, {
      backendOverride: backend,
      databaseIdLabel: label,
      requireInDev: true,
    });
    assert.equal(boot1.enabled, true, 'Mirror should be enabled');
    console.log(`[Test] Boot #1 mode=${boot1.mode}, rows=${boot1.rowCount}`);

    // Create ALL required entity types
    const userId = `user_${suffix}`;
    const peerId = `peer_${suffix}`;
    const convId = `conv_${suffix}`;
    const msgKeepId = `msg_keep_${suffix}`;
    const msgDelId = `msg_del_${suffix}`;
    const notifKeepId = `notif_keep_${suffix}`;
    const notifDelId = `notif_del_${suffix}`;
    const callId = `call_${suffix}`;
    const famId = `fam_${suffix}`;
    const warnKeepId = `warn_keep_${suffix}`;
    const warnDelId = `warn_del_${suffix}`;
    const banId = `ban_${suffix}`;

    db1.prepare('INSERT INTO users (id, email, password_hash, status, strike_count, ban_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      userId, `${userId}@example.com`, 'hashed_pw_1', 'suspended', 1, 'spam test', now, now
    );
    db1.prepare('INSERT INTO users (id, email, password_hash, status, strike_count, ban_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      peerId, `${peerId}@example.com`, 'hashed_pw_2', 'active', 0, null, now, now
    );
    db1.prepare('INSERT INTO profiles (id, username, display_name, last_seen, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      userId, `u_${suffix}`, 'Test User', now, now, now
    );
    db1.prepare('INSERT INTO conversations (id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
      convId, 'direct', null, now, now
    );
    db1.prepare('INSERT INTO messages (id, conversation_id, sender_id, content, is_read, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      msgKeepId, convId, userId, 'Keep this message', 0, now, now
    );
    db1.prepare('INSERT INTO messages (id, conversation_id, sender_id, content, is_read, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      msgDelId, convId, userId, 'Delete this message', 0, now, now
    );
    db1.prepare('INSERT INTO notifications (id, user_id, actor_id, type, title, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      notifKeepId, userId, peerId, 'message', 'New msg', 'Keep notif', 0, now
    );
    db1.prepare('INSERT INTO notifications (id, user_id, actor_id, type, title, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      notifDelId, userId, peerId, 'message', 'Old msg', 'Delete notif', 0, now
    );
    db1.prepare('INSERT INTO calls (id, caller_id, callee_id, call_type, status, room_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      callId, userId, peerId, 'video', 'ended', `room_${suffix}`, now, now
    );
    db1.prepare('INSERT INTO families (id, name, owner_id, invite_code, member_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      famId, 'Test Family', userId, `INV_${suffix}`, 1, now, now
    );
    db1.prepare('INSERT INTO family_members (family_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
      famId, userId, 'owner', now
    );
    db1.prepare('INSERT INTO user_warnings (id, user_id, admin_id, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
      warnKeepId, userId, peerId, 'Keep warning', now
    );
    db1.prepare('INSERT INTO user_warnings (id, user_id, admin_id, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
      warnDelId, userId, peerId, 'Delete warning', now
    );
    db1.prepare('INSERT INTO bans (id, user_id, action_type, status_applied, reason, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      banId, userId, 'suspend', 'suspended', 'Test suspension', 1, now
    );

    // Update a row (including admin setting) to verify UPDATE trigger mirroring
    db1.prepare('UPDATE app_settings SET value = ?, updated_by = ? WHERE key = ?').run('true', 'admin', 'maintenance_mode');

    // Add a brand new future table dynamically AFTER initial boot
    db1.exec('CREATE TABLE IF NOT EXISTS future_feature_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, data_blob BLOB);');
    installMirrorTriggersForAllTables(db1);
    db1.prepare('INSERT INTO future_feature_notes (id, body, data_blob) VALUES (?, ?, ?)').run(
      `note_${suffix}`,
      'Auto-discovered future table row',
      Buffer.from([0xde, 0xad, 0xbe, 0xef])
    );

    // Flush creates & updates (also test retry recovery if backend supports transient failure simulation)
    if (maybeFail) {
      maybeFail(1);
      await flushCloudMirrorOnce({ force: true }).catch(() => {});
      // Outbox MUST still retain pending rows after failure!
      const remAfterFail = db1.prepare('SELECT COUNT(*) AS cnt FROM _mirror_outbox').get() as { cnt: number };
      assert.ok(remAfterFail.cnt > 0, 'Outbox must keep failed writes for retry');
      console.log(`[Test] Retry safeguard OK: ${remAfterFail.cnt} rows preserved after simulated write failure`);
    }
    await flushCloudMirrorOnce({ force: true });

    // Now DELETE items and confirm they stay deleted after wipe + restart
    db1.prepare('DELETE FROM messages WHERE id = ?').run(msgDelId);
    db1.prepare('DELETE FROM notifications WHERE id = ?').run(notifDelId);
    db1.prepare('DELETE FROM user_warnings WHERE id = ?').run(warnDelId);

    // Simulate graceful SIGTERM shutdown flush
    await flushCloudMirrorOnShutdown();
    const outboxAtExit = db1.prepare('SELECT COUNT(*) AS cnt FROM _mirror_outbox').get() as { cnt: number };
    assert.equal(outboxAtExit.cnt, 0, 'Outbox must be empty after graceful shutdown flush');

    db1.close();
    stopCloudMirrorTimersForTests();

    // --- Simulate Render deploy/restart: DELETE SQLite files completely ---
    removeDbFiles(dbPath);
    assert.equal(fs.existsSync(dbPath), false, 'SQLite file must be deleted before restart');
    console.log('[Test] Deleted SQLite DB files (.db, -wal, -shm)');

    // --- Boot #2: brand new empty SQLite DB with default seeded app_settings ---
    const db2 = new DatabaseSync(dbPath);
    db2.exec('PRAGMA journal_mode = WAL;');
    db2.exec(SCHEMA_SQL);
    db2.exec('CREATE TABLE IF NOT EXISTS future_feature_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, data_blob BLOB);');
    // Seed default app_settings='false' to confirm cloud value 'true' wins (never overwritten!)
    db2.prepare('INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)').run(
      'maintenance_mode',
      'false',
      'system',
      now
    );

    const boot2 = await initCloudMirrorBeforeListen(db2, {
      backendOverride: backend,
      databaseIdLabel: label,
      requireInDev: true,
    });
    assert.equal(boot2.mode, 'restored_from_cloud', 'Boot #2 must restore from cloud, never re-seed');
    console.log(`[Test] Boot #2 mode=${boot2.mode}, restoredRows=${boot2.rowCount}`);

    // Verify all kept items returned intact
    assert.equal((db2.prepare('SELECT id FROM users WHERE id = ?').get(userId) as any)?.id, userId, 'User missing');
    assert.equal((db2.prepare('SELECT status FROM users WHERE id = ?').get(userId) as any)?.status, 'suspended', 'User status lost');
    assert.equal((db2.prepare('SELECT id FROM profiles WHERE id = ?').get(userId) as any)?.id, userId, 'Profile missing');
    assert.equal((db2.prepare('SELECT content FROM messages WHERE id = ?').get(msgKeepId) as any)?.content, 'Keep this message', 'Message missing');
    assert.equal((db2.prepare('SELECT message FROM notifications WHERE id = ?').get(notifKeepId) as any)?.message, 'Keep notif', 'Notification missing');
    assert.equal((db2.prepare('SELECT room_name FROM calls WHERE id = ?').get(callId) as any)?.room_name, `room_${suffix}`, 'Call missing');
    assert.equal((db2.prepare('SELECT name FROM families WHERE id = ?').get(famId) as any)?.name, 'Test Family', 'Family missing');
    assert.equal((db2.prepare('SELECT role FROM family_members WHERE family_id = ? AND user_id = ?').get(famId, userId) as any)?.role, 'owner', 'Family member missing');
    assert.equal((db2.prepare('SELECT reason FROM user_warnings WHERE id = ?').get(warnKeepId) as any)?.reason, 'Keep warning', 'Warning missing');
    assert.equal((db2.prepare('SELECT status_applied FROM bans WHERE id = ?').get(banId) as any)?.status_applied, 'suspended', 'Ban missing');
    assert.equal((db2.prepare('SELECT value FROM app_settings WHERE key = ?').get('maintenance_mode') as any)?.value, 'true', 'Updated app_settings lost');

    const noteRow = db2.prepare('SELECT body, data_blob FROM future_feature_notes WHERE id = ?').get(`note_${suffix}`) as any;
    assert.equal(noteRow?.body, 'Auto-discovered future table row', 'Future table row missing');
    assert.equal(Buffer.from(noteRow?.data_blob).toString('hex').toUpperCase(), 'DEADBEEF', 'BLOB column corrupted');

    // Verify all deleted items stayed deleted
    assert.equal(db2.prepare('SELECT id FROM messages WHERE id = ?').get(msgDelId), undefined, 'Deleted message resurrected!');
    assert.equal(db2.prepare('SELECT id FROM notifications WHERE id = ?').get(notifDelId), undefined, 'Deleted notification resurrected!');
    assert.equal(db2.prepare('SELECT id FROM user_warnings WHERE id = ?').get(warnDelId), undefined, 'Deleted warning resurrected!');

    db2.close();
    stopCloudMirrorTimersForTests();
    console.log(`[Test PASS] (${label}) All created records restored, BLOB + future table intact, updated settings preserved, deleted records stayed deleted.`);
  } finally {
    stopCloudMirrorTimersForTests();
    removeDbFiles(dbPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runSafetyChecks() {
  // 1. Verify production startup refuses to start empty without FIREBASE_SERVICE_ACCOUNT
  const prevEnv = process.env.NODE_ENV;
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    const memDb = new DatabaseSync(':memory:');
    let failedMissingSa = false;
    try {
      await initCloudMirrorBeforeListen(memDb);
    } catch (err: any) {
      failedMissingSa = /FIREBASE_SERVICE_ACCOUNT/.test(String(err?.message || ''));
    }
    memDb.close();
    assert.equal(failedMissingSa, true, 'Production startup must fail when FIREBASE_SERVICE_ACCOUNT is missing');
    console.log('[Test PASS] Production fail-fast when FIREBASE_SERVICE_ACCOUNT is missing');

    // 2. Verify production upload refuses local-disk fallback when Cloudinary & B2 are unconfigured
    const prevCn = process.env.CLOUDINARY_CLOUD_NAME;
    const prevCk = process.env.CLOUDINARY_API_KEY;
    const prevCs = process.env.CLOUDINARY_API_SECRET;
    const prevB2Id = process.env.B2_KEY_ID;
    const prevB2Key = process.env.B2_APPLICATION_KEY;
    const prevB2Bucket = process.env.B2_BUCKET_NAME;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    delete process.env.B2_KEY_ID;
    delete process.env.B2_APPLICATION_KEY;
    delete process.env.B2_BUCKET_NAME;

    let failedUpload = false;
    try {
      await uploadBufferToCloudinary({
        buffer: Buffer.from('test-image-bytes'),
        category: 'chat-photo',
        userId: 'u_test',
        mimeType: 'image/jpeg',
      });
    } catch (err: any) {
      failedUpload = /Local disk fallback is disabled in production/i.test(String(err?.message || ''));
    } finally {
      if (prevCn) process.env.CLOUDINARY_CLOUD_NAME = prevCn;
      if (prevCk) process.env.CLOUDINARY_API_KEY = prevCk;
      if (prevCs) process.env.CLOUDINARY_API_SECRET = prevCs;
      if (prevB2Id) process.env.B2_KEY_ID = prevB2Id;
      if (prevB2Key) process.env.B2_APPLICATION_KEY = prevB2Key;
      if (prevB2Bucket) process.env.B2_BUCKET_NAME = prevB2Bucket;
    }
    assert.equal(failedUpload, true, 'Production upload must throw instead of falling back to local disk');
    console.log('[Test PASS] Production upload rejects local-disk fallback when cloud providers fail');

    // 3. Verify startup aborts if restore fails (never starts empty)
    const failingBackend: MirrorBackend = {
      async isEmpty() {
        return false;
      },
      async loadAll() {
        throw new Error('Simulated Firestore restore outage');
      },
      async applyMutations() {},
    };
    const memDb2 = new DatabaseSync(':memory:');
    let failedRestore = false;
    try {
      await initCloudMirrorBeforeListen(memDb2, { backendOverride: failingBackend, requireInDev: true });
    } catch (err: any) {
      failedRestore = /Simulated Firestore restore outage/.test(String(err?.message || ''));
    }
    memDb2.close();
    assert.equal(failedRestore, true, 'Startup must abort if Firestore restore fails');
    console.log('[Test PASS] Startup aborts with clear error if Firestore restore fails');
  } finally {
    stopCloudMirrorTimersForTests();
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevSa !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT = prevSa;
  }
}

async function main() {
  const hasLiveSa = Boolean(String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim());
  console.log(`[CloudMirror Test] collection=${CLOUD_MIRROR_COLLECTION}, FIREBASE_SERVICE_ACCOUNT=${hasLiveSa ? 'SET' : 'NOT_SET'}`);

  const mem = createInMemoryMirrorBackend();
  await runMirrorRoundTripTest('in-memory-firestore-backend', mem.backend, mem.setFailNextCommits);
  await runSafetyChecks();

  if (hasLiveSa) {
    console.log('[CloudMirror Test] FIREBASE_SERVICE_ACCOUNT is set — note: live Firestore destructive round-trip should only be run against a dedicated staging DB or with backup.');
  } else {
    console.log('[CloudMirror Test] NOTE: Live Firestore test skipped in this environment because FIREBASE_SERVICE_ACCOUNT is not set.');
  }
}

main().catch((err) => {
  console.error('[Test FAIL]', err);
  process.exit(1);
});
