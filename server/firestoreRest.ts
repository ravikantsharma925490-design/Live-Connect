import fs from 'fs';
import path from 'path';

let cachedFsConfig: { projectId: string; databaseId: string; apiKey?: string } | null = null;

export function getFirestoreConfig(): { projectId: string; databaseId: string; apiKey?: string } | null {
  if (cachedFsConfig) return cachedFsConfig;
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    ...(typeof __dirname !== 'undefined'
      ? [
          path.resolve(__dirname, 'firebase-applet-config.json'),
          path.resolve(__dirname, '..', 'firebase-applet-config.json'),
        ]
      : []),
  ];
  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (!raw?.projectId) continue;
      cachedFsConfig = {
        projectId: String(raw.projectId),
        databaseId: String(raw.firestoreDatabaseId || '(default)'),
        ...(raw.apiKey ? { apiKey: String(raw.apiKey) } : {}),
      };
      return cachedFsConfig;
    } catch {
      // try next path
    }
  }
  const envProjectId = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (envProjectId) {
    cachedFsConfig = {
      projectId: envProjectId,
      databaseId: (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || '(default)').trim(),
      ...((process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY || '').trim()
        ? { apiKey: (process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY || '').trim() }
        : {}),
    };
    return cachedFsConfig;
  }
  console.warn('[FirestoreRest] Missing firebase-applet-config.json and FIREBASE_PROJECT_ID env var — Firestore REST disabled!');
  return null;
}

export function fromFsValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('arrayValue' in val) {
    const arr = val.arrayValue?.values || [];
    return arr.map((item: any) => fromFsValue(item));
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return null;
}

export function toFsValue(val: any, timestampKeys?: Set<string>, keyName?: string): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === 'string') {
    if (timestampKeys && keyName && timestampKeys.has(keyName) && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
      return { timestampValue: val };
    }
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFsValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFsValue(v, timestampKeys, k);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function parseFsDoc(docObj: any): { id: string; path: string; data: Record<string, any> } | null {
  if (!docObj?.name) return null;
  const parts = String(docObj.name).split('/');
  const id = parts[parts.length - 1] || '';
  const data: Record<string, any> = {};
  const fields = docObj.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    data[k] = fromFsValue(v);
  }
  return { id, path: docObj.name, data };
}

function getBaseUrl(): string | null {
  const cfg = getFirestoreConfig();
  if (!cfg) return null;
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents`;
}

function decodeBase64UrlJson(segment: string): Record<string, any> | null {
  try {
    const norm = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    const raw = Buffer.from(norm + pad, 'base64').toString('utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

export function getFirebaseJwtExpMs(idToken: string | null | undefined): number | null {
  if (!idToken || typeof idToken !== 'string') return null;
  if (idToken.startsWith('lcs1.')) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const header = decodeBase64UrlJson(parts[0]);
  if (!header || header.alg !== 'RS256') return null;
  const payload = decodeBase64UrlJson(parts[1]);
  if (!payload) return null;
  if (typeof payload.iss !== 'string' || !payload.iss.startsWith('https://securetoken.google.com/')) {
    return null;
  }
  const uid = typeof payload.user_id === 'string' ? payload.user_id : typeof payload.sub === 'string' ? payload.sub : '';
  if (!uid) return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  return payload.exp * 1000;
}

export function isUsableFirebaseIdToken(idToken: string | null | undefined): idToken is string {
  const expMs = getFirebaseJwtExpMs(idToken);
  return expMs !== null && expMs > Date.now() + 5000;
}

function getSafeTokenDiag(idToken: string, targetPath: string): string {
  const cfg = getFirestoreConfig();
  const parts = idToken.split('.');
  const header = parts.length === 3 ? decodeBase64UrlJson(parts[0]) : null;
  const payload = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
  const tokenUid =
    typeof payload?.user_id === 'string'
      ? payload.user_id
      : typeof payload?.sub === 'string'
        ? payload.sub
        : '';
  const issOk = Boolean(cfg?.projectId && payload?.iss === `https://securetoken.google.com/${cfg.projectId}`);
  const audOk = Boolean(cfg?.projectId && payload?.aud === cfg.projectId);
  const userMatch = targetPath.match(/^users\/([^/]+)\//);
  const uidMatch = userMatch ? String(tokenUid === userMatch[1]) : 'n/a';
  const alg = typeof header?.alg === 'string' ? header.alg : 'unknown';
  return `alg=${alg} issOk=${issOk} audOk=${audOk} uidMatch=${uidMatch}`;
}

function getTokenSubKey(idToken: string): string {
  const parts = idToken.split('.');
  const payload = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
  const uid =
    typeof payload?.user_id === 'string'
      ? payload.user_id
      : typeof payload?.sub === 'string'
        ? payload.sub
        : 'anon';
  return uid;
}

const fsListDeniedUntil = new Map<string, number>();
const fsWarnCooldownUntil = new Map<string, number>();
const FS_LIST_DENIED_COOLDOWN_MS = 5 * 60_000;
const FS_AUTH_WARN_COOLDOWN_MS = 60_000;

function isListInCooldown(idToken: string, cleanPath: string): boolean {
  const key = `${getTokenSubKey(idToken)}|${cleanPath}`;
  const until = fsListDeniedUntil.get(key) || 0;
  if (until > Date.now()) return true;
  if (until > 0) fsListDeniedUntil.delete(key);
  return false;
}

function markListDeniedCooldown(idToken: string, cleanPath: string, ms = FS_LIST_DENIED_COOLDOWN_MS): void {
  if (fsListDeniedUntil.size > 500) {
    const now = Date.now();
    for (const [k, v] of fsListDeniedUntil.entries()) {
      if (v <= now) fsListDeniedUntil.delete(k);
    }
  }
  fsListDeniedUntil.set(`${getTokenSubKey(idToken)}|${cleanPath}`, Date.now() + ms);
}

function shouldLogFsWarn(key: string, cooldownMs = FS_AUTH_WARN_COOLDOWN_MS): boolean {
  const now = Date.now();
  const until = fsWarnCooldownUntil.get(key) || 0;
  if (until > now) return false;
  if (fsWarnCooldownUntil.size > 500) {
    for (const [k, v] of fsWarnCooldownUntil.entries()) {
      if (v <= now) fsWarnCooldownUntil.delete(k);
    }
  }
  fsWarnCooldownUntil.set(key, now + cooldownMs);
  return true;
}

async function fsRestListViaRunQuery(
  idToken: string,
  cleanPath: string,
  limit: number
): Promise<{ ok: boolean; status: number; docs: Array<{ id: string; data: Record<string, any> }>; errBody: string }> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base) return { ok: false, status: 0, docs: [], errBody: '' };
  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length % 2 === 0) {
    return { ok: false, status: 400, docs: [], errBody: 'Invalid collection path' };
  }
  const collectionId = segments[segments.length - 1];
  const parentPath = segments.slice(0, -1).join('/');
  const queryUrl = parentPath ? `${base}/${parentPath}:runQuery` : `${base}:runQuery`;
  try {
    const resp = await fetch(queryUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          limit: Math.max(1, Math.min(5000, Math.floor(limit))),
        },
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      return { ok: false, status: resp.status, docs: [], errBody };
    }
    const rows = (await resp.json()) as Array<{ document?: any }>;
    if (!Array.isArray(rows)) return { ok: true, status: resp.status, docs: [], errBody: '' };
    const docs = rows
      .map((r) => (r?.document ? parseFsDoc(r.document) : null))
      .filter(Boolean)
      .map((d) => ({ id: d!.id, data: d!.data }));
    return { ok: true, status: resp.status, docs, errBody: '' };
  } catch (err: any) {
    return { ok: false, status: 0, docs: [], errBody: String(err?.message || err) };
  }
}

export async function fsRestListCollection(
  idToken: string | null | undefined,
  collectionPath: string,
  pageSize = 200
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken)) return [];
  const cleanPath = collectionPath.replace(/^\/+/, '');
  if (isListInCooldown(idToken, cleanPath)) return [];
  const safeLimit = Math.min(300, pageSize);
  try {
    const resp = await fetch(`${base}/${cleanPath}?pageSize=${safeLimit}`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
    });
    if (!resp.ok) {
      if (resp.status === 403) {
        const rq = await fsRestListViaRunQuery(idToken, cleanPath, safeLimit);
        if (rq.ok) return rq.docs;
        markListDeniedCooldown(idToken, cleanPath);
        const warnKey = `LIST403|${getTokenSubKey(idToken)}|${cleanPath}`;
        if (shouldLogFsWarn(warnKey, FS_LIST_DENIED_COOLDOWN_MS)) {
          console.warn(
            `[FirestoreRest] LIST failed (${rq.status || resp.status}) on ${cleanPath} [${getSafeTokenDiag(idToken, cleanPath)}]: ${(rq.errBody || '').slice(0, 220)}`
          );
        }
        return [];
      }
      const errBody = await resp.text().catch(() => '');
      if (resp.status === 401) {
        markListDeniedCooldown(idToken, cleanPath, FS_AUTH_WARN_COOLDOWN_MS);
      }
      const warnKey = `LIST${resp.status}|${getTokenSubKey(idToken)}|${cleanPath}`;
      if (shouldLogFsWarn(warnKey)) {
        console.warn(`[FirestoreRest] LIST failed (${resp.status}) on ${cleanPath}: ${errBody.slice(0, 220)}`);
      }
      return [];
    }
    const json = (await resp.json()) as { documents?: any[] };
    const docs = Array.isArray(json.documents) ? json.documents : [];
    return docs
      .map((d) => parseFsDoc(d))
      .filter(Boolean)
      .map((d) => ({ id: d!.id, data: d!.data }));
  } catch (err: any) {
    console.warn(`[FirestoreRest] LIST error on ${collectionPath}:`, err?.message || err);
    return [];
  }
}

export async function fsRestGetDocWithStatus(
  idToken: string | null | undefined,
  docPath: string
): Promise<{ ok: boolean; notFound: boolean; status: number; data: Record<string, any> | null }> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken)) {
    return { ok: false, notFound: false, status: 0, data: null };
  }
  try {
    const cleanPath = docPath.replace(/^\/+/, '');
    const resp = await fetch(`${base}/${cleanPath}`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
    });
    if (resp.status === 404) {
      return { ok: false, notFound: true, status: 404, data: null };
    }
    if (!resp.ok) {
      console.warn(`[FirestoreRest] GET failed (${resp.status}) on ${cleanPath}`);
      return { ok: false, notFound: false, status: resp.status, data: null };
    }
    const json = await resp.json();
    const parsed = parseFsDoc(json);
    return { ok: Boolean(parsed), notFound: !parsed, status: resp.status, data: parsed ? parsed.data : null };
  } catch (err: any) {
    console.warn(`[FirestoreRest] GET error on ${docPath}:`, err?.message || err);
    return { ok: false, notFound: false, status: 0, data: null };
  }
}

export async function fsRestGetDoc(
  idToken: string | null | undefined,
  docPath: string
): Promise<Record<string, any> | null> {
  const res = await fsRestGetDocWithStatus(idToken, docPath);
  return res.data;
}

export async function fsRestSetOrPatchDoc(
  idToken: string | null | undefined,
  docPath: string,
  fieldsObj: Record<string, any>,
  options?: { updateMask?: string[]; timestampKeys?: string[]; serverTimestampKeys?: string[]; createOnly?: boolean }
): Promise<boolean> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken)) return false;
  try {
    const cleanPath = docPath.replace(/^\/+/, '');
    const serverTsSet = new Set(options?.serverTimestampKeys || []);
    const tsSet = new Set(options?.timestampKeys || ['createdAt', 'updatedAt', 'lastSeen', 'respondedAt']);
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(fieldsObj)) {
      if (v !== undefined && !serverTsSet.has(k)) {
        fields[k] = toFsValue(v, tsSet, k);
      }
    }

    if (serverTsSet.size > 0 || options?.createOnly) {
      const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents:commit`;
      const docPrefix = `projects/${cfg.projectId}/databases/${cfg.databaseId}/documents`;
      const maskFields = (options?.updateMask || []).filter((f) => !serverTsSet.has(f));
      const writeOp: Record<string, any> = {
        update: {
          name: `${docPrefix}/${cleanPath}`,
          fields,
        },
      };
      if (serverTsSet.size > 0) {
        writeOp.updateTransforms = Array.from(serverTsSet).map((fieldPath) => ({
          fieldPath,
          setToServerValue: 'REQUEST_TIME',
        }));
      }
      if (options?.createOnly) {
        writeOp.currentDocument = { exists: false };
      }
      if (options?.updateMask?.length) {
        writeOp.updateMask = { fieldPaths: maskFields };
      }
      const resp = await fetch(commitUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
        },
        body: JSON.stringify({ writes: [writeOp] }),
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        if (options?.createOnly && (resp.status === 409 || errBody.includes('ALREADY_EXISTS') || errBody.includes('FAILED_PRECONDITION'))) {
          return true;
        }
        console.warn(`[FirestoreRest] COMMIT failed (${resp.status}) on ${cleanPath}: ${errBody.slice(0, 220)}`);
      }
      return resp.ok;
    }

    const qs = options?.updateMask?.length
      ? `?${options.updateMask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&')}`
      : '';
    const resp = await fetch(`${base}/${cleanPath}${qs}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
      body: JSON.stringify({ fields }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      console.warn(`[FirestoreRest] PATCH failed (${resp.status}) on ${cleanPath}: ${errBody.slice(0, 220)}`);
    }
    return resp.ok;
  } catch (err: any) {
    console.warn(`[FirestoreRest] Write error on ${docPath}:`, err?.message || err);
    return false;
  }
}

export async function fsRestDeleteDoc(
  idToken: string | null | undefined,
  docPath: string
): Promise<boolean> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken)) return false;
  try {
    const cleanPath = docPath.replace(/^\/+/, '');
    const resp = await fetch(`${base}/${cleanPath}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
    });
    if (!resp.ok && resp.status !== 404) {
      const errBody = await resp.text().catch(() => '');
      console.warn(`[FirestoreRest] DELETE failed (${resp.status}) on ${cleanPath}: ${errBody.slice(0, 220)}`);
    }
    return resp.ok;
  } catch (err: any) {
    console.warn(`[FirestoreRest] DELETE error on ${docPath}:`, err?.message || err);
    return false;
  }
}

export async function fsRestRunStructuredQueryResult(
  idToken: string | null | undefined,
  collectionId: string,
  fieldPath: string,
  value: any,
  limit = 1000,
  op: 'EQUAL' | 'ARRAY_CONTAINS' = 'EQUAL'
): Promise<{ ok: boolean; status: number; docs: Array<{ id: string; data: Record<string, any> }> }> {
  const cfg = getFirestoreConfig();
  if (!cfg || !isUsableFirebaseIdToken(idToken)) {
    return { ok: false, status: 0, docs: [] };
  }
  try {
    const queryUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents:runQuery`;
    const resp = await fetch(queryUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath },
              op,
              value: toFsValue(value),
            },
          },
          limit,
        },
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      const warnKey = `QUERY${resp.status}|${getTokenSubKey(idToken)}|${collectionId}.${fieldPath}`;
      if (shouldLogFsWarn(warnKey, resp.status === 403 ? FS_LIST_DENIED_COOLDOWN_MS : FS_AUTH_WARN_COOLDOWN_MS)) {
        console.warn(
          `[FirestoreRest] QUERY failed (${resp.status}) on ${collectionId}.${fieldPath} (${op}): ${errBody.slice(0, 200)}`
        );
      }
      return { ok: false, status: resp.status, docs: [] };
    }
    const rows = (await resp.json()) as Array<{ document?: any }>;
    if (!Array.isArray(rows)) return { ok: true, status: resp.status, docs: [] };
    const docs = rows
      .map((r) => (r?.document ? parseFsDoc(r.document) : null))
      .filter(Boolean)
      .map((d) => ({ id: d!.id, data: d!.data }));
    return { ok: true, status: resp.status, docs };
  } catch (err: any) {
    console.warn(`[FirestoreRest] QUERY error on ${collectionId}.${fieldPath}:`, err?.message || err);
    return { ok: false, status: 0, docs: [] };
  }
}

export async function fsRestRunStructuredQuery(
  idToken: string | null | undefined,
  collectionId: string,
  fieldPath: string,
  value: any,
  limit = 1000,
  op: 'EQUAL' | 'ARRAY_CONTAINS' = 'EQUAL'
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const res = await fsRestRunStructuredQueryResult(idToken, collectionId, fieldPath, value, limit, op);
  return res.docs;
}

export async function fsRestListAllCollection(
  idToken: string | null | undefined,
  collectionPath: string,
  maxTotal = 5000
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken)) return [];
  const cleanPath = collectionPath.replace(/^\/+/, '');
  if (isListInCooldown(idToken, cleanPath)) return [];
  const results: Array<{ id: string; data: Record<string, any> }> = [];
  let pageToken = '';

  try {
    while (results.length < maxTotal) {
      const pageSize = Math.min(300, maxTotal - results.length);
      const url = `${base}/${cleanPath}?pageSize=${pageSize}${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${idToken}`,
          ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
        },
      });
      if (!resp.ok) {
        if (resp.status === 403 && results.length === 0) {
          const rq = await fsRestListViaRunQuery(idToken, cleanPath, maxTotal);
          if (rq.ok) return rq.docs;
          markListDeniedCooldown(idToken, cleanPath);
          const warnKey = `LISTALL403|${getTokenSubKey(idToken)}|${cleanPath}`;
          if (shouldLogFsWarn(warnKey, FS_LIST_DENIED_COOLDOWN_MS)) {
            console.warn(
              `[FirestoreRest] LIST_ALL failed (${rq.status || resp.status}) on ${cleanPath} [${getSafeTokenDiag(idToken, cleanPath)}]: ${(rq.errBody || '').slice(0, 220)}`
            );
          }
          break;
        }
        const errBody = await resp.text().catch(() => '');
        if (resp.status === 401) {
          markListDeniedCooldown(idToken, cleanPath, FS_AUTH_WARN_COOLDOWN_MS);
        }
        const warnKey = `LISTALL${resp.status}|${getTokenSubKey(idToken)}|${cleanPath}`;
        if (shouldLogFsWarn(warnKey)) {
          console.warn(`[FirestoreRest] LIST_ALL failed (${resp.status}) on ${cleanPath}: ${errBody.slice(0, 220)}`);
        }
        break;
      }
      const json = (await resp.json()) as { documents?: any[]; nextPageToken?: string };
      const docs = Array.isArray(json.documents) ? json.documents : [];
      for (const d of docs) {
        const parsed = parseFsDoc(d);
        if (parsed) {
          results.push({ id: parsed.id, data: parsed.data });
        }
      }
      if (!json.nextPageToken || docs.length === 0) break;
      pageToken = json.nextPageToken;
    }
  } catch (err: any) {
    console.warn(`[FirestoreRest] LIST_ALL error on ${cleanPath}:`, err?.message || err);
  }
  return results;
}

export async function fsRestCommitBatchWrites(
  idToken: string | null | undefined,
  ops: Array<{
    docPath: string;
    fields?: Record<string, any>;
    timestampKeys?: string[];
    serverTimestampKeys?: string[];
    updateMask?: string[];
    incrementFields?: Record<string, number>;
    delete?: boolean;
  }>
): Promise<number> {
  const cfg = getFirestoreConfig();
  const base = getBaseUrl();
  if (!cfg || !base || !isUsableFirebaseIdToken(idToken) || ops.length === 0) return 0;

  let succeeded = 0;
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents:commit`;
  const docPrefix = `projects/${cfg.projectId}/databases/${cfg.databaseId}/documents`;

  // Firestore :commit supports up to 500 writes per request; use 200-doc batches safely
  const BATCH_SIZE = 200;
  for (let i = 0; i < ops.length; i += BATCH_SIZE) {
    const chunk = ops.slice(i, i + BATCH_SIZE);
    const writes = chunk.map((op) => {
      const cleanPath = op.docPath.replace(/^\/+/, '');
      if (op.delete) {
        return { delete: `${docPrefix}/${cleanPath}` };
      }
      const serverTsSet = new Set(op.serverTimestampKeys || []);
      const incEntries = Object.entries(op.incrementFields || {});
      const incSet = new Set(incEntries.map(([k]) => k));
      const tsSet = new Set(op.timestampKeys || ['createdAt', 'updatedAt']);
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(op.fields || {})) {
        if (v !== undefined && !serverTsSet.has(k) && !incSet.has(k)) {
          fields[k] = toFsValue(v, tsSet, k);
        }
      }
      const writeOp: Record<string, any> = {
        update: {
          name: `${docPrefix}/${cleanPath}`,
          fields,
        },
      };
      if (op.updateMask && op.updateMask.length > 0) {
        const maskPaths = op.updateMask.filter((k) => !serverTsSet.has(k) && !incSet.has(k));
        writeOp.updateMask = { fieldPaths: maskPaths };
      }
      const transforms: Array<Record<string, any>> = [];
      for (const fieldPath of serverTsSet) {
        transforms.push({ fieldPath, setToServerValue: 'REQUEST_TIME' });
      }
      for (const [fieldPath, delta] of incEntries) {
        transforms.push({
          fieldPath,
          increment: Number.isInteger(delta) ? { integerValue: String(delta) } : { doubleValue: delta },
        });
      }
      if (transforms.length > 0) {
        writeOp.updateTransforms = transforms;
      }
      return writeOp;
    });

    try {
      const resp = await fetch(commitUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { 'x-goog-api-key': cfg.apiKey } : {}),
        },
        body: JSON.stringify({ writes }),
      });
      if (resp.ok) {
        succeeded += chunk.length;
      } else {
        const errBody = await resp.text().catch(() => '');
        const samplePath = chunk[0]?.docPath || 'unknown';
        console.warn(
          `[FirestoreRest] BATCH_COMMIT failed (${resp.status}) count=${chunk.length} sample=${samplePath}: ${errBody.slice(0, 260)}`
        );
      }
    } catch (err: any) {
      console.warn(`[FirestoreRest] BATCH_COMMIT error count=${chunk.length}:`, err?.message || err);
    }
  }

  return succeeded;
}
