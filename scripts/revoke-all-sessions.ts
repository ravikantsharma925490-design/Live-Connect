/**
 * Revokes ALL existing LiveConnect sessions in SQLite (and optionally Firebase
 * Auth refresh tokens when FIREBASE_SERVICE_ACCOUNT is configured).
 *
 * Usage:
 *   npx tsx scripts/revoke-all-sessions.ts            # Dry-run preview
 *   npx tsx scripts/revoke-all-sessions.ts --confirm  # Execute revocation
 *   npx tsx scripts/revoke-all-sessions.ts --confirm --firebase  # Also revoke Firebase refresh tokens
 *
 * Tip: When running against Render/production with cloudMirror enabled, ensure
 * FIREBASE_SERVICE_ACCOUNT is set so changes propagate to _sqlite_mirror, or
 * rotate SESSION_SECRET in your environment settings to immediately invalidate
 * all previously signed lcs1.* session tokens.
 */
import { db, revokeAllSessionsForUser } from '../server/db';
import { initCloudMirrorBeforeListen, flushCloudMirrorOnShutdown } from '../server/cloudMirror';

async function main() {
  const args = new Set(process.argv.slice(2));
  const confirmed = args.has('--confirm');
  const includeFirebase = args.has('--firebase');

  if (confirmed && process.env.FIREBASE_SERVICE_ACCOUNT) {
    await initCloudMirrorBeforeListen(db);
  }

  const users = db.prepare('SELECT id FROM users').all() as Array<{ id: string }>;
  const activeSessionsRow = db.prepare('SELECT COUNT(*) as cnt FROM sessions').get() as { cnt: number };
  const adminSessionsRow = db.prepare('SELECT COUNT(*) as cnt FROM admin_sessions').get() as { cnt: number };

  console.log(
    `[RevokeAllSessions] users=${users.length}, active_sessions=${activeSessionsRow?.cnt || 0}, admin_sessions=${adminSessionsRow?.cnt || 0}`
  );

  if (!confirmed) {
    console.log('[RevokeAllSessions] Dry run only. Re-run with --confirm to revoke all sessions.');
    return;
  }

  const nowIso = new Date().toISOString();

  db.exec('BEGIN');
  try {
    for (const u of users) {
      revokeAllSessionsForUser(u.id);
    }
    db.prepare('UPDATE users SET force_logout_after = ?, sessions_invalidated_before = ?, sessions_exempt_hash = NULL').run(
      nowIso,
      nowIso
    );
    db.prepare('DELETE FROM sessions').run();
    db.prepare('DELETE FROM admin_sessions').run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(`[RevokeAllSessions] Revoked all SQLite user & admin sessions (cutoff=${nowIso}).`);

  if (includeFirebase) {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
      console.log('[RevokeAllSessions] Skipped Firebase revocation (FIREBASE_SERVICE_ACCOUNT not set).');
    } else {
      const { getApps } = await import('firebase-admin/app');
      const { getAuth } = await import('firebase-admin/auth');
      const auth = getApps().length ? getAuth() : null;
      if (!auth) {
        console.log('[RevokeAllSessions] Firebase Admin app not initialized; skipped Firebase token revocation.');
      } else {
        let revokedCount = 0;
        for (const u of users) {
          try {
            await auth.revokeRefreshTokens(u.id);
            revokedCount += 1;
          } catch {
            // Skip non-Firebase / deleted UIDs
          }
        }
        console.log(`[RevokeAllSessions] Revoked Firebase refresh tokens for ${revokedCount} user(s).`);
      }
    }
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    await flushCloudMirrorOnShutdown();
  }
}

main().catch((err) => {
  console.error('[RevokeAllSessions] Error:', err?.message || err);
  process.exit(1);
});
