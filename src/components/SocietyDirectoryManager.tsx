import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
} from 'firebase/firestore';
import {
  Building2,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../services/firebase.ts';
import { isJsonResponse } from '../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../services/apiClient.ts';
import {
  bulkImportSocietiesDirect,
  downloadSocietySampleTemplate,
  listAllSocietiesDirect,
  parseSocietySpreadsheet,
  reviewSocietyRequestDirect,
  updateSocietyDirect,
  type ParsedSocietyRow,
  type SocietySpreadsheetParseResult,
} from '../services/societyDirectory.ts';
import type {
  Organization,
  SocietyDirectoryEntry,
  SocietyRequestRecord,
} from '../types/index.ts';

interface SocietyDirectoryManagerProps {
  onDirectoryUpdated?: () => void;
}

interface PincodeFetchSummary {
  pincode: string;
  localities: string[];
  city: string;
  expectedCount?: number;
  approxRegisteredCount?: number;
  directoryCount: number;
  newlyImportedCount: number;
  fetchedSampleNames: string[];
}

interface EditSocietyFormState {
  societyId: string;
  name: string;
  type: Organization['type'];
  area: string;
  city: string;
  state: string;
  pincode: string;
  address: string;
  registrationNo: string;
  blocksText: string;
  parkingZonesText: string;
  status: 'active' | 'inactive';
}

export function SocietyDirectoryManager({
  onDirectoryUpdated,
}: SocietyDirectoryManagerProps) {
  const { firebaseUser, isAdmin, isSuperAdmin, getIdToken } = useAuth();
  const canManageDirectory = isAdmin || isSuperAdmin;

  // Directory list
  const [societies, setSocieties] = useState<SocietyDirectoryEntry[]>([]);
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [dirSearch, setDirSearch] = useState('');
  const [selectedPincodeFilter, setSelectedPincodeFilter] = useState<string>('all');

  // Pune Master Seed & Pincode Fetcher
  const [seedingPune, setSeedingPune] = useState(false);
  const [pincodeInput, setPincodeInput] = useState('411045, 411057, 411038, 411014, 411028');
  const [fetchingPincodes, setFetchingPincodes] = useState(false);
  const [pincodeSummaries, setPincodeSummaries] = useState<PincodeFetchSummary[]>([]);

  // Spreadsheet bulk upload state
  const [parseResult, setParseResult] = useState<SocietySpreadsheetParseResult | null>(null);
  const [selectedFileName, setSelectedFileName] = useState('');
  const [parsingFile, setParsingFile] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');

  // Pending & reviewed society requests
  const [requests, setRequests] = useState<SocietyRequestRecord[]>([]);
  const [requestEdits, setRequestEdits] = useState<
    Record<
      string,
      {
        name: string;
        area: string;
        city: string;
        state: string;
        pincode: string;
        address: string;
        type: Organization['type'];
        registrationNo: string;
        adminNotes: string;
      }
    >
  >({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  // Manual single society add state
  const [manualForm, setManualForm] = useState({
    name: '',
    area: '',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '',
    address: '',
    type: 'housing_society' as Organization['type'],
    registrationNo: '',
    blocksText: 'Block A, Block B',
    parkingZonesText: 'Visitor Bay, Basement 1',
  });
  const [addingManual, setAddingManual] = useState(false);

  // Edit society modal state
  const [editingSociety, setEditingSociety] = useState<EditSocietyFormState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Inline delete confirm state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!editingSociety) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingEdit) {
        setEditingSociety(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingSociety, savingEdit]);

  const loadDirectory = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingDirectory(true);
    try {
      const idToken = await getIdToken();
      if (idToken) {
        try {
          const res = await apiFetch('/api/admin/societies', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{
              societies?: SocietyDirectoryEntry[];
              error?: string;
            }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to load societies');
            setSocieties(data.societies || []);
            return;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }
      const list = await listAllSocietiesDirect();
      setSocieties(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load societies directory.');
    } finally {
      setLoadingDirectory(false);
    }
  }, [getIdToken, isAdmin]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    if (!isAdmin) return;
    const unsub = onSnapshot(
      collection(db, 'societyRequests'),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as SocietyRequestRecord);
        list.sort((a, b) => {
          if (a.status === 'pending' && b.status !== 'pending') return -1;
          if (a.status !== 'pending' && b.status === 'pending') return 1;
          return (b.societyName || '').localeCompare(a.societyName || '');
        });
        setRequests(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'societyRequests')
    );
    return () => unsub();
  }, [isAdmin]);

  const handleSeedPuneMaster = async () => {
    if (!isAdmin) return;
    setSeedingPune(true);
    setErrorMsg('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Authentication required.');
      const res = await apiFetch('/api/admin/societies/seed-pune', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ overwrite: false }),
      });
      const data = await parseJsonResponse<{
        insertedCount?: number;
        skippedExistingCount?: number;
        totalDirectoryCount?: number;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to sync Pune master directory.');
      setNotice(
        `Pune Master Directory synced: ${data.insertedCount || 0} new societies added (${data.skippedExistingCount || 0} existing preserved, total ${data.totalDirectoryCount || 0}).`
      );
      await loadDirectory();
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sync Pune master directory.');
    } finally {
      setSeedingPune(false);
    }
  };

  const handleFetchByPincodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pincodeInput.trim()) return;
    setFetchingPincodes(true);
    setErrorMsg('');
    setNotice('');

    // Parse lines or comma-separated pairs like "411045, 527" or "411045 - 527" or "411045"
    const lines = pincodeInput
      .split(/\n|;/)
      .map((l) => l.trim())
      .filter(Boolean);

    const parsedRequests: Array<{ pincode: string; expectedCount?: number }> = [];
    for (const line of lines) {
      const pairMatch = line.match(/^(\d{6})\s*[,:\-|\t ]\s*(\d{1,6})$/);
      if (pairMatch) {
        parsedRequests.push({
          pincode: pairMatch[1],
          expectedCount: Number(pairMatch[2]),
        });
      } else {
        const pins = line.match(/\d{6}/g) || [];
        for (const p of pins) {
          parsedRequests.push({ pincode: p });
        }
      }
    }

    if (parsedRequests.length === 0) {
      setFetchingPincodes(false);
      setErrorMsg('Enter one or more 6-digit Pune pincodes (optionally paired with registry count, e.g. 411045, 527).');
      return;
    }

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Authentication required.');
      const res = await apiFetch('/api/admin/societies/fetch-pincode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ pincodes: parsedRequests, save: true }),
      });
      const data = await parseJsonResponse<{
        totalNewlyImported?: number;
        summaries?: PincodeFetchSummary[];
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to fetch societies for pincodes.');
      setPincodeSummaries(data.summaries || []);
      setNotice(
        `Fetched & synced ${parsedRequests.length} Pune pincode(s): ${data.totalNewlyImported || 0} newly discovered societies added to Master Data.`
      );
      await loadDirectory();
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch societies by pincode.');
    } finally {
      setFetchingPincodes(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canManageDirectory) return;
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    setNotice('');
    setParsingFile(true);
    setSelectedFileName(file.name);
    try {
      const parsed = await parseSocietySpreadsheet(file);
      setParseResult(parsed);
      if (parsed.rows.length === 0) {
        setErrorMsg(
          `No valid society rows found in "${file.name}". Ensure there is a "Society Name" or "Name" column.`
        );
      }
    } catch (err) {
      setParseResult(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read spreadsheet file.');
    } finally {
      setParsingFile(false);
    }
  };

  const handleImportParsedRows = async () => {
    if (!canManageDirectory || !parseResult || parseResult.rows.length === 0 || !firebaseUser) return;
    setImporting(true);
    setErrorMsg('');
    setNotice('');
    const rows = parseResult.rows;
    const CHUNK = 1000;
    let totalImported = 0;

    try {
      const idToken = await getIdToken();
      const totalBatches = Math.ceil(rows.length / CHUNK);

      for (let i = 0; i < rows.length; i += CHUNK) {
        const batchNum = Math.floor(i / CHUNK) + 1;
        setImportProgress(`Importing batch ${batchNum} of ${totalBatches}...`);
        const chunk: ParsedSocietyRow[] = rows.slice(i, i + CHUNK);

        let handledByApi = false;
        if (idToken) {
          try {
            const res = await apiFetch('/api/admin/societies/bulk-import', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ rows: chunk }),
            });
            if (isJsonResponse(res)) {
              const data = await parseJsonResponse<{ importedCount?: number; error?: string }>(res);
              if (!res.ok) throw new Error(data.error || 'Bulk import failed');
              totalImported += Number(data.importedCount || chunk.length);
              handledByApi = true;
            }
          } catch (err) {
            if (err instanceof Error && !err.message.includes('Failed to fetch')) {
              throw err;
            }
          }
        }

        if (!handledByApi) {
          const direct = await bulkImportSocietiesDirect({
            rows: chunk,
            actorUid: firebaseUser.uid,
          });
          totalImported += direct.importedCount;
        }
      }

      setNotice(
        `Imported ${totalImported} society record(s) from "${selectedFileName}" into the live directory.`
      );
      setParseResult(null);
      setSelectedFileName('');
      setImportProgress('');
      await loadDirectory();
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setImporting(false);
      setImportProgress('');
    }
  };

  const handleAddSingleSociety = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualForm.name.trim() || !firebaseUser) return;
    setAddingManual(true);
    setErrorMsg('');
    setNotice('');

    const blocks = manualForm.blocksText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parkingZones = manualForm.parkingZonesText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const idToken = await getIdToken();
      let handled = false;
      if (idToken) {
        try {
          const res = await apiFetch('/api/admin/societies', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              name: manualForm.name.trim(),
              area: manualForm.area.trim(),
              city: manualForm.city.trim() || 'Pune',
              state: manualForm.state.trim() || 'Maharashtra',
              pincode: manualForm.pincode.trim(),
              address: manualForm.address.trim(),
              type: manualForm.type,
              registrationNo: manualForm.registrationNo.trim(),
              blocks,
              parkingZones,
            }),
          });
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{ error?: string }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to add society');
            handled = true;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }

      if (!handled) {
        await bulkImportSocietiesDirect({
          rows: [
            {
              societyId: `soc_${Date.now().toString(36)}`,
              name: manualForm.name.trim(),
              area: manualForm.area.trim(),
              city: manualForm.city.trim() || 'Pune',
              state: manualForm.state.trim() || 'Maharashtra',
              pincode: manualForm.pincode.trim(),
              address:
                manualForm.address.trim() ||
                [manualForm.area, manualForm.city, manualForm.state, manualForm.pincode]
                  .filter(Boolean)
                  .join(', '),
              type: manualForm.type,
              registrationNo: manualForm.registrationNo.trim(),
              blocks,
              parkingZones,
              searchText: [
                manualForm.name,
                manualForm.area,
                manualForm.city,
                manualForm.state,
                manualForm.pincode,
                manualForm.address,
              ]
                .join(' ')
                .toLowerCase(),
            },
          ],
          actorUid: firebaseUser.uid,
        });
      }

      setNotice(`Added "${manualForm.name.trim()}" to the Master Societies Directory.`);
      setManualForm((prev) => ({
        ...prev,
        name: '',
        address: '',
        registrationNo: '',
      }));
      await loadDirectory();
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add society.');
    } finally {
      setAddingManual(false);
    }
  };

  const openEditModal = (soc: SocietyDirectoryEntry) => {
    setEditingSociety({
      societyId: soc.societyId,
      name: soc.name || '',
      type: soc.type || 'housing_society',
      area: soc.area || '',
      city: soc.city || 'Pune',
      state: soc.state || 'Maharashtra',
      pincode: soc.pincode || '',
      address: soc.address || '',
      registrationNo: soc.registrationNo || '',
      blocksText: Array.isArray(soc.blocks) ? soc.blocks.join(', ') : '',
      parkingZonesText: Array.isArray(soc.parkingZones) ? soc.parkingZones.join(', ') : '',
      status: soc.status === 'inactive' ? 'inactive' : 'active',
    });
  };

  const handleSaveSocietyEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSociety || !editingSociety.name.trim()) return;
    setSavingEdit(true);
    setErrorMsg('');
    setNotice('');

    const blocks = editingSociety.blocksText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parkingZones = editingSociety.parkingZonesText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      name: editingSociety.name.trim(),
      type: editingSociety.type,
      area: editingSociety.area.trim(),
      city: editingSociety.city.trim() || 'Pune',
      state: editingSociety.state.trim() || 'Maharashtra',
      pincode: editingSociety.pincode.trim(),
      address:
        editingSociety.address.trim() ||
        [
          editingSociety.area.trim(),
          editingSociety.city.trim(),
          editingSociety.state.trim(),
          editingSociety.pincode.trim(),
        ]
          .filter(Boolean)
          .join(', '),
      registrationNo: editingSociety.registrationNo.trim(),
      blocks,
      parkingZones,
      status: editingSociety.status,
    };

    try {
      const idToken = await getIdToken();
      let handled = false;
      if (idToken) {
        try {
          const res = await apiFetch(
            `/api/admin/societies/${encodeURIComponent(editingSociety.societyId)}`,
            {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify(payload),
            }
          );
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{ error?: string }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to update society');
            handled = true;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }

      if (!handled) {
        await updateSocietyDirect({
          societyId: editingSociety.societyId,
          updates: payload,
        });
      }

      setNotice(`Updated master record for "${payload.name}".`);
      setEditingSociety(null);
      await loadDirectory();
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update society record.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteSociety = async (societyId: string) => {
    setErrorMsg('');
    try {
      const idToken = await getIdToken();
      let handled = false;
      if (idToken) {
        try {
          const res = await apiFetch(`/api/admin/societies/${encodeURIComponent(societyId)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (isJsonResponse(res)) {
            if (!res.ok) {
              const d = await parseJsonResponse<{ error?: string }>(res);
              throw new Error(d.error || 'Delete failed');
            }
            handled = true;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }
      if (!handled) {
        await deleteDoc(doc(db, 'societies', societyId));
      }
      setConfirmDeleteId(null);
      setSocieties((prev) => prev.filter((s) => s.societyId !== societyId));
      setNotice('Removed society record from Master Directory.');
      onDirectoryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove society.');
    }
  };

  const getEditValues = (req: SocietyRequestRecord) => {
    return (
      requestEdits[req.requestId] || {
        name: req.societyName,
        area: req.area || '',
        city: req.city || 'Pune',
        state: req.state || 'Maharashtra',
        pincode: req.pincode || '',
        address: req.address || '',
        type: req.organizationType || 'housing_society',
        registrationNo: req.registrationNo || '',
        adminNotes: req.adminNotes || '',
      }
    );
  };

  const setEditField = (req: SocietyRequestRecord, field: string, value: string) => {
    const base = getEditValues(req);
    setRequestEdits((prev) => ({
      ...prev,
      [req.requestId]: {
        ...base,
        [field]: value,
      },
    }));
  };

  const handleReviewRequest = async (
    req: SocietyRequestRecord,
    decision: 'approved' | 'rejected'
  ) => {
    if (!firebaseUser) return;
    setReviewingId(req.requestId);
    setErrorMsg('');
    setNotice('');
    const edited = getEditValues(req);

    try {
      const idToken = await getIdToken();
      let handled = false;
      if (idToken) {
        try {
          const res = await apiFetch(
            `/api/admin/society-requests/${encodeURIComponent(req.requestId)}/review`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                decision,
                adminNotes: edited.adminNotes,
                editedSociety: edited,
              }),
            }
          );
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{ error?: string }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to review request');
            handled = true;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }

      if (!handled) {
        await reviewSocietyRequestDirect({
          request: req,
          decision,
          reviewerUid: firebaseUser.uid,
          adminNotes: edited.adminNotes,
          editedSociety: edited,
        });
      }

      setNotice(
        decision === 'approved'
          ? `Verified and added "${edited.name}" to the live Societies Directory.`
          : `Marked request for "${edited.name}" as rejected.`
      );
      if (decision === 'approved') {
        await loadDirectory();
        onDirectoryUpdated?.();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to review society request.');
    } finally {
      setReviewingId(null);
    }
  };

  const pincodeBuckets = useMemo(() => {
    const map = new Map<string, { pincode: string; areas: Set<string>; count: number }>();
    for (const s of societies) {
      const pin = (s.pincode || '').trim();
      if (!pin) continue;
      const bucket = map.get(pin) || { pincode: pin, areas: new Set<string>(), count: 0 };
      if (s.area) bucket.areas.add(s.area);
      bucket.count++;
      map.set(pin, bucket);
    }
    return Array.from(map.values())
      .map((b) => ({
        pincode: b.pincode,
        label: Array.from(b.areas).slice(0, 2).join('/'),
        count: b.count,
      }))
      .sort((a, b) => b.count - a.count || a.pincode.localeCompare(b.pincode));
  }, [societies]);

  const filteredSocieties = useMemo(() => {
    const q = dirSearch.trim().toLowerCase();
    return societies.filter((s) => {
      if (selectedPincodeFilter !== 'all' && (s.pincode || '').trim() !== selectedPincodeFilter) {
        return false;
      }
      if (!q) return true;
      return `${s.name} ${s.area || ''} ${s.city || ''} ${s.pincode || ''} ${s.address || ''} ${s.registrationNo || ''} ${(s.blocks || []).join(' ')} ${(s.parkingZones || []).join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [societies, dirSearch, selectedPincodeFilter]);

  const pendingRequests = requests.filter((r) => r.status === 'pending');

  if (!canManageDirectory) {
    return (
      <div className="rounded-2xl border border-red-200 bg-white p-6 text-center text-xs text-red-700 font-semibold">
        Admin or Super Admin authorization is required to upload or manage Master Societies Directory data.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800">
          {errorMsg}
        </div>
      )}

      {/* 0. Pune, Maharashtra Master Data & Pincode Registry Fetcher */}
      <div className="rounded-2xl border border-[#CBD5E1] bg-gradient-to-br from-[#F8FAFC] to-white p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Database className="mt-0.5 h-5 w-5 text-[#168B8B]" />
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1D33]">
                Pune, Maharashtra Master Directory &amp; Pincode Registry Fetcher
              </h3>
              <p className="text-xs text-[#64748B]">
                Pre-loaded with verified Pune &amp; PCMC housing societies across {pincodeBuckets.length} pincodes.
                Fetch additional records by pincode (or paste Pincode &amp; Registry Count pairs) and manage every record below.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={seedingPune}
            onClick={() => void handleSeedPuneMaster()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B1D33] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${seedingPune ? 'animate-spin' : ''}`} />
            {seedingPune ? 'Syncing Pune Data...' : 'Sync Pune Master Data'}
          </button>
        </div>

        <form onSubmit={handleFetchByPincodes} className="space-y-2.5">
          <label className="block text-xs font-semibold text-[#0B1D33]">
            Fetch Societies by Pune Pincode(s) &amp; Optional Registry Counts
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <textarea
              rows={2}
              value={pincodeInput}
              onChange={(e) => setPincodeInput(e.target.value)}
              placeholder="Enter Pune pincodes or 'Pincode, Count' per line (e.g. 411045, 527 or 411057, 685)"
              className="flex-1 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2 font-mono-tabular text-xs"
            />
            <button
              type="submit"
              disabled={fetchingPincodes}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#FFC900] px-4 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
            >
              <MapPin className="h-3.5 w-3.5" />
              {fetchingPincodes ? 'Fetching...' : 'Fetch & Sync Pincodes'}
            </button>
          </div>
          <p className="text-[11px] text-[#64748B]">
            Tip: Paste comma/space-separated pincodes (e.g. <code>411045, 411057</code>) or one <code>pincode, count</code> per line from your registry sheet.
          </p>
        </form>

        {pincodeSummaries.length > 0 && (
          <div className="max-h-56 overflow-auto rounded-xl border border-[#E2E8F0] bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E2E8F0] bg-[#F5F7FA] text-[11px] font-semibold text-[#64748B]">
                <tr>
                  <th className="px-3 py-2">Pincode</th>
                  <th className="px-3 py-2">Localities</th>
                  <th className="px-3 py-2">Registry Count</th>
                  <th className="px-3 py-2">Master Records</th>
                  <th className="px-3 py-2">Newly Synced</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {pincodeSummaries.map((sum) => (
                  <tr key={sum.pincode}>
                    <td className="px-3 py-2 font-mono-tabular font-bold text-[#0B1D33]">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPincodeFilter(sum.pincode);
                          setManualForm((prev) => ({
                            ...prev,
                            pincode: sum.pincode,
                            area: sum.localities[0] || prev.area,
                            city: sum.city || 'Pune',
                          }));
                        }}
                        className="underline decoration-[#168B8B] hover:text-[#168B8B]"
                      >
                        {sum.pincode}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-[#475569]">
                      {sum.localities.join(', ') || sum.city}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-[#475569]">
                      {sum.expectedCount ?? (sum.approxRegisteredCount ? `~${sum.approxRegisteredCount}` : '—')}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular font-semibold text-[#0B1D33]">
                      {sum.directoryCount}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-emerald-700 font-semibold">
                      +{sum.newlyImportedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 1. Upload .xls / .xlsx / .csv Pune / City Societies File */}
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-[#168B8B]" />
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1D33]">
                Bulk Upload Societies List (.xls, .xlsx, .csv)
              </h3>
              <p className="text-xs text-[#64748B]">
                Upload your Pune or city societies spreadsheet. Columns are matched automatically
                (Society Name, Area/Locality, City, State, Pincode, Address, Type, Registration No, Wings, Parking Zones).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => downloadSocietySampleTemplate()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5 text-[#168B8B]" />
            Download Sample .xlsx
          </button>
        </div>

        <label className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-6 text-center transition-colors hover:border-[#168B8B] hover:bg-teal-50/40">
          <Upload className="h-7 w-7 text-[#168B8B]" />
          <span className="mt-2 text-sm font-bold text-[#0B1D33]">
            {parsingFile
              ? 'Reading spreadsheet...'
              : selectedFileName
                ? `Selected: ${selectedFileName}`
                : 'Choose .xls, .xlsx, or .csv file to upload societies'}
          </span>
          <span className="mt-1 text-xs text-[#64748B]">
            Supports Excel workbooks (.xls, .xlsx) and CSV spreadsheets. Duplicates are merged automatically.
          </span>
          <input
            type="file"
            accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
          />
        </label>

        {parseResult && parseResult.rows.length > 0 && (
          <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[#0B1D33]">
                <p className="font-bold">
                  Ready to import {parseResult.rows.length} society record(s) from sheet “
                  {parseResult.sheetName}”
                </p>
                <p className="mt-0.5 text-[#64748B]">
                  Raw rows: {parseResult.totalRawRows} · Skipped blank rows: {parseResult.skippedRows} ·
                  Detected columns: {parseResult.detectedColumns.join(', ') || 'None'}
                </p>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleImportParsedRows()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                {importing
                  ? importProgress || 'Importing...'
                  : `Import ${parseResult.rows.length} Societies to Directory`}
              </button>
            </div>

            <div className="max-h-64 overflow-auto rounded-xl border border-[#E2E8F0] bg-white">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E2E8F0] bg-[#F5F7FA] text-[11px] font-semibold text-[#64748B]">
                  <tr>
                    <th className="px-3 py-2">Society Name</th>
                    <th className="px-3 py-2">Area</th>
                    <th className="px-3 py-2">City</th>
                    <th className="px-3 py-2">Pincode</th>
                    <th className="px-3 py-2">Type</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {parseResult.rows.slice(0, 12).map((r) => (
                    <tr key={r.societyId}>
                      <td className="px-3 py-2 font-semibold text-[#0B1D33]">{r.name}</td>
                      <td className="px-3 py-2 text-[#475569]">{r.area || '—'}</td>
                      <td className="px-3 py-2 text-[#475569]">{r.city}</td>
                      <td className="px-3 py-2 font-mono-tabular text-[#475569]">
                        {r.pincode || '—'}
                      </td>
                      <td className="px-3 py-2 text-[#64748B]">{r.type.replace(/_/g, ' ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {parseResult.rows.length > 12 && (
                <p className="border-t border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px] text-[#64748B]">
                  Showing first 12 of {parseResult.rows.length} parsed societies.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 2. User-Submitted Society Addition Requests Queue */}
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#0B1D33]">
              Unlisted Society Addition Requests ({pendingRequests.length} pending)
            </h3>
            <p className="text-xs text-[#64748B]">
              Review, edit, and verify society submissions sent by users before adding them to the directory.
            </p>
          </div>
        </div>

        {requests.length === 0 ? (
          <p className="py-4 text-xs text-[#64748B]">
            No unlisted society requests submitted yet.
          </p>
        ) : (
          <div className="space-y-4">
            {requests.map((req) => {
              const edit = getEditValues(req);
              const isPending = req.status === 'pending';
              return (
                <div
                  key={req.requestId}
                  className={`rounded-xl border p-4 space-y-3 ${
                    isPending
                      ? 'border-amber-200 bg-amber-50/40'
                      : req.status === 'approved'
                        ? 'border-emerald-200 bg-emerald-50/30'
                        : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                      <span className="font-bold text-[#0B1D33]">{req.societyName}</span>{' '}
                      <span className="text-[#64748B]">
                        · requested by {req.requestedByName ? `${req.requestedByName} ` : ''}(
                        {req.requestedByEmail})
                      </span>
                    </div>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                        isPending
                          ? 'bg-amber-100 text-amber-900'
                          : req.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>

                  {req.notes && (
                    <p className="rounded-lg bg-white/80 px-3 py-2 text-xs text-[#334155]">
                      <strong>User Message:</strong> {req.notes}
                    </p>
                  )}

                  {isPending ? (
                    <>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                        <input
                          type="text"
                          value={edit.name}
                          onChange={(e) => setEditField(req, 'name', e.target.value)}
                          placeholder="Society Name"
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={edit.area}
                          onChange={(e) => setEditField(req, 'area', e.target.value)}
                          placeholder="Area / Locality"
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={edit.city}
                          onChange={(e) => setEditField(req, 'city', e.target.value)}
                          placeholder="City"
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={edit.pincode}
                          onChange={(e) => setEditField(req, 'pincode', e.target.value)}
                          placeholder="Pincode"
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 font-mono-tabular"
                        />
                        <input
                          type="text"
                          value={edit.state}
                          onChange={(e) => setEditField(req, 'state', e.target.value)}
                          placeholder="State"
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={edit.registrationNo}
                          onChange={(e) => setEditField(req, 'registrationNo', e.target.value)}
                          placeholder="Registration / CHS No."
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                        <input
                          type="text"
                          value={edit.address}
                          onChange={(e) => setEditField(req, 'address', e.target.value)}
                          placeholder="Full Address"
                          className="sm:col-span-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={edit.adminNotes}
                          onChange={(e) => setEditField(req, 'adminNotes', e.target.value)}
                          placeholder="Admin verification remarks (optional)"
                          className="flex-1 min-w-[200px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          disabled={reviewingId === req.requestId}
                          onClick={() => void handleReviewRequest(req, 'approved')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Verify &amp; Add Society
                        </button>
                        <button
                          type="button"
                          disabled={reviewingId === req.requestId}
                          onClick={() => void handleReviewRequest(req, 'rejected')}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-[#64748B]">
                      {req.area ? `${req.area}, ` : ''}
                      {req.city} {req.pincode ? `(${req.pincode})` : ''}
                      {req.adminNotes ? ` · Admin note: ${req.adminNotes}` : ''}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Master Societies Directory (Add, Edit, Update, Filter by Pincode, Delete) */}
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-[#168B8B]" />
            <h3 className="font-display text-base font-bold text-[#0B1D33]">
              Master Societies Directory ({societies.length} records · {pincodeBuckets.length} pincodes)
            </h3>
          </div>
          {selectedPincodeFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedPincodeFilter('all')}
              className="text-xs font-bold text-[#168B8B] underline"
            >
              Clear Pincode Filter ({selectedPincodeFilter})
            </button>
          )}
        </div>

        {/* Manual Add Single Society Form */}
        <form
          onSubmit={handleAddSingleSociety}
          className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3"
        >
          <p className="text-xs font-bold text-[#0B1D33]">Add New Society to Master Directory</p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <input
              type="text"
              required
              placeholder="Society / Organization Name *"
              value={manualForm.name}
              onChange={(e) => setManualForm({ ...manualForm, name: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <input
              type="text"
              placeholder="Area / Locality (e.g. Baner)"
              value={manualForm.area}
              onChange={(e) => setManualForm({ ...manualForm, area: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <input
              type="text"
              required
              placeholder="City (e.g. Pune)"
              value={manualForm.city}
              onChange={(e) => setManualForm({ ...manualForm, city: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <input
              type="text"
              placeholder="Pincode (e.g. 411045)"
              value={manualForm.pincode}
              onChange={(e) => setManualForm({ ...manualForm, pincode: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              placeholder="State (Maharashtra)"
              value={manualForm.state}
              onChange={(e) => setManualForm({ ...manualForm, state: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <select
              value={manualForm.type}
              onChange={(e) =>
                setManualForm({ ...manualForm, type: e.target.value as Organization['type'] })
              }
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            >
              <option value="housing_society">Housing Society</option>
              <option value="apartment_complex">Apartment Complex</option>
              <option value="office">Office / Tech Park</option>
              <option value="parking_operator">Parking Operator</option>
              <option value="fleet_company">Fleet Company</option>
            </select>
            <input
              type="text"
              placeholder="Registration / CHS No. (e.g. PNA/HSG/TC/...)"
              value={manualForm.registrationNo}
              onChange={(e) =>
                setManualForm({ ...manualForm, registrationNo: e.target.value })
              }
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <input
              type="text"
              placeholder="Wings / Blocks (e.g. Block A, Block B)"
              value={manualForm.blocksText}
              onChange={(e) => setManualForm({ ...manualForm, blocksText: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
            />
            <input
              type="text"
              placeholder="Parking Zones (e.g. Visitor Bay, Basement 1)"
              value={manualForm.parkingZonesText}
              onChange={(e) =>
                setManualForm({ ...manualForm, parkingZonesText: e.target.value })
              }
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 sm:col-span-2"
            />
            <input
              type="text"
              placeholder="Full Street Address & Landmark"
              value={manualForm.address}
              onChange={(e) => setManualForm({ ...manualForm, address: e.target.value })}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 sm:col-span-2"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={addingManual}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-4 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {addingManual ? 'Adding...' : 'Add Society'}
            </button>
          </div>
        </form>

        {/* Pincode Quick-Filter Bar */}
        {pincodeBuckets.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              Filter by Pincode ({pincodeBuckets.length} Pune / PCMC Pincodes)
            </p>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-auto">
              <button
                type="button"
                onClick={() => setSelectedPincodeFilter('all')}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  selectedPincodeFilter === 'all'
                    ? 'border-[#0B1D33] bg-[#0B1D33] text-white'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50'
                }`}
              >
                All ({societies.length})
              </button>
              {pincodeBuckets.map((b) => (
                <button
                  key={b.pincode}
                  type="button"
                  onClick={() => {
                    setSelectedPincodeFilter(b.pincode);
                    setManualForm((prev) => ({
                      ...prev,
                      pincode: b.pincode,
                      area: b.label.split('/')[0] || prev.area,
                    }));
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-mono-tabular transition-colors ${
                    selectedPincodeFilter === b.pincode
                      ? 'border-[#168B8B] bg-[#168B8B] font-bold text-white'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#168B8B]/50'
                  }`}
                >
                  {b.pincode}
                  {b.label ? ` · ${b.label}` : ''} ({b.count})
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#94A3B8]" />
          <input
            type="text"
            placeholder="Search master directory by society name, area, city, pincode, CHS reg no, or address..."
            value={dirSearch}
            onChange={(e) => setDirSearch(e.target.value)}
            className="w-full rounded-xl border border-[#E2E8F0] pl-9 pr-3.5 py-2 text-xs"
          />
        </div>

        <div className="max-h-[460px] overflow-auto rounded-xl border border-[#E2E8F0]">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[#E2E8F0] bg-[#F5F7FA] text-[11px] font-semibold text-[#64748B]">
              <tr>
                <th className="px-4 py-2.5">Society &amp; Address</th>
                <th className="px-4 py-2.5">Area</th>
                <th className="px-4 py-2.5">City / State</th>
                <th className="px-4 py-2.5">Pincode</th>
                <th className="px-4 py-2.5">Wings &amp; Parking</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredSocieties.slice(0, 200).map((s) => (
                <tr key={s.societyId} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-semibold text-[#0B1D33]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{s.name}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                        {s.type.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {s.address && (
                      <div className="mt-0.5 text-[11px] font-normal text-[#64748B] truncate max-w-xs">
                        {s.address}
                      </div>
                    )}
                    {s.registrationNo && (
                      <div className="mt-0.5 font-mono-tabular text-[10px] font-normal text-[#168B8B]">
                        Reg: {s.registrationNo}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-[#475569]">{s.area || '—'}</td>
                  <td className="px-4 py-2.5 text-[#475569]">
                    {s.city}
                    {s.state ? `, ${s.state}` : ''}
                  </td>
                  <td className="px-4 py-2.5 font-mono-tabular font-semibold text-[#0B1D33]">
                    {s.pincode || '—'}
                  </td>
                  <td className="px-4 py-2.5 text-[11px] text-[#64748B]">
                    <div>
                      {Array.isArray(s.blocks) && s.blocks.length > 0
                        ? `Wings: ${s.blocks.slice(0, 3).join(', ')}${s.blocks.length > 3 ? ` +${s.blocks.length - 3}` : ''}`
                        : 'Wings: —'}
                    </div>
                    <div>
                      {Array.isArray(s.parkingZones) && s.parkingZones.length > 0
                        ? `Parking: ${s.parkingZones.slice(0, 2).join(', ')}${s.parkingZones.length > 2 ? ` +${s.parkingZones.length - 2}` : ''}`
                        : 'Parking: —'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                        s.status === 'inactive'
                          ? 'bg-slate-200 text-slate-700'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {s.status || 'active'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(s)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1D33] hover:bg-slate-50"
                      >
                        <Pencil className="h-3 w-3 text-[#168B8B]" />
                        Edit
                      </button>
                      {confirmDeleteId === s.societyId ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleDeleteSociety(s.societyId)}
                            className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2 py-1 text-[11px] font-semibold text-[#64748B] hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(s.societyId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!loadingDirectory && filteredSocieties.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-xs text-[#64748B]">
                    No societies match your filter. Click “Sync Pune Master Data” or upload a .xls/.xlsx/.csv list above.
                  </td>
                </tr>
              )}
              {loadingDirectory && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-xs text-[#64748B]">
                    Loading societies master directory...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {filteredSocieties.length > 200 && (
          <p className="text-[11px] text-[#64748B]">
            Showing first 200 of {filteredSocieties.length} matching societies. Use the pincode chips or search box above to narrow down.
          </p>
        )}
      </div>

      {/* Centered Landscape Edit / Update Master Society Modal */}
      {editingSociety && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => {
            if (!savingEdit) setEditingSociety(null);
          }}
        >
          <div
            className="flex max-h-[calc(100vh-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E2E8F0] px-6 py-4">
              <div>
                <h4 className="font-display text-base font-bold text-[#0B1D33]">
                  Edit Master Society Record
                </h4>
                <p className="font-mono-tabular text-[11px] text-[#64748B]">
                  ID: {editingSociety.societyId}
                </p>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingSociety(null)}
                aria-label="Close edit society modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E8F0] text-[#64748B] hover:bg-slate-50 hover:text-[#0B1D33]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveSocietyEdit}
              className="overflow-y-auto px-6 py-5 space-y-4 text-xs"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-[#0B1D33]">
                    Society / Organization Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={editingSociety.name}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, name: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">
                    Organization Type
                  </label>
                  <select
                    value={editingSociety.type}
                    onChange={(e) =>
                      setEditingSociety({
                        ...editingSociety,
                        type: e.target.value as Organization['type'],
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  >
                    <option value="housing_society">Housing Society</option>
                    <option value="apartment_complex">Apartment Complex</option>
                    <option value="office">Office / Tech Park</option>
                    <option value="parking_operator">Parking Operator</option>
                    <option value="fleet_company">Fleet Company</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-[#0B1D33]">Area / Locality</label>
                  <input
                    type="text"
                    value={editingSociety.area}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, area: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">City *</label>
                  <input
                    type="text"
                    required
                    value={editingSociety.city}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, city: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Pincode</label>
                  <input
                    type="text"
                    value={editingSociety.pincode}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, pincode: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-[#0B1D33]">State</label>
                  <input
                    type="text"
                    value={editingSociety.state}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, state: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-[#0B1D33]">
                    Full Street Address &amp; Landmark
                  </label>
                  <input
                    type="text"
                    value={editingSociety.address}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, address: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-[#0B1D33]">
                    Registration / CHS No.
                  </label>
                  <input
                    type="text"
                    value={editingSociety.registrationNo}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, registrationNo: e.target.value })
                    }
                    placeholder="e.g. PNA/HSG/TC/12045"
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">
                    Wings / Blocks (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={editingSociety.blocksText}
                    onChange={(e) =>
                      setEditingSociety({ ...editingSociety, blocksText: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">
                    Parking Zones (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={editingSociety.parkingZonesText}
                    onChange={(e) =>
                      setEditingSociety({
                        ...editingSociety,
                        parkingZonesText: e.target.value,
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Directory Status</label>
                  <select
                    value={editingSociety.status}
                    onChange={(e) =>
                      setEditingSociety({
                        ...editingSociety,
                        status: e.target.value === 'inactive' ? 'inactive' : 'active',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-xs"
                  >
                    <option value="active">Active (Visible in Autocomplete)</option>
                    <option value="inactive">Inactive (Hidden from Users)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#E2E8F0] pt-4">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingSociety(null)}
                  className="rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-semibold text-[#64748B] hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {savingEdit ? 'Saving Changes...' : 'Save Master Record'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
