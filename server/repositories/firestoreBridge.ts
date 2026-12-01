import { FieldValue } from 'firebase-admin/firestore';
import {
  ACTIVE_FIRESTORE_DATABASE_ID,
  firebaseConfig,
  getAdminDb,
} from '../configuration/firebaseConfig.ts';

export const SERVER_TIMESTAMP_SENTINEL = '__CARPING_SERVER_TIMESTAMP__';
export const DELETE_FIELD_SENTINEL = '__CARPING_DELETE_FIELD__';

/**
 * Fail closed when the Firestore emulator is configured but the Admin SDK
 * is unavailable. Never allow local emulator tests to fall back to the
 * production Firestore REST API.
 */
function assertNoProductionRestFallback(): void {
  const emulatorHost = (process.env.FIRESTORE_EMULATOR_HOST || '').trim();

  if (emulatorHost) {
    throw new Error(
      '[CarPing Security] FIRESTORE_EMULATOR_HOST is configured, but the ' +
        'Firebase Admin SDK is unavailable. Production Firestore REST ' +
        'fallback is blocked. Check the local emulator and Admin SDK setup.'
    );
  }
}

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FirestoreRestValue[] };
  mapValue?: { fields?: Record<string, FirestoreRestValue> };
}

interface FirestoreRestDocument {
  name: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
}

function getBaseUrl(): string {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${ACTIVE_FIRESTORE_DATABASE_ID}/documents`;
}

function toRestValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toRestValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined && v !== SERVER_TIMESTAMP_SENTINEL) {
        fields[k] = toRestValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromRestValue(val: FirestoreRestValue | undefined): unknown {
  if (!val) return null;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v) => fromRestValue(v));
  }
  if ('mapValue' in val) {
    const obj: Record<string, unknown> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      obj[k] = fromRestValue(v);
    }
    return obj;
  }
  return null;
}

function encodeDocFieldsAndTransforms(data: Record<string, unknown>) {
  const fields: Record<string, FirestoreRestValue> = {};
  const fieldTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [];

  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === DELETE_FIELD_SENTINEL) continue;
    if (v === SERVER_TIMESTAMP_SENTINEL) {
      fieldTransforms.push({ fieldPath: k, setToServerValue: 'REQUEST_TIME' });
    } else {
      fields[k] = toRestValue(v);
    }
  }
  return { fields, fieldTransforms };
}

function decodeRestDoc(doc: FirestoreRestDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      out[k] = fromRestValue(v);
    }
  }
  return out;
}

function toAdminPayload(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v === DELETE_FIELD_SENTINEL) {
      out[k] = FieldValue.delete();
    } else if (v === SERVER_TIMESTAMP_SENTINEL) {
      out[k] = FieldValue.serverTimestamp();
    } else {
      out[k] = v;
    }
  }
  return out;
}

export interface CommitWrite {
  docPath: string;
  data: Record<string, unknown>;
  mergeFields?: string[];
}

export async function getDocByPath(
  docPath: string,
  idToken?: string
): Promise<Record<string, unknown> | null> {
  const adminDb = getAdminDb();
  if (!adminDb) assertNoProductionRestFallback();
  if (adminDb) {
    const snap = await adminDb.doc(docPath).get();
    return snap.exists ? (snap.data() as Record<string, unknown>) : null;
  }

  const headers: Record<string, string> = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const url = `${getBaseUrl()}/${docPath}?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
  const res = await fetch(url, { headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Firestore GET ${docPath} failed (${res.status}): ${txt}`);
  }
  const json = (await res.json()) as FirestoreRestDocument;
  return decodeRestDoc(json);
}

export async function listCollectionByPath(
  collectionPath: string,
  idToken?: string
): Promise<Array<Record<string, unknown>>> {
  const adminDb = getAdminDb();
  if (!adminDb) assertNoProductionRestFallback();
  if (adminDb) {
    const snap = await adminDb.collection(collectionPath).get();
    return snap.docs.map((d) => d.data() as Record<string, unknown>);
  }

  const headers: Record<string, string> = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const allDocs: Array<Record<string, unknown>> = [];
  let pageToken = '';
  for (let page = 0; page < 50; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `${getBaseUrl()}/${collectionPath}?pageSize=300${tokenParam}&key=${encodeURIComponent(firebaseConfig.apiKey)}`;
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Firestore LIST ${collectionPath} failed (${res.status}): ${txt}`);
    }
    const json = (await res.json()) as {
      documents?: FirestoreRestDocument[];
      nextPageToken?: string;
    };
    for (const d of json.documents || []) {
      allDocs.push(decodeRestDoc(d));
    }
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return allDocs;
}

export async function queryCollectionEqual(
  collectionPath: string,
  fieldPath: string,
  value: string,
  idToken?: string
): Promise<Array<Record<string, unknown>>> {
  const adminDb = getAdminDb();
  if (!adminDb) assertNoProductionRestFallback();
  if (adminDb) {
    const snap = await adminDb.collection(collectionPath).where(fieldPath, '==', value).get();
    return snap.docs.map((d) => d.data() as Record<string, unknown>);
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${ACTIVE_FIRESTORE_DATABASE_ID}/documents:runQuery?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionPath }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: 300,
      },
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Firestore QUERY ${collectionPath} failed (${res.status}): ${txt}`);
  }
  const rows = (await res.json()) as Array<{ document?: FirestoreRestDocument }>;
  return rows.filter((r) => Boolean(r.document)).map((r) => decodeRestDoc(r.document!));
}

export async function deleteDocByPath(
  docPath: string,
  idToken?: string
): Promise<void> {
  const adminDb = getAdminDb();
  if (!adminDb) assertNoProductionRestFallback();
  if (adminDb) {
    await adminDb.doc(docPath).delete();
    return;
  }

  const headers: Record<string, string> = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const url = `${getBaseUrl()}/${docPath}?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
  const res = await fetch(url, { method: 'DELETE', headers });
  if (res.status === 404) return;
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Firestore DELETE ${docPath} failed (${res.status}): ${txt}`);
  }
}

export async function commitWrites(
  writes: CommitWrite[],
  idToken?: string
): Promise<void> {
  if (writes.length === 0) return;
  const CHUNK_SIZE = 400;
  const adminDb = getAdminDb();
  if (!adminDb) assertNoProductionRestFallback();

  for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
    const chunk = writes.slice(i, i + CHUNK_SIZE);
    if (adminDb) {
      const batch = adminDb.batch();
      for (const w of chunk) {
        const ref = adminDb.doc(w.docPath);
        const payload = toAdminPayload(w.data);
        if (w.mergeFields && w.mergeFields.length > 0) {
          batch.set(ref, payload, { mergeFields: w.mergeFields });
        } else {
          batch.set(ref, payload);
        }
      }
      await batch.commit();
      continue;
    }

    const docRoot = `projects/${firebaseConfig.projectId}/databases/${ACTIVE_FIRESTORE_DATABASE_ID}/documents`;
    const restWrites = chunk.map((w) => {
      const { fields, fieldTransforms } = encodeDocFieldsAndTransforms(w.data);
      const writeObj: Record<string, unknown> = {
        update: {
          name: `${docRoot}/${w.docPath}`,
          fields,
        },
      };
      if (w.mergeFields && w.mergeFields.length > 0) {
        writeObj.updateMask = { fieldPaths: w.mergeFields };
      }
      if (fieldTransforms.length > 0) {
        writeObj.updateTransforms = fieldTransforms;
      }
      return writeObj;
    });

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${ACTIVE_FIRESTORE_DATABASE_ID}/documents:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ writes: restWrites }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Firestore COMMIT failed (${res.status}): ${txt}`);
    }
  }
}
