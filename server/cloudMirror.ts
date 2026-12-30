import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { initializeApp, getApps, getApp, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const CLOUD_MIRROR_COLLECTION = '_sqlite_mirror';
const OUTBOX_TABLE = '_mirror_outbox';
const META_TABLE = '_mirror_meta';
const BATCH_COMMIT_LIMIT = 400; // Firestore max batch size is 500
const MAX_DOC_BYTES = 950 * 1024; // Safety margin below Firestore's 1 MiB limit
const FLUSH_INTERVAL_MS = 1500;
const FLUSH_DEBOUNCE_MS = 250;
const SCHEMA_CHECK_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;

export interface MirrorDocument {
  table: string;
  pkJson: string;
  row: Record<string, any>;
  updatedAt: string;
  seq: number;
}

export interface MirrorMutationOp {
  type: 'upsert' | 'delete';
  docId: string;
  doc?: MirrorDocument;
}

export interface MirrorBackend {
  isEmpty(): Promise<boolean>;
  loadAll(): Promise<Array<{ docId: string; data: MirrorDocument }>>;
  applyMutations(ops: MirrorMutationOp[]): Promise<void>;
}

interface TableColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface MirrorState {
  db: DatabaseSync | null;
  backend: MirrorBackend | null;
  flushTimer: ReturnType<typeof setInterval> | null;
  schemaTimer: ReturnType<typeof setInterval> | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  flushInFlight: Promise<number> | null;
  shuttingDown: boolean;
  enabled: boolean;
  lastSchemaCheckMs: number;
  consecutiveFailures: number;
  nextRetryAtMs: number;
}

const state: MirrorState = {
  db: null,
  backend: null,
  flushTimer: null,
  schemaTimer: null,
  debounceTimer: null,
  flushInFlight: null,
  shuttingDown: false,
  enabled: false,
  lastSchemaCheckMs: 0,
  consecutiveFailures: 0,
  nextRetryAtMs: 0,
};

function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function safeTriggerSuffix(tableName: string): string {
  const clean = tableName.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
  const hash = crypto.createHash('sha256').update(tableName).digest('hex').slice(0, 10);
  return `${clean}_${hash}`;
}

export function computeMirrorDocId(tableName: string, pkJson: string): string {
  const cleanTable = tableName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  const hash = crypto.createHash('sha256').update(`${tableName}\0${pkJson}`).digest('hex').slice(0, 40);
  return `${cleanTable}__${hash}`;
}

function readFirebaseAppletConfig(): { projectId: string; firestoreDatabaseId: string } {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, 'firebase-applet-config.json') : '',
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..', 'firebase-applet-config.json') : '',
  ].filter(Boolean);

  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const projectId = String(parsed?.projectId || '').trim();
      const firestoreDatabaseId = String(parsed?.firestoreDatabaseId || '').trim();
      if (projectId || firestoreDatabaseId) {
        return { projectId, firestoreDatabaseId };
      }
    } catch (err: any) {
      throw new Error(`[CloudMirror] Failed to parse firebase-applet-config.json: ${err?.message || 'invalid JSON'}`);
    }
  }

  return {
    projectId: String(process.env.FIREBASE_PROJECT_ID || '').trim(),
    firestoreDatabaseId: String(process.env.FIREBASE_DATABASE_ID || '').trim(),
  };
}

function parseServiceAccountFromEnv(): {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  raw: Record<string, any>;
} {
  const rawEnv = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!rawEnv) {
    throw new Error(
      '[CloudMirror] Missing required FIREBASE_SERVICE_ACCOUNT environment variable (full service account JSON).'
    );
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawEnv);
  } catch {
    throw new Error(
      '[CloudMirror] FIREBASE_SERVICE_ACCOUNT is not valid JSON. Provide the full service account JSON string.'
    );
  }

  const projectId = String(parsed?.project_id || '').trim();
  const clientEmail = String(parsed?.client_email || '').trim();
  const privateKeyRaw = String(parsed?.private_key || '').trim();
  const privateKey = privateKeyRaw.includes('\\n') ? privateKeyRaw.replace(/\\n/g, '\n') : privateKeyRaw;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      '[CloudMirror] FIREBASE_SERVICE_ACCOUNT JSON is missing required fields (project_id, client_email, or private_key).'
    );
  }

  return {
    projectId,
    clientEmail,
    privateKey,
    raw: {
      ...parsed,
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    },
  };
}

function createAdminFirestoreBackend(): { firestore: Firestore; backend: MirrorBackend; databaseId: string } {
  const config = readFirebaseAppletConfig();
  const databaseId = config.firestoreDatabaseId;
  if (!databaseId || databaseId === '(default)') {
    throw new Error(
      '[CloudMirror] firebase-applet-config.json must specify a named firestoreDatabaseId (not "(default)").'
    );
  }

  const sa = parseServiceAccountFromEnv();
  const projectId = config.projectId || sa.projectId;

  const app: App = getApps().length
    ? getApp()
    : initializeApp({
        credential: cert(sa.raw as any),
        projectId,
      });

  const firestore = getFirestore(app, databaseId);
  firestore.settings({ ignoreUndefinedProperties: true });

  const colRef = firestore.collection(CLOUD_MIRROR_COLLECTION);

  const backend: MirrorBackend = {
    async isEmpty(): Promise<boolean> {
      const snap = await colRef.limit(1).get();
      return snap.empty;
    },

    async loadAll(): Promise<Array<{ docId: string; data: MirrorDocument }>> {
      const docs: Array<{ docId: string; data: MirrorDocument }> = [];
      let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
      const pageSize = 500;

      while (true) {
        let q = colRef.orderBy('__name__').limit(pageSize);
        if (lastDoc) {
          q = q.startAfter(lastDoc);
        }
        const snap = await q.get();
        if (snap.empty) break;

        for (const docSnap of snap.docs) {
          const d = docSnap.data() as Partial<MirrorDocument>;
          if (!d || typeof d.table !== 'string' || typeof d.pkJson !== 'string' || !d.row || typeof d.row !== 'object') {
            continue;
          }
          docs.push({
            docId: docSnap.id,
            data: {
              table: d.table,
              pkJson: d.pkJson,
              row: d.row as Record<string, any>,
              updatedAt: String(d.updatedAt || new Date().toISOString()),
              seq: Number(d.seq || 0),
            },
          });
        }

        if (snap.docs.length < pageSize) break;
        lastDoc = snap.docs[snap.docs.length - 1];
      }

      return docs;
    },

    async applyMutations(ops: MirrorMutationOp[]): Promise<void> {
      if (ops.length === 0) return;

      for (let i = 0; i < ops.length; i += BATCH_COMMIT_LIMIT) {
        const chunk = ops.slice(i, i + BATCH_COMMIT_LIMIT);
        const batch = firestore.batch();
        for (const op of chunk) {
          const docRef = colRef.doc(op.docId);
          if (op.type === 'delete') {
            batch.delete(docRef);
          } else if (op.doc) {
            const serializedSize = Buffer.byteLength(JSON.stringify(op.doc), 'utf8');
            if (serializedSize > MAX_DOC_BYTES) {
              throw new Error(
                `[CloudMirror] Row in table "${op.doc.table}" exceeds Firestore document size limit (${serializedSize} bytes).`
              );
            }
            batch.set(docRef, op.doc);
          }
        }
        await batch.commit();
      }
    },
  };

  return { firestore, backend, databaseId };
}

function ensureMirrorControlTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${quoteIdent(META_TABLE)} (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS ${quoteIdent(OUTBOX_TABLE)} (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      pk_json TEXT NOT NULL,
      op TEXT NOT NULL,
      row_json TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mirror_outbox_seq ON ${quoteIdent(OUTBOX_TABLE)}(seq);
  `);
  db.prepare(`INSERT OR IGNORE INTO ${quoteIdent(META_TABLE)} (key, value) VALUES ('suppress', '0')`).run();
}

function listMirroredTables(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name != ?
         AND name != ?
       ORDER BY name ASC`
    )
    .all(OUTBOX_TABLE, META_TABLE) as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function getTableSchema(db: DatabaseSync, tableName: string): {
  columns: TableColumnInfo[];
  pkColumns: string[];
  usesRowId: boolean;
  schemaHash: string;
} {
  const columns = db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all() as unknown as TableColumnInfo[];
  const pkCols = columns
    .filter((c) => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((c) => c.name);
  const usesRowId = pkCols.length === 0;
  const pkColumns = usesRowId ? ['rowid'] : pkCols;
  const sig = JSON.stringify({
    cols: columns.map((c) => c.name),
    pk: pkColumns,
  });
  const schemaHash = crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
  return { columns, pkColumns, usesRowId, schemaHash };
}

function buildJsonObjectExpr(alias: 'NEW' | 'OLD', colNames: string[]): string {
  // Chunk into groups of 40 pairs (80 args) to stay safely under SQLite's max function arg limit (127).
  const chunkSize = 40;
  const chunks: string[] = [];
  for (let i = 0; i < colNames.length; i += chunkSize) {
    const slice = colNames.slice(i, i + chunkSize);
    const args: string[] = [];
    for (const col of slice) {
      const ref = `${alias}.${quoteIdent(col)}`;
      const escapedKey = col.replace(/'/g, "''");
      args.push(
        `'${escapedKey}'`,
        `CASE WHEN typeof(${ref}) = 'blob' THEN json_object('__blob_hex', hex(${ref})) ELSE ${ref} END`
      );
    }
    chunks.push(`json_object(${args.join(', ')})`);
  }
  if (chunks.length === 0) return `'{}'`;
  if (chunks.length === 1) return chunks[0];
  let expr = chunks[0];
  for (let i = 1; i < chunks.length; i++) {
    expr = `json_patch(${expr}, ${chunks[i]})`;
  }
  return expr;
}

function buildPkJsonExpr(alias: 'NEW' | 'OLD', pkColumns: string[]): string {
  const args = pkColumns.map((col) => {
    const ref = col === 'rowid' ? `${alias}.rowid` : `${alias}.${quoteIdent(col)}`;
    return `CASE WHEN typeof(${ref}) = 'blob' THEN json_object('__blob_hex', hex(${ref})) ELSE ${ref} END`;
  });
  return `json_array(${args.join(', ')})`;
}

export function installMirrorTriggersForAllTables(db: DatabaseSync): number {
  ensureMirrorControlTables(db);
  const tables = listMirroredTables(db);
  const getMeta = db.prepare(`SELECT value FROM ${quoteIdent(META_TABLE)} WHERE key = ? LIMIT 1`);
  const setMeta = db.prepare(
    `INSERT INTO ${quoteIdent(META_TABLE)} (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );
  const existingTriggers = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).all() as Array<{ name: string }>).map(
      (r) => r.name
    )
  );

  let updatedCount = 0;

  for (const tableName of tables) {
    const { columns, pkColumns, usesRowId, schemaHash } = getTableSchema(db, tableName);
    if (columns.length === 0) continue;

    const suffix = safeTriggerSuffix(tableName);
    const insTrig = `_cm_i_${suffix}`;
    const updTrig = `_cm_u_${suffix}`;
    const delTrig = `_cm_d_${suffix}`;
    const metaKey = `schema_${tableName}`;
    const prevHash = (getMeta.get(metaKey) as { value?: string } | undefined)?.value;

    const allPresent =
      existingTriggers.has(insTrig) && existingTriggers.has(updTrig) && existingTriggers.has(delTrig);
    if (prevHash === schemaHash && allPresent) continue;

    const colNames = columns.map((c) => c.name);
    const newRowExpr = buildJsonObjectExpr('NEW', colNames);
    const newPkExpr = buildPkJsonExpr('NEW', pkColumns);
    const oldPkExpr = buildPkJsonExpr('OLD', pkColumns);
    const suppressGuard = `COALESCE((SELECT value FROM ${quoteIdent(META_TABLE)} WHERE key = 'suppress'), '0') != '1'`;
    const escapedTable = tableName.replace(/'/g, "''");
    const pkForUpsertNew = usesRowId ? buildPkJsonExpr('NEW', ['rowid']) : newPkExpr;
    const pkForDeleteOld = usesRowId ? buildPkJsonExpr('OLD', ['rowid']) : oldPkExpr;
    const pkChangedExpr = `${oldPkExpr} != ${newPkExpr}`;

    db.exec(`
      DROP TRIGGER IF EXISTS ${quoteIdent(insTrig)};
      DROP TRIGGER IF EXISTS ${quoteIdent(updTrig)};
      DROP TRIGGER IF EXISTS ${quoteIdent(delTrig)};

      CREATE TRIGGER ${quoteIdent(insTrig)}
      AFTER INSERT ON ${quoteIdent(tableName)}
      WHEN ${suppressGuard}
      BEGIN
        INSERT INTO ${quoteIdent(OUTBOX_TABLE)} (table_name, pk_json, op, row_json, created_at)
        VALUES ('${escapedTable}', ${pkForUpsertNew}, 'upsert', ${newRowExpr}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END;

      CREATE TRIGGER ${quoteIdent(updTrig)}
      AFTER UPDATE ON ${quoteIdent(tableName)}
      WHEN ${suppressGuard}
      BEGIN
        INSERT INTO ${quoteIdent(OUTBOX_TABLE)} (table_name, pk_json, op, row_json, created_at)
        SELECT '${escapedTable}', ${pkForDeleteOld}, 'delete', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE ${pkChangedExpr};
        INSERT INTO ${quoteIdent(OUTBOX_TABLE)} (table_name, pk_json, op, row_json, created_at)
        VALUES ('${escapedTable}', ${pkForUpsertNew}, 'upsert', ${newRowExpr}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END;

      CREATE TRIGGER ${quoteIdent(delTrig)}
      AFTER DELETE ON ${quoteIdent(tableName)}
      WHEN ${suppressGuard}
      BEGIN
        INSERT INTO ${quoteIdent(OUTBOX_TABLE)} (table_name, pk_json, op, row_json, created_at)
        VALUES ('${escapedTable}', ${pkForDeleteOld}, 'delete', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END;
    `);

    setMeta.run(metaKey, schemaHash);
    updatedCount++;
  }

  return updatedCount;
}

function encodeValueForFirestore(value: any): any {
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return { __blob_hex: Buffer.from(value).toString('hex').toUpperCase() };
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'object' && typeof value.__blob_hex === 'string') {
    return { __blob_hex: value.__blob_hex };
  }
  return String(value);
}

function decodeValueFromFirestore(value: any): string | number | null | Uint8Array {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object' && typeof value.__blob_hex === 'string') {
    return Buffer.from(value.__blob_hex, 'hex');
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return value;
  }
  return JSON.stringify(value);
}

function snapshotAllLocalRows(db: DatabaseSync): MirrorMutationOp[] {
  const ops: MirrorMutationOp[] = [];
  const tables = listMirroredTables(db);
  const nowIso = new Date().toISOString();
  let seqCounter = 1;

  for (const tableName of tables) {
    const { columns, pkColumns, usesRowId } = getTableSchema(db, tableName);
    if (columns.length === 0) continue;

    const selectCols = usesRowId
      ? `rowid AS __mirror_rowid, *`
      : `*`;
    const rows = db.prepare(`SELECT ${selectCols} FROM ${quoteIdent(tableName)}`).all() as Array<Record<string, any>>;

    for (const rawRow of rows) {
      const pkValues = pkColumns.map((col) =>
        encodeValueForFirestore(col === 'rowid' ? rawRow.__mirror_rowid : rawRow[col])
      );
      const pkJson = JSON.stringify(pkValues);
      const docId = computeMirrorDocId(tableName, pkJson);
      const cleanRow: Record<string, any> = {};
      for (const col of columns) {
        cleanRow[col.name] = encodeValueForFirestore(rawRow[col.name]);
      }
      ops.push({
        type: 'upsert',
        docId,
        doc: {
          table: tableName,
          pkJson,
          row: cleanRow,
          updatedAt: nowIso,
          seq: seqCounter++,
        },
      });
    }
  }

  return ops;
}

function restoreRowsIntoSqlite(
  db: DatabaseSync,
  docs: Array<{ docId: string; data: MirrorDocument }>
): { restoredRows: number; skippedUnknownTables: number } {
  const tables = listMirroredTables(db);
  const tableSet = new Set(tables);
  const schemaMap = new Map<string, ReturnType<typeof getTableSchema>>();
  for (const t of tables) {
    schemaMap.set(t, getTableSchema(db, t));
  }

  const grouped = new Map<string, MirrorDocument[]>();
  let skippedUnknownTables = 0;

  for (const item of docs) {
    const t = item.data.table;
    if (!tableSet.has(t)) {
      skippedUnknownTables++;
      continue;
    }
    const list = grouped.get(t);
    if (list) list.push(item.data);
    else grouped.set(t, [item.data]);
  }

  let restoredRows = 0;
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`UPDATE ${quoteIdent(META_TABLE)} SET value = '1' WHERE key = 'suppress'`).run();

    // Clear every known mirrored table so deleted items stay deleted and seeded defaults are replaced.
    for (const tableName of tables) {
      db.exec(`DELETE FROM ${quoteIdent(tableName)};`);
    }

    for (const [tableName, tableDocs] of grouped.entries()) {
      const schema = schemaMap.get(tableName);
      if (!schema || schema.columns.length === 0) continue;

      const colNames = schema.columns.map((c) => c.name);
      const validColSet = new Set(colNames);

      // Build per-row column insert using only columns present in both the restored doc and current schema
      const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();

      for (const doc of tableDocs) {
        const presentCols: string[] = [];
        const values: Array<string | number | null | Uint8Array> = [];

        for (const key of Object.keys(doc.row || {})) {
          if (!validColSet.has(key)) continue;
          presentCols.push(key);
          values.push(decodeValueFromFirestore(doc.row[key]));
        }
        if (presentCols.length === 0) continue;

        const cacheKey = presentCols.join('\0');
        let stmt = stmtCache.get(cacheKey);
        if (!stmt) {
          const colsSql = presentCols.map(quoteIdent).join(', ');
          const placeholders = presentCols.map(() => '?').join(', ');
          stmt = db.prepare(`INSERT OR REPLACE INTO ${quoteIdent(tableName)} (${colsSql}) VALUES (${placeholders})`);
          stmtCache.set(cacheKey, stmt);
        }
        stmt.run(...values);
        restoredRows++;
      }
    }

    // Clear outbox since SQLite now exactly matches Firestore mirror.
    db.exec(`DELETE FROM ${quoteIdent(OUTBOX_TABLE)};`);
    db.prepare(`UPDATE ${quoteIdent(META_TABLE)} SET value = '0' WHERE key = 'suppress'`).run();
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {}
    try {
      db.prepare(`UPDATE ${quoteIdent(META_TABLE)} SET value = '0' WHERE key = 'suppress'`).run();
    } catch {}
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  return { restoredRows, skippedUnknownTables };
}

export async function flushCloudMirrorOnce(options?: { force?: boolean }): Promise<number> {
  if (!state.enabled || !state.db || !state.backend) return 0;
  if (!options?.force && Date.now() < state.nextRetryAtMs) return 0;

  if (state.flushInFlight) {
    return state.flushInFlight;
  }

  const run = async (): Promise<number> => {
    const db = state.db!;
    const backend = state.backend!;
    let totalCommitted = 0;

    try {
      // Pick up any newly created tables automatically before flushing
      if (Date.now() - state.lastSchemaCheckMs > SCHEMA_CHECK_INTERVAL_MS || options?.force) {
        installMirrorTriggersForAllTables(db);
        state.lastSchemaCheckMs = Date.now();
      }

      while (true) {
        const pending = db
          .prepare(
            `SELECT seq, table_name, pk_json, op, row_json, attempts
             FROM ${quoteIdent(OUTBOX_TABLE)}
             ORDER BY seq ASC
             LIMIT ?`
          )
          .all(BATCH_COMMIT_LIMIT) as Array<{
            seq: number;
            table_name: string;
            pk_json: string;
            op: string;
            row_json: string | null;
            attempts: number;
          }>;

        if (pending.length === 0) break;

        // Coalesce multiple updates to the same (table, pk) keeping the latest seq
        const latestByDocId = new Map<string, MirrorMutationOp>();
        const seqsToClear: number[] = [];
        const nowIso = new Date().toISOString();

        for (const item of pending) {
          seqsToClear.push(item.seq);
          const docId = computeMirrorDocId(item.table_name, item.pk_json);
          if (item.op === 'delete') {
            latestByDocId.set(docId, { type: 'delete', docId });
          } else {
            let parsedRow: Record<string, any> = {};
            try {
              parsedRow = item.row_json ? JSON.parse(item.row_json) : {};
            } catch (parseErr: any) {
              throw new Error(
                `[CloudMirror] Corrupt outbox row_json for ${item.table_name} seq=${item.seq}: ${parseErr?.message}`
              );
            }
            latestByDocId.set(docId, {
              type: 'upsert',
              docId,
              doc: {
                table: item.table_name,
                pkJson: item.pk_json,
                row: parsedRow,
                updatedAt: nowIso,
                seq: item.seq,
              },
            });
          }
        }

        const ops = Array.from(latestByDocId.values());
        await backend.applyMutations(ops);

        const maxSeq = seqsToClear[seqsToClear.length - 1];
        db.prepare(`DELETE FROM ${quoteIdent(OUTBOX_TABLE)} WHERE seq <= ?`).run(maxSeq);
        totalCommitted += ops.length;

        state.consecutiveFailures = 0;
        state.nextRetryAtMs = 0;

        if (pending.length < BATCH_COMMIT_LIMIT) break;
      }
    } catch (err: any) {
      state.consecutiveFailures++;
      const backoffMs = Math.min(MAX_BACKOFF_MS, 500 * Math.pow(2, Math.min(state.consecutiveFailures, 6)));
      state.nextRetryAtMs = Date.now() + backoffMs;
      const msg = String(err?.message || err || 'Unknown mirror error').slice(0, 300);
      try {
        db.prepare(
          `UPDATE ${quoteIdent(OUTBOX_TABLE)}
           SET attempts = attempts + 1, last_error = ?
           WHERE seq IN (SELECT seq FROM ${quoteIdent(OUTBOX_TABLE)} ORDER BY seq ASC LIMIT ?)`
        ).run(msg, BATCH_COMMIT_LIMIT);
      } catch {}
      console.error(`[CloudMirror] Flush failed (attempt ${state.consecutiveFailures}, retry in ${backoffMs}ms): ${msg}`);
      if (options?.force) {
        throw err;
      }
    }

    return totalCommitted;
  };

  state.flushInFlight = run().finally(() => {
    state.flushInFlight = null;
  });
  return state.flushInFlight;
}

export function scheduleCloudMirrorFlush(): void {
  if (!state.enabled || state.shuttingDown) return;
  if (state.debounceTimer) return;
  state.debounceTimer = setTimeout(() => {
    state.debounceTimer = null;
    void flushCloudMirrorOnce();
  }, FLUSH_DEBOUNCE_MS);
  state.debounceTimer.unref?.();
}

export async function initCloudMirrorBeforeListen(
  db: DatabaseSync,
  options?: { backendOverride?: MirrorBackend; databaseIdLabel?: string; requireInDev?: boolean }
): Promise<{
  enabled: boolean;
  mode: 'disabled_dev' | 'seeded_from_local' | 'restored_from_cloud';
  rowCount: number;
}> {
  const isProd = process.env.NODE_ENV === 'production';
  const requireMirror = isProd || process.env.REQUIRE_CLOUD_MIRROR === 'true' || Boolean(options?.requireInDev);
  const hasServiceAccountEnv = Boolean(String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim());

  let backend: MirrorBackend;
  let dbLabel = options?.databaseIdLabel || 'custom';

  if (options?.backendOverride) {
    backend = options.backendOverride;
  } else if (!hasServiceAccountEnv && !requireMirror) {
    console.warn(
      '[CloudMirror] FIREBASE_SERVICE_ACCOUNT is not set in development mode. Cloud mirror is disabled until configured (production requires it).'
    );
    state.db = db;
    state.enabled = false;
    return { enabled: false, mode: 'disabled_dev', rowCount: 0 };
  } else {
    // Throws clearly if FIREBASE_SERVICE_ACCOUNT or firestoreDatabaseId is missing/invalid
    const created = createAdminFirestoreBackend();
    backend = created.backend;
    dbLabel = created.databaseId;
  }

  state.db = db;
  state.backend = backend;
  state.shuttingDown = false;
  state.consecutiveFailures = 0;
  state.nextRetryAtMs = 0;
  state.enabled = true;

  ensureMirrorControlTables(db);

  // Determine if cloud mirror has data (never overwrite non-empty cloud with empty local DB)
  let cloudEmpty: boolean;
  try {
    cloudEmpty = await backend.isEmpty();
  } catch (err: any) {
    state.enabled = false;
    throw new Error(
      `[CloudMirror] Failed to check Firestore mirror database "${dbLabel}": ${err?.message || err}`
    );
  }

  let mode: 'seeded_from_local' | 'restored_from_cloud';
  let rowCount = 0;

  if (cloudEmpty) {
    const localOps = snapshotAllLocalRows(db);
    if (localOps.length > 0) {
      try {
        await backend.applyMutations(localOps);
      } catch (err: any) {
        state.enabled = false;
        throw new Error(
          `[CloudMirror] Failed to seed empty Firestore mirror "${dbLabel}" from local SQLite: ${err?.message || err}`
        );
      }
    }
    db.exec(`DELETE FROM ${quoteIdent(OUTBOX_TABLE)};`);
    mode = 'seeded_from_local';
    rowCount = localOps.length;
    console.log(`[CloudMirror] Mirror "${dbLabel}" was empty — uploaded ${rowCount} existing local rows.`);
  } else {
    // Check if local disk had unsent crash-recovery writes before restoring from cloud
    const pendingRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(OUTBOX_TABLE)}`)
      .get() as { cnt: number } | undefined;
    if (Number(pendingRow?.cnt || 0) > 0) {
      try {
        await flushCloudMirrorOnce({ force: true });
      } catch (err: any) {
        state.enabled = false;
        throw new Error(
          `[CloudMirror] Pending local outbox failed to flush before restore: ${err?.message || err}`
        );
      }
    }

    let docs: Array<{ docId: string; data: MirrorDocument }>;
    try {
      docs = await backend.loadAll();
    } catch (err: any) {
      state.enabled = false;
      throw new Error(
        `[CloudMirror] Failed to restore rows from Firestore mirror "${dbLabel}": ${err?.message || err}`
      );
    }

    if (docs.length === 0) {
      state.enabled = false;
      throw new Error(
        `[CloudMirror] Firestore mirror "${dbLabel}" reported non-empty but returned 0 valid rows. Aborting startup to prevent data loss.`
      );
    }

    const result = restoreRowsIntoSqlite(db, docs);
    mode = 'restored_from_cloud';
    rowCount = result.restoredRows;
    console.log(
      `[CloudMirror] Restored ${result.restoredRows} rows from Firestore mirror "${dbLabel}"${
        result.skippedUnknownTables > 0 ? ` (${result.skippedUnknownTables} docs for future/unknown tables preserved in cloud)` : ''
      }.`
    );
  }

  // Install automatic INSERT/UPDATE/DELETE triggers across EVERY SQLite table
  installMirrorTriggersForAllTables(db);
  state.lastSchemaCheckMs = Date.now();

  if (state.flushTimer) clearInterval(state.flushTimer);
  state.flushTimer = setInterval(() => {
    if (!state.shuttingDown) {
      void flushCloudMirrorOnce();
    }
  }, FLUSH_INTERVAL_MS);
  state.flushTimer.unref?.();

  if (state.schemaTimer) clearInterval(state.schemaTimer);
  state.schemaTimer = setInterval(() => {
    if (!state.shuttingDown && state.db) {
      try {
        installMirrorTriggersForAllTables(state.db);
      } catch {}
    }
  }, SCHEMA_CHECK_INTERVAL_MS);
  state.schemaTimer.unref?.();

  return { enabled: true, mode, rowCount };
}

export async function flushCloudMirrorOnShutdown(): Promise<void> {
  state.shuttingDown = true;
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
  }
  if (state.flushTimer) {
    clearInterval(state.flushTimer);
    state.flushTimer = null;
  }
  if (state.schemaTimer) {
    clearInterval(state.schemaTimer);
    state.schemaTimer = null;
  }

  if (!state.enabled || !state.db || !state.backend) return;

  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await flushCloudMirrorOnce({ force: true });
      const rem = state.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(OUTBOX_TABLE)}`)
        .get() as { cnt: number } | undefined;
      if (Number(rem?.cnt || 0) === 0) {
        console.log('[CloudMirror] All pending writes flushed cleanly before shutdown.');
        return;
      }
    } catch (err: any) {
      console.error(`[CloudMirror] Shutdown flush retry failed: ${err?.message || err}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  try {
    const rem = state.db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(OUTBOX_TABLE)}`)
      .get() as { cnt: number } | undefined;
    console.error(`[CloudMirror] Shutdown timeout reached with ${Number(rem?.cnt || 0)} outbox rows remaining.`);
  } catch {}
}

export function stopCloudMirrorTimersForTests(): void {
  if (state.debounceTimer) clearTimeout(state.debounceTimer);
  if (state.flushTimer) clearInterval(state.flushTimer);
  if (state.schemaTimer) clearInterval(state.schemaTimer);
  state.debounceTimer = null;
  state.flushTimer = null;
  state.schemaTimer = null;
  state.flushInFlight = null;
  state.db = null;
  state.backend = null;
  state.enabled = false;
  state.shuttingDown = false;
}
