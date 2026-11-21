import * as XLSX from 'xlsx';
import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import type {
  Organization,
  SocietyDirectoryEntry,
  SocietyRequestRecord,
} from '../types/index.ts';

export interface ParsedSocietyRow {
  societyId: string;
  name: string;
  area: string;
  city: string;
  state: string;
  pincode: string;
  address: string;
  type: Organization['type'];
  registrationNo: string;
  blocks: string[];
  parkingZones?: string[];
  searchText: string;
}

export interface SocietySpreadsheetParseResult {
  rows: ParsedSocietyRow[];
  totalRawRows: number;
  skippedRows: number;
  detectedColumns: string[];
  sheetName: string;
}

const VALID_TYPES: Organization['type'][] = [
  'housing_society',
  'apartment_complex',
  'office',
  'parking_operator',
  'fleet_company',
];

function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeOrgType(raw: string): Organization['type'] {
  const lower = raw.toLowerCase().trim();
  if (!lower) return 'housing_society';
  if (VALID_TYPES.includes(lower as Organization['type'])) {
    return lower as Organization['type'];
  }
  if (lower.includes('apartment') || lower.includes('residency') || lower.includes('flat')) {
    return 'apartment_complex';
  }
  if (lower.includes('office') || lower.includes('tech') || lower.includes('it park') || lower.includes('corporate')) {
    return 'office';
  }
  if (lower.includes('parking') || lower.includes('mall')) {
    return 'parking_operator';
  }
  if (lower.includes('fleet') || lower.includes('logistics') || lower.includes('transport')) {
    return 'fleet_company';
  }
  return 'housing_society';
}

export function normalizePincode(raw: unknown): string {
  const digits = String(raw ?? '')
    .replace(/\D/g, '')
    .slice(0, 10);
  return digits || String(raw ?? '').trim().slice(0, 16);
}

export function buildSocietySearchText(item: {
  name?: string;
  area?: string;
  city?: string;
  state?: string;
  pincode?: string;
  address?: string;
  registrationNo?: string;
}): string {
  return [
    item.name || '',
    item.area || '',
    item.city || '',
    item.state || '',
    item.pincode || '',
    item.address || '',
    item.registrationNo || '',
  ]
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function makeDeterministicSocietyId(name: string, pincode: string, area: string): string {
  const base = `${name}_${area}_${pincode}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  // Small deterministic FNV-1a 32-bit hash suffix so similar names stay distinct & URL-safe
  const raw = `${name.trim().toLowerCase()}|${area.trim().toLowerCase()}|${pincode.trim()}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  const safeBase = base || 'entry';
  return `soc_${safeBase}_${suffix}`.slice(0, 120);
}

function pickField(rowMap: Record<string, string>, aliases: string[]): string {
  for (const alias of aliases) {
    if (rowMap[alias]) return rowMap[alias];
  }
  for (const [k, v] of Object.entries(rowMap)) {
    if (!v) continue;
    for (const alias of aliases) {
      if (k.includes(alias)) return v;
    }
  }
  return '';
}

export async function parseSocietySpreadsheet(
  file: File
): Promise<SocietySpreadsheetParseResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('The uploaded spreadsheet does not contain any worksheet.');
  }
  const sheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false,
  });

  const detectedSet = new Set<string>();
  const deduped = new Map<string, ParsedSocietyRow>();
  let skippedRows = 0;

  for (const raw of rawRows) {
    const normalizedRow: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      const nk = normalizeHeader(k);
      if (nk) {
        detectedSet.add(k.trim());
        normalizedRow[nk] = String(v ?? '').trim();
      }
    }

    const name = pickField(normalizedRow, [
      'society name',
      'society',
      'organization name',
      'organisation name',
      'chs name',
      'complex name',
      'apartment name',
      'building name',
      'name',
    ]).slice(0, 180);

    if (!name || name.length < 2) {
      skippedRows++;
      continue;
    }

    const area = pickField(normalizedRow, [
      'area',
      'locality',
      'suburb',
      'sector',
      'location',
      'ward',
      'zone',
    ]).slice(0, 120);

    const city =
      pickField(normalizedRow, ['city', 'town', 'district', 'municipality']).slice(0, 100) ||
      'Pune';

    const state =
      pickField(normalizedRow, ['state', 'province', 'region']).slice(0, 80) ||
      'Maharashtra';

    const pincode = normalizePincode(
      pickField(normalizedRow, ['pincode', 'pin code', 'pin', 'postal code', 'zip code', 'zip'])
    );

    const address = pickField(normalizedRow, [
      'full address',
      'address',
      'street address',
      'street',
      'landmark',
    ]).slice(0, 320);

    const rawType = pickField(normalizedRow, ['type', 'organization type', 'category']);
    const type = normalizeOrgType(rawType);

    const registrationNo = pickField(normalizedRow, [
      'registration no',
      'registration number',
      'reg no',
      'chs no',
      'chs number',
      'rera',
    ]).slice(0, 80);

    const blocksRaw = pickField(normalizedRow, ['wings', 'blocks', 'towers', 'buildings']);
    const blocks = blocksRaw
      ? blocksRaw
          .split(/[,;|/]/)
          .map((b) => b.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];

    const parkingRaw = pickField(normalizedRow, ['parking zones', 'parking', 'parking zone', 'bays']);
    const parkingZones = parkingRaw
      ? parkingRaw
          .split(/[,;|/]/)
          .map((b) => b.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];

    const societyId = makeDeterministicSocietyId(name, pincode, area);
    const searchText = buildSocietySearchText({
      name,
      area,
      city,
      state,
      pincode,
      address,
      registrationNo,
    });

    deduped.set(societyId, {
      societyId,
      name,
      area,
      city,
      state,
      pincode,
      address: address || [area, city, state, pincode].filter(Boolean).join(', '),
      type,
      registrationNo,
      blocks,
      parkingZones,
      searchText,
    });
  }

  return {
    rows: Array.from(deduped.values()),
    totalRawRows: rawRows.length,
    skippedRows,
    detectedColumns: Array.from(detectedSet),
    sheetName,
  };
}

export function downloadSocietySampleTemplate() {
  const sampleRows = [
    {
      'Society Name': 'Emerald Greens Co-op Housing Society',
      Area: 'Baner',
      City: 'Pune',
      State: 'Maharashtra',
      Pincode: '411045',
      Address: 'Baner Road, Near Balewadi High Street, Baner, Pune 411045',
      Type: 'housing_society',
      'Registration No': 'PNA/HSG/TC/12045',
      Wings: 'A, B, C, D',
    },
    {
      'Society Name': 'Magarpatta Cosmos Residency',
      Area: 'Hadapsar',
      City: 'Pune',
      State: 'Maharashtra',
      Pincode: '411028',
      Address: 'Magarpatta City, Hadapsar, Pune 411028',
      Type: 'apartment_complex',
      'Registration No': 'PNA/HSG/TC/14890',
      Wings: 'Tower 1, Tower 2, Tower 3',
    },
  ];
  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Pune_Societies');
  XLSX.writeFile(workbook, 'CarPing_Societies_Template.xlsx');
}

export function filterSocietiesLocal(
  items: SocietyDirectoryEntry[],
  filters: {
    name?: string;
    area?: string;
    city?: string;
    pincode?: string;
    q?: string;
  },
  maxResults = 15
): SocietyDirectoryEntry[] {
  const qName = (filters.name || '').trim().toLowerCase();
  const qArea = (filters.area || '').trim().toLowerCase();
  const qCity = (filters.city || '').trim().toLowerCase();
  const qPin = (filters.pincode || '').trim().toLowerCase();
  const qAll = (filters.q || '').trim().toLowerCase();

  if (!qName && !qArea && !qCity && !qPin && !qAll) return [];

  const scored: Array<{ item: SocietyDirectoryEntry; score: number }> = [];

  for (const item of items) {
    if (item.status === 'inactive') continue;
    const n = (item.name || '').toLowerCase();
    const a = (item.area || '').toLowerCase();
    const c = (item.city || '').toLowerCase();
    const p = (item.pincode || '').toLowerCase();
    const addr = (item.address || '').toLowerCase();
    const st = (item.searchText || `${n} ${a} ${c} ${p} ${addr}`).toLowerCase();

    let matches = true;
    let score = 0;

    if (qName) {
      if (n.includes(qName) || st.includes(qName)) {
        score += n.startsWith(qName) ? 50 : n.includes(qName) ? 30 : 10;
      } else {
        matches = false;
      }
    }
    if (matches && qArea) {
      if (a.includes(qArea) || addr.includes(qArea) || st.includes(qArea)) {
        score += a.startsWith(qArea) ? 35 : 20;
      } else {
        matches = false;
      }
    }
    if (matches && qCity) {
      if (c.includes(qCity) || st.includes(qCity)) {
        score += c.startsWith(qCity) ? 25 : 15;
      } else {
        matches = false;
      }
    }
    if (matches && qPin) {
      if (p.includes(qPin) || addr.includes(qPin)) {
        score += p.startsWith(qPin) ? 45 : 20;
      } else {
        matches = false;
      }
    }
    if (matches && qAll) {
      if (st.includes(qAll)) {
        score += n.startsWith(qAll) ? 40 : 15;
      } else {
        matches = false;
      }
    }

    if (matches) {
      scored.push({ item, score });
    }
  }

  scored.sort((x, y) => y.score - x.score || x.item.name.localeCompare(y.item.name));
  return scored.slice(0, maxResults).map((s) => s.item);
}

export async function listActiveSocietiesDirect(): Promise<SocietyDirectoryEntry[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'societies'), where('status', '==', 'active'))
    );
    return snap.docs.map((d) => d.data() as SocietyDirectoryEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'societies');
  }
}

export async function listAllSocietiesDirect(): Promise<SocietyDirectoryEntry[]> {
  try {
    const snap = await getDocs(collection(db, 'societies'));
    return snap.docs.map((d) => d.data() as SocietyDirectoryEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'societies');
  }
}

export async function updateSocietyDirect(params: {
  societyId: string;
  updates: {
    name: string;
    area: string;
    city: string;
    state: string;
    pincode: string;
    address: string;
    type: Organization['type'];
    registrationNo?: string;
    blocks?: string[];
    parkingZones?: string[];
    status: 'active' | 'inactive';
  };
}): Promise<void> {
  try {
    const ref = doc(db, 'societies', params.societyId);
    const searchText = buildSocietySearchText({
      name: params.updates.name,
      area: params.updates.area,
      city: params.updates.city,
      state: params.updates.state,
      pincode: params.updates.pincode,
      address: params.updates.address,
      registrationNo: params.updates.registrationNo,
    });
    await updateDoc(ref, {
      name: params.updates.name.trim(),
      area: params.updates.area.trim(),
      city: params.updates.city.trim() || 'Pune',
      state: params.updates.state.trim() || 'Maharashtra',
      pincode: params.updates.pincode.trim(),
      address: params.updates.address.trim(),
      type: params.updates.type,
      registrationNo: (params.updates.registrationNo || '').trim(),
      blocks: params.updates.blocks || [],
      parkingZones: params.updates.parkingZones || [],
      status: params.updates.status,
      searchText,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'societies');
  }
}

export async function bulkImportSocietiesDirect(params: {
  rows: ParsedSocietyRow[];
  actorUid: string;
}): Promise<{ importedCount: number }> {
  const CHUNK_SIZE = 350;
  let importedCount = 0;

  try {
    for (let i = 0; i < params.rows.length; i += CHUNK_SIZE) {
      const chunk = params.rows.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const row of chunk) {
        const ref = doc(db, 'societies', row.societyId);
        batch.set(ref, {
          societyId: row.societyId,
          name: row.name,
          area: row.area,
          city: row.city || 'Pune',
          state: row.state || 'Maharashtra',
          pincode: row.pincode,
          address: row.address,
          type: row.type,
          registrationNo: row.registrationNo,
          blocks: row.blocks,
          parkingZones: row.parkingZones || [],
          status: 'active',
          source: 'import',
          searchText: row.searchText,
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        importedCount++;
      }
      await batch.commit();
    }
    return { importedCount };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'societies');
  }
}

export async function submitSocietyRequestDirect(params: {
  requestedByUid: string;
  requestedByEmail: string;
  requestedByName?: string;
  societyName: string;
  area?: string;
  city: string;
  state?: string;
  pincode?: string;
  address?: string;
  organizationType: Organization['type'];
  registrationNo?: string;
  notes?: string;
}): Promise<{ requestId: string }> {
  const requestId = `socreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'societyRequests', requestId), {
      requestId,
      requestedByUid: params.requestedByUid,
      requestedByEmail: params.requestedByEmail,
      ...(params.requestedByName ? { requestedByName: params.requestedByName } : {}),
      societyName: params.societyName.trim(),
      area: (params.area || '').trim(),
      city: params.city.trim(),
      state: (params.state || '').trim(),
      pincode: (params.pincode || '').trim(),
      address: (params.address || '').trim(),
      organizationType: params.organizationType,
      registrationNo: (params.registrationNo || '').trim(),
      notes: (params.notes || '').trim(),
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return { requestId };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'societyRequests');
  }
}

export async function reviewSocietyRequestDirect(params: {
  request: SocietyRequestRecord;
  decision: 'approved' | 'rejected';
  reviewerUid: string;
  adminNotes?: string;
  editedSociety?: {
    name: string;
    area: string;
    city: string;
    state: string;
    pincode: string;
    address: string;
    type: Organization['type'];
    registrationNo?: string;
  };
}): Promise<{ approvedSocietyId?: string }> {
  try {
    const batch = writeBatch(db);
    let approvedSocietyId = '';
    if (params.decision === 'approved') {
      const s = params.editedSociety || {
        name: params.request.societyName,
        area: params.request.area || '',
        city: params.request.city,
        state: params.request.state || 'Maharashtra',
        pincode: params.request.pincode || '',
        address: params.request.address || '',
        type: params.request.organizationType,
        registrationNo: params.request.registrationNo || '',
      };
      approvedSocietyId = makeDeterministicSocietyId(s.name, s.pincode, s.area);
      batch.set(doc(db, 'societies', approvedSocietyId), {
        societyId: approvedSocietyId,
        name: s.name.trim(),
        area: s.area.trim(),
        city: s.city.trim(),
        state: s.state.trim(),
        pincode: s.pincode.trim(),
        address: s.address.trim(),
        type: s.type,
        registrationNo: (s.registrationNo || '').trim(),
        blocks: [],
        status: 'active',
        source: 'request_approved',
        searchText: buildSocietySearchText(s),
        createdBy: params.reviewerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    batch.update(doc(db, 'societyRequests', params.request.requestId), {
      status: params.decision,
      adminNotes: (params.adminNotes || '').trim(),
      reviewedBy: params.reviewerUid,
      reviewedAt: serverTimestamp(),
      ...(approvedSocietyId ? { approvedSocietyId } : {}),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return { approvedSocietyId: approvedSocietyId || undefined };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'societyRequests');
  }
}
