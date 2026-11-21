import React, { useCallback, useEffect, useState } from 'react';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  Building2,
  Shield,
  Upload,
  Plus,
  Users,
  Car,
  AlertTriangle,
  Mail,
  MapPin,
  Search,
  CheckCircle2,
  Send,
  Pencil,
  X,
  Clock,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import { FULLSTACK_APP_ORIGIN, isJsonResponse } from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import {
  filterSocietiesLocal,
  listActiveSocietiesDirect,
  submitSocietyRequestDirect,
} from '../../services/societyDirectory.ts';
import type {
  AlertRecord,
  Organization,
  OrganizationMember,
  SocietyDirectoryEntry,
  SocietyRequestRecord,
  Vehicle,
} from '../../types/index.ts';

interface OrgFormState {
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
}

const EMPTY_ORG_FORM: OrgFormState = {
  societyId: '',
  name: '',
  type: 'housing_society',
  area: '',
  city: '',
  state: '',
  pincode: '',
  address: '',
  registrationNo: '',
  blocksText: 'Block A, Block B',
  parkingZonesText: 'Visitor Bay, Basement 1',
};

export function OrganizationDashboardPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const societyDirEnabled = isEnabled('societyDirectoryAutocomplete');
  const guardPortalEnabled = isEnabled('guardIncidentPortal');
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [activeOrg, setActiveOrg] = useState<Organization | null>(null);
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [tab, setTab] = useState<'overview' | 'vehicles' | 'members' | 'guard'>('overview');

  useEffect(() => {
    if (!guardPortalEnabled && tab === 'guard') {
      setTab('overview');
    }
  }, [guardPortalEnabled, tab]);

  // Show Register / Search Society form even if user already has an org
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);

  const [newOrg, setNewOrg] = useState<OrgFormState>(EMPTY_ORG_FORM);
  const [selectedSociety, setSelectedSociety] = useState<SocietyDirectoryEntry | null>(null);

  // Society directory autocomplete state
  const [suggestions, setSuggestions] = useState<SocietyDirectoryEntry[]>([]);
  const [totalDirectoryCount, setTotalDirectoryCount] = useState<number | null>(null);
  const [searchingDirectory, setSearchingDirectory] = useState(false);
  const [fallbackDirectoryCache, setFallbackDirectoryCache] = useState<
    SocietyDirectoryEntry[] | null
  >(null);

  // Unlisted society request to Administrator
  const [showRequestPanel, setShowRequestPanel] = useState(false);
  const [requestNotes, setRequestNotes] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [myRequests, setMyRequests] = useState<SocietyRequestRecord[]>([]);

  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<OrganizationMember['role']>('security_guard');
  const [csvText, setCsvText] = useState(
    'Tata,Nexon,MH12AB1001,car,A-101\nHonda,Activa,MH12CD2002,scooter,B-204'
  );
  const [guardVehicleId, setGuardVehicleId] = useState('');
  const [guardIssue, setGuardIssue] = useState('Wrong Parking');
  const [guardNote, setGuardNote] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'organizations'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Organization);
        setOrgs(list);
        setActiveOrg((prev) => {
          if (!prev) return list[0] || null;
          return list.find((o) => o.organizationId === prev.organizationId) || list[0] || null;
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'organizations')
    );
    return () => unsub();
  }, [firebaseUser]);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'societyRequests'),
        where('requestedByUid', '==', firebaseUser.uid)
      ),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as SocietyRequestRecord);
        setMyRequests(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'societyRequests')
    );
    return () => unsub();
  }, [firebaseUser]);

  useEffect(() => {
    if (!activeOrg) return;
    const u1 = onSnapshot(
      query(
        collection(db, 'organizationMembers'),
        where('organizationId', '==', activeOrg.organizationId)
      ),
      (snap) => setMembers(snap.docs.map((d) => d.data() as OrganizationMember)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'organizationMembers')
    );
    const u2 = onSnapshot(
      query(
        collection(db, 'vehicles'),
        where('organizationId', '==', activeOrg.organizationId)
      ),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Vehicle);
        setVehicles(list);
        if (list.length > 0 && !guardVehicleId) setGuardVehicleId(list[0].vehicleId);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
    );
    const u3 = onSnapshot(
      query(
        collection(db, 'alerts'),
        where('organizationId', '==', activeOrg.organizationId)
      ),
      (snap) => setAlerts(snap.docs.map((d) => d.data() as AlertRecord)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'alerts')
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [activeOrg?.organizationId]);

  const runSocietySearch = useCallback(
    async (form: OrgFormState) => {
      if (!firebaseUser) return;
      const nameQ = form.name.trim();
      const areaQ = form.area.trim();
      const cityQ = form.city.trim();
      const pinQ = form.pincode.trim();

      const hasSearchInput =
        nameQ.length >= 1 ||
        areaQ.length >= 1 ||
        cityQ.length >= 1 ||
        pinQ.length >= 1;

      if (!hasSearchInput) {
        setSuggestions([]);
        return;
      }

      setSearchingDirectory(true);
      try {
        const idToken = await getIdToken();
        if (idToken) {
          try {
            const params = new URLSearchParams();
            if (nameQ) params.set('name', nameQ);
            if (areaQ) params.set('area', areaQ);
            if (cityQ) params.set('city', cityQ);
            if (pinQ) params.set('pincode', pinQ);
            params.set('limit', '12');

            const res = await apiFetch(`/api/societies/search?${params.toString()}`, {
              headers: { Authorization: `Bearer ${idToken}` },
            });
            if (isJsonResponse(res) && res.ok) {
              const data = await parseJsonResponse<{
                societies?: SocietyDirectoryEntry[];
                totalCount?: number;
              }>(res);
              setSuggestions(data.societies || []);
              if (typeof data.totalCount === 'number') {
                setTotalDirectoryCount(data.totalCount);
              }
              return;
            }
          } catch {
            // Fall back to direct Firestore cache on static hosting
          }
        }

        let dir = fallbackDirectoryCache;
        if (!dir) {
          dir = await listActiveSocietiesDirect();
          setFallbackDirectoryCache(dir);
        }
        setTotalDirectoryCount(dir.length);
        setSuggestions(
          filterSocietiesLocal(
            dir,
            {
              name: nameQ,
              area: areaQ,
              city: cityQ,
              pincode: pinQ,
            },
            12
          )
        );
      } finally {
        setSearchingDirectory(false);
      }
    },
    [fallbackDirectoryCache, firebaseUser, getIdToken]
  );

  const isFormVisible = !activeOrg || showCreateForm || editingDetails;

  useEffect(() => {
    if (!isFormVisible || !societyDirEnabled) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      void runSocietySearch(newOrg);
    }, 180);
    return () => clearTimeout(timer);
  }, [
    isFormVisible,
    societyDirEnabled,
    newOrg.name,
    newOrg.area,
    newOrg.city,
    newOrg.pincode,
    runSocietySearch,
  ]);

  const handleSelectSuggestion = (soc: SocietyDirectoryEntry) => {
    setSelectedSociety(soc);
    setNewOrg((prev) => ({
      ...prev,
      societyId: soc.societyId,
      name: soc.name,
      type: soc.type || prev.type,
      area: soc.area || '',
      city: soc.city || 'Pune',
      state: soc.state || 'Maharashtra',
      pincode: soc.pincode || '',
      address:
        soc.address || [soc.area, soc.city, soc.state, soc.pincode].filter(Boolean).join(', '),
      registrationNo: soc.registrationNo || prev.registrationNo,
      blocksText:
        Array.isArray(soc.blocks) && soc.blocks.length > 0
          ? soc.blocks.join(', ')
          : prev.blocksText,
      parkingZonesText:
        Array.isArray(soc.parkingZones) && soc.parkingZones.length > 0
          ? soc.parkingZones.join(', ')
          : prev.parkingZonesText,
    }));
    setSuggestions([]);
    setShowRequestPanel(false);
  };

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !newOrg.name.trim()) return;
    setErrorMsg('');
    setStatusMsg('');

    const blocks = newOrg.blocksText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);
    const parkingZones = newOrg.parkingZonesText
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);

    try {
      if (editingDetails && activeOrg) {
        await updateDoc(doc(db, 'organizations', activeOrg.organizationId), {
          ...(newOrg.societyId ? { societyId: newOrg.societyId } : {}),
          name: newOrg.name.trim(),
          type: newOrg.type,
          area: newOrg.area.trim(),
          city: newOrg.city.trim(),
          state: newOrg.state.trim(),
          pincode: newOrg.pincode.trim(),
          address:
            newOrg.address.trim() ||
            [newOrg.area, newOrg.city, newOrg.state, newOrg.pincode].filter(Boolean).join(', '),
          registrationNo: newOrg.registrationNo.trim(),
          blocks,
          parkingZones,
          updatedAt: serverTimestamp(),
        });
        setEditingDetails(false);
        setStatusMsg(`Updated society & location details for "${newOrg.name.trim()}".`);
        return;
      }

      const organizationId = `org_${Date.now().toString(36)}`;
      const orgPayload: Organization = {
        organizationId,
        ownerId: firebaseUser.uid,
        ...(newOrg.societyId ? { societyId: newOrg.societyId } : {}),
        name: newOrg.name.trim(),
        type: newOrg.type,
        area: newOrg.area.trim(),
        city: newOrg.city.trim(),
        state: newOrg.state.trim(),
        pincode: newOrg.pincode.trim(),
        address:
          newOrg.address.trim() ||
          [newOrg.area, newOrg.city, newOrg.state, newOrg.pincode].filter(Boolean).join(', '),
        registrationNo: newOrg.registrationNo.trim(),
        blocks,
        parkingZones,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'organizations', organizationId), orgPayload);
      const memId = `${organizationId}_${firebaseUser.uid}`;
      await setDoc(doc(db, 'organizationMembers', memId), {
        membershipId: memId,
        organizationId,
        userId: firebaseUser.uid,
        email: firebaseUser.email || '',
        fullName: firebaseUser.displayName || 'Org Admin',
        role: 'org_admin',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setActiveOrg(orgPayload);
      setNewOrg(EMPTY_ORG_FORM);
      setSelectedSociety(null);
      setShowCreateForm(false);
      setStatusMsg(`Registered organization "${orgPayload.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save organization.');
    }
  };

  const handleSubmitSocietyRequest = async () => {
    if (!firebaseUser) return;
    if (!newOrg.name.trim() || newOrg.name.trim().length < 2) {
      setErrorMsg('Please enter the Society / Organization Name before sending to Admin.');
      return;
    }
    if (!newOrg.city.trim()) {
      setErrorMsg('Please enter the City before sending to Admin.');
      return;
    }

    setSubmittingRequest(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const idToken = await getIdToken();
      let handled = false;
      if (idToken) {
        try {
          const res = await apiFetch('/api/societies/request', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              societyName: newOrg.name.trim(),
              area: newOrg.area.trim(),
              city: newOrg.city.trim(),
              state: newOrg.state.trim(),
              pincode: newOrg.pincode.trim(),
              address: newOrg.address.trim(),
              organizationType: newOrg.type,
              registrationNo: newOrg.registrationNo.trim(),
              notes: requestNotes.trim(),
            }),
          });
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{
              error?: string;
              message?: string;
              emailResult?: { status?: string; detail?: string };
            }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to send request to Administrator');
            setStatusMsg(
              `${data.message || 'Society request submitted.'} ${data.emailResult?.detail ? `(${data.emailResult.detail})` : ''}`
            );
            handled = true;
          }
        } catch (err) {
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }

      if (!handled) {
        await submitSocietyRequestDirect({
          requestedByUid: firebaseUser.uid,
          requestedByEmail: firebaseUser.email || '',
          requestedByName: firebaseUser.displayName || '',
          societyName: newOrg.name.trim(),
          area: newOrg.area.trim(),
          city: newOrg.city.trim(),
          state: newOrg.state.trim(),
          pincode: newOrg.pincode.trim(),
          address: newOrg.address.trim(),
          organizationType: newOrg.type,
          registrationNo: newOrg.registrationNo.trim(),
          notes: requestNotes.trim(),
        });
        setStatusMsg(
          `Sent "${newOrg.name.trim()}" to the Administrator for verification and addition to the directory.`
        );
      }

      setRequestNotes('');
      setShowRequestPanel(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to send society details to Administrator.'
      );
    } finally {
      setSubmittingRequest(false);
    }
  };

  const dispatchOrgInviteEmail = async (params: {
    recipientEmail: string;
    orgName: string;
    roleValue: string;
    membershipId: string;
  }) => {
    const idToken = await getIdToken();
    if (!idToken) return `Invited ${params.recipientEmail} (sign in again to dispatch email).`;
    try {
      const res = await apiFetch('/api/invitations/send-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          recipientEmail: params.recipientEmail,
          inviteType: 'organization',
          entityName: params.orgName,
          roleLabel: params.roleValue.replace(/_/g, ' '),
          membershipId: params.membershipId,
        }),
      });
      if (!isJsonResponse(res)) {
        return `Saved invite for ${params.recipientEmail}. Automated email dispatch requires ${FULLSTACK_APP_ORIGIN}/organization/dashboard.`;
      }
      const data = await parseJsonResponse<{
        error?: string;
        emailResult?: { detail?: string };
      }>(res);
      if (!res.ok) {
        return `Saved invite for ${params.recipientEmail}, but email delivery failed: ${data.error || data.emailResult?.detail || 'SMTP error'}`;
      }
      return data.emailResult?.detail || `Invitation email sent to ${params.recipientEmail}.`;
    } catch (err) {
      return `Saved invite for ${params.recipientEmail}, but email failed: ${err instanceof Error ? err.message : 'Network error'}`;
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !memberEmail.trim()) return;
    const cleanEmail = memberEmail.trim().toLowerCase();
    const membershipId = `${activeOrg.organizationId}_${cleanEmail.replace(/[^a-z0-9]/g, '_')}`;
    const memRef = doc(db, 'organizationMembers', membershipId);
    const existingSnap = await getDoc(memRef);
    if (!existingSnap.exists()) {
      await setDoc(memRef, {
        membershipId,
        organizationId: activeOrg.organizationId,
        email: cleanEmail,
        role: memberRole,
        status: 'invited',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(memRef, {
        role: memberRole,
        status: 'invited',
        updatedAt: serverTimestamp(),
      });
    }
    setMemberEmail('');
    const msg = await dispatchOrgInviteEmail({
      recipientEmail: cleanEmail,
      orgName: activeOrg.name,
      roleValue: memberRole,
      membershipId,
    });
    setStatusMsg(msg);
  };

  const handleBulkCsvImport = async () => {
    if (!activeOrg || !firebaseUser) return;
    const lines = csvText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    let imported = 0;
    for (const line of lines) {
      const [brand, model, reg, vType, slot] = line.split(',').map((s) => s.trim());
      if (!brand || !model || !reg) continue;
      const vehicleId = `veh_${Date.now().toString(36)}_${imported}`;
      await setDoc(doc(db, 'vehicles', vehicleId), {
        vehicleId,
        ownerId: firebaseUser.uid,
        organizationId: activeOrg.organizationId,
        vehicleType: ['car', 'bike', 'scooter', 'ev', 'commercial'].includes(vType)
          ? vType
          : 'car',
        brand,
        model,
        registrationNumber: reg.toUpperCase(),
        parkingSlot: slot || '',
        parkingLocation: activeOrg.name,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      imported++;
    }
    setStatusMsg(`Imported ${imported} vehicle(s) into ${activeOrg.name}.`);
  };

  const handleGuardIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !guardVehicleId || !firebaseUser) return;
    const targetVeh = vehicles.find((v) => v.vehicleId === guardVehicleId);
    if (!targetVeh) return;
    const alertId = `alt_${Date.now().toString(36)}`;
    await setDoc(doc(db, 'alerts', alertId), {
      alertId,
      tagId: `guard_report_${targetVeh.vehicleId}`,
      vehicleId: targetVeh.vehicleId,
      ownerId: targetVeh.ownerId,
      organizationId: activeOrg.organizationId,
      vehicleLabel: `${targetVeh.brand} ${targetVeh.model}`,
      issueCategory: guardIssue,
      message: guardNote || `Reported by ${activeOrg.name} Security Gate`,
      parkingSlot: targetVeh.parkingSlot || '',
      urgency: guardIssue === 'Emergency' ? 'emergency' : 'high',
      visitorReference: 'SECURITY-GATE',
      status: 'new',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setGuardNote('');
    setStatusMsg('Security incident logged and owner notified.');
  };

  const openEditDetails = () => {
    if (!activeOrg) return;
    setSelectedSociety(null);
    setNewOrg({
      societyId: activeOrg.societyId || '',
      name: activeOrg.name || '',
      type: activeOrg.type || 'housing_society',
      area: activeOrg.area || '',
      city: activeOrg.city || 'Pune',
      state: activeOrg.state || 'Maharashtra',
      pincode: activeOrg.pincode || '',
      address: activeOrg.address || '',
      registrationNo: activeOrg.registrationNo || '',
      blocksText: (activeOrg.blocks || []).join(', ') || 'Block A, Block B',
      parkingZonesText: (activeOrg.parkingZones || []).join(', ') || 'Visitor Bay, Basement 1',
    });
    setEditingDetails(true);
    setShowCreateForm(false);
  };

  const openNewOrgForm = () => {
    setSelectedSociety(null);
    setNewOrg(EMPTY_ORG_FORM);
    setEditingDetails(false);
    setShowCreateForm(true);
  };

  const hasTypedQuery =
    newOrg.name.trim().length >= 2 ||
    newOrg.area.trim().length >= 2 ||
    newOrg.pincode.trim().length >= 3;

  const renderSocietyForm = () => (
    <div className="space-y-6">
      <form
        onSubmit={handleSaveOrg}
        className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-[#168B8B]" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                {editingDetails
                  ? 'Update Society & Organization Details'
                  : 'Register Housing Society, Office, or Fleet'}
              </h2>
              <p className="text-xs text-[#64748B]">
                Start typing Society Name, Area / Locality, City, or Pincode to see matching listed societies.
              </p>
            </div>
          </div>

          {(showCreateForm || editingDetails) && activeOrg && (
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setEditingDetails(false);
                setSuggestions([]);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-semibold text-[#64748B] hover:bg-slate-50"
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </button>
          )}
        </div>

        {selectedSociety && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span>
                Selected from Verified Directory: <strong>{selectedSociety.name}</strong>
                {selectedSociety.area ? ` · ${selectedSociety.area}` : ''}
                {selectedSociety.pincode ? ` (${selectedSociety.pincode})` : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedSociety(null);
                setNewOrg((prev) => ({ ...prev, societyId: '' }));
              }}
              className="font-bold text-emerald-800 underline"
            >
              Clear selection
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Society / Organization Name *
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#94A3B8]" />
              <input
                type="text"
                required
                placeholder="Type society name (e.g. Emerald Greens CHS, Magarpatta...)"
                value={newOrg.name}
                onChange={(e) => {
                  setSelectedSociety(null);
                  setNewOrg({ ...newOrg, societyId: '', name: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E2E8F0] pl-9 pr-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Organization Type
            </label>
            <select
              value={newOrg.type}
              onChange={(e) =>
                setNewOrg({ ...newOrg, type: e.target.value as Organization['type'] })
              }
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            >
              <option value="housing_society">Housing Society</option>
              <option value="apartment_complex">Apartment Complex</option>
              <option value="office">Corporate Office / Tech Park</option>
              <option value="parking_operator">Parking Operator</option>
              <option value="fleet_company">Commercial Fleet Company</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Area / Locality
            </label>
            <input
              type="text"
              placeholder="e.g. Baner, Kothrud, Wakad, Hadapsar"
              value={newOrg.area}
              onChange={(e) => {
                setSelectedSociety(null);
                setNewOrg({ ...newOrg, societyId: '', area: e.target.value });
              }}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">City *</label>
            <input
              type="text"
              required
              placeholder="e.g. Pune"
              value={newOrg.city}
              onChange={(e) => {
                setSelectedSociety(null);
                setNewOrg({ ...newOrg, societyId: '', city: e.target.value });
              }}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">Pincode</label>
            <input
              type="text"
              placeholder="e.g. 411045"
              value={newOrg.pincode}
              onChange={(e) => {
                setSelectedSociety(null);
                setNewOrg({ ...newOrg, societyId: '', pincode: e.target.value });
              }}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 font-mono-tabular text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">State</label>
            <input
              type="text"
              placeholder="e.g. Maharashtra"
              value={newOrg.state}
              onChange={(e) => setNewOrg({ ...newOrg, state: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Full Street Address & Landmark
            </label>
            <input
              type="text"
              placeholder="Plot / Survey No, Road, Landmark"
              value={newOrg.address}
              onChange={(e) => setNewOrg({ ...newOrg, address: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Registration / CHS No. (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. PNA/HSG/TC/12045"
              value={newOrg.registrationNo}
              onChange={(e) => setNewOrg({ ...newOrg, registrationNo: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Wings / Blocks (comma-separated)
            </label>
            <input
              type="text"
              placeholder="Block A, Block B, Tower 1"
              value={newOrg.blocksText}
              onChange={(e) => setNewOrg({ ...newOrg, blocksText: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">
              Parking Zones (comma-separated)
            </label>
            <input
              type="text"
              placeholder="Visitor Bay, Basement 1, Stilt"
              value={newOrg.parkingZonesText}
              onChange={(e) => setNewOrg({ ...newOrg, parkingZonesText: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
          </div>
        </div>

        {/* Live Matching Societies Suggestions Box */}
        {societyDirEnabled &&
          (suggestions.length > 0 || searchingDirectory || hasTypedQuery) &&
          !selectedSociety && (
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0B1D33]">
                <MapPin className="h-4 w-4 text-[#168B8B]" />
                <span>
                  {searchingDirectory
                    ? 'Searching Societies Directory...'
                    : suggestions.length > 0
                      ? `Matching Societies Found (${suggestions.length})`
                      : 'No matching society found in directory'}
                </span>
                {typeof totalDirectoryCount === 'number' && (
                  <span className="font-normal text-[#64748B]">
                    · {totalDirectoryCount} verified societies indexed
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowRequestPanel((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#168B8B] hover:underline"
              >
                <Send className="h-3.5 w-3.5" />
                {showRequestPanel
                  ? 'Hide Admin Request Form'
                  : 'Society not listed? Send to Administrator'}
              </button>
            </div>

            {suggestions.length > 0 && (
              <div className="max-h-60 overflow-y-auto divide-y divide-[#E2E8F0] rounded-xl border border-[#E2E8F0] bg-white">
                {suggestions.map((soc) => (
                  <button
                    key={soc.societyId}
                    type="button"
                    onClick={() => handleSelectSuggestion(soc)}
                    className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-teal-50/70"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0B1D33]">{soc.name}</p>
                      <p className="mt-0.5 text-[11px] text-[#475569]">
                        {[soc.area, soc.city, soc.state, soc.pincode].filter(Boolean).join(', ')}
                      </p>
                      {soc.address && (
                        <p className="truncate text-[11px] text-[#64748B]">{soc.address}</p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-[#0B1D33]">
                      Select
                    </span>
                  </button>
                ))}
              </div>
            )}

            {(showRequestPanel || (!searchingDirectory && suggestions.length === 0 && hasTypedQuery)) && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4 space-y-3">
                <div className="text-xs text-[#0B1D33]">
                  <p className="font-bold">
                    Can’t find your society in the list? Send details to Administrator
                  </p>
                  <p className="mt-0.5 text-[#475569]">
                    We will notify the Admin / Super Admin with the details entered above (
                    <strong>{newOrg.name || 'Unnamed Society'}</strong>
                    {newOrg.area ? `, ${newOrg.area}` : ''}
                    {newOrg.city ? `, ${newOrg.city}` : ''}
                    {newOrg.pincode ? ` - ${newOrg.pincode}` : ''}) so they can verify and add it to the official directory.
                  </p>
                </div>
                <textarea
                  rows={2}
                  placeholder="Optional message for Administrator (e.g. landmark, wing count, contact person, society registration details)..."
                  value={requestNotes}
                  onChange={(e) => setRequestNotes(e.target.value)}
                  className="w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  disabled={submittingRequest}
                  onClick={() => void handleSubmitSocietyRequest()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B1D33] px-4 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submittingRequest
                    ? 'Sending to Administrator...'
                    : 'Send Society Details to Administrator'}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E8F0] pt-4">
          {societyDirEnabled ? (
            <button
              type="button"
              onClick={() => setShowRequestPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#168B8B] hover:underline"
            >
              <Send className="h-3.5 w-3.5" />
              Society not listed? Notify Administrator
            </button>
          ) : (
            <span className="text-xs text-[#64748B]">
              Enter your society, office, or fleet details manually.
            </span>
          )}

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
          >
            <Plus className="h-4 w-4" />
            {editingDetails ? 'Save Organization Changes' : 'Create Organization Workspace'}
          </button>
        </div>
      </form>

      {/* Submitted Society Requests Status Tracker */}
      {societyDirEnabled && myRequests.length > 0 && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-[#168B8B]" />
            <h3 className="font-display text-sm font-bold text-[#0B1D33]">
              Your Society Directory Requests ({myRequests.length})
            </h3>
          </div>
          <div className="divide-y divide-[#E2E8F0]">
            {myRequests.map((req) => (
              <div
                key={req.requestId}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div>
                  <p className="font-bold text-[#0B1D33]">
                    {req.societyName}{' '}
                    <span className="font-normal text-[#64748B]">
                      · {[req.area, req.city, req.pincode].filter(Boolean).join(', ')}
                    </span>
                  </p>
                  {req.adminNotes && (
                    <p className="mt-0.5 text-[#475569]">Admin reply: {req.adminNotes}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                      req.status === 'approved'
                        ? 'bg-emerald-100 text-emerald-800'
                        : req.status === 'rejected'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {req.status === 'pending' ? 'Pending Verification' : req.status}
                  </span>
                  {req.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewOrg((prev) => ({
                          ...prev,
                          societyId: req.approvedSocietyId || '',
                          name: req.societyName,
                          type: req.organizationType,
                          area: req.area || '',
                          city: req.city,
                          state: req.state || 'Maharashtra',
                          pincode: req.pincode || '',
                          address: req.address || '',
                          registrationNo: req.registrationNo || '',
                        }));
                        setShowCreateForm(true);
                      }}
                      className="rounded-lg bg-[#FFC900] px-2.5 py-1 text-[11px] font-bold text-[#0B1D33]"
                    >
                      Use Approved Details
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <DashboardLayout
      title={activeOrg ? activeOrg.name : 'Society, Office & Fleet Portal'}
      breadcrumb="Organization / Dashboard"
    >
      <FeatureGate
        flag="organizationPortal"
        title="Society, Office & Fleet Portal"
        description="The Organization & Society workspace is currently turned off by your administrator."
      >
      <div className="space-y-6">
        {statusMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        {/* Quick Top Action Bar for Multi-Society Users */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {activeOrg && !isFormVisible && (
              <button
                type="button"
                onClick={openNewOrgForm}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5 text-[#168B8B]" />
                Register / Search Another Society
              </button>
            )}
          </div>

          {orgs.length > 1 && activeOrg && (
            <select
              value={activeOrg.organizationId}
              onChange={(e) => {
                setShowCreateForm(false);
                setEditingDetails(false);
                setActiveOrg(
                  orgs.find((o) => o.organizationId === e.target.value) || activeOrg
                );
              }}
              className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold"
            >
              {orgs.map((o) => (
                <option key={o.organizationId} value={o.organizationId}>
                  {o.name}
                  {o.pincode ? ` (${o.pincode})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        {isFormVisible ? (
          renderSocietyForm()
        ) : (
          activeOrg && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1">
                  {[
                    { id: 'overview', label: 'Overview', show: true },
                    { id: 'vehicles', label: 'Vehicles & CSV Import', show: true },
                    { id: 'members', label: 'Members & Guards', show: true },
                    { id: 'guard', label: 'Security Guard Portal', show: guardPortalEnabled },
                  ]
                    .filter((tItem) => tItem.show)
                    .map((tItem) => (
                    <button
                      key={tItem.id}
                      type="button"
                      onClick={() => setTab(tItem.id as typeof tab)}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                        tab === tItem.id
                          ? 'bg-white text-[#0B1D33] shadow-sm'
                          : 'text-[#64748B] hover:text-[#0B1D33]'
                      }`}
                    >
                      {tItem.label}
                    </button>
                  ))}
                </div>
              </div>

              {tab === 'overview' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
                      <div className="flex items-center justify-between text-xs text-[#64748B]">
                        <span>Organization Vehicles</span>
                        <Car className="h-4 w-4 text-[#168B8B]" />
                      </div>
                      <p className="mt-2 font-mono-tabular text-3xl font-extrabold text-[#0B1D33]">
                        {vehicles.length}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
                      <div className="flex items-center justify-between text-xs text-[#64748B]">
                        <span>Members &amp; Guards</span>
                        <Users className="h-4 w-4 text-[#168B8B]" />
                      </div>
                      <p className="mt-2 font-mono-tabular text-3xl font-extrabold text-[#0B1D33]">
                        {members.length}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
                      <div className="flex items-center justify-between text-xs text-[#64748B]">
                        <span>Parking Incidents</span>
                        <AlertTriangle className="h-4 w-4 text-[#168B8B]" />
                      </div>
                      <p className="mt-2 font-mono-tabular text-3xl font-extrabold text-[#0B1D33]">
                        {alerts.length}
                      </p>
                    </div>
                  </div>

                  {/* Society / Organization Metadata Summary */}
                  <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Building2 className="h-5 w-5 text-[#168B8B]" />
                        <h3 className="font-display text-base font-bold text-[#0B1D33]">
                          Society &amp; Location Details
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={openEditDetails}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2E8F0] px-3 py-1.5 text-xs font-bold text-[#0B1D33] hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5 text-[#168B8B]" />
                        Edit Society Details
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">Society / Organization</p>
                        <p className="mt-1 font-bold text-[#0B1D33]">{activeOrg.name}</p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">Type</p>
                        <p className="mt-1 font-bold capitalize text-[#0B1D33]">
                          {activeOrg.type.replace(/_/g, ' ')}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">Area / Locality</p>
                        <p className="mt-1 font-bold text-[#0B1D33]">{activeOrg.area || '—'}</p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">City &amp; State</p>
                        <p className="mt-1 font-bold text-[#0B1D33]">
                          {[activeOrg.city, activeOrg.state].filter(Boolean).join(', ') || '—'}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">Pincode</p>
                        <p className="mt-1 font-mono-tabular font-bold text-[#0B1D33]">
                          {activeOrg.pincode || '—'}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3">
                        <p className="text-[#64748B]">Registration / CHS No.</p>
                        <p className="mt-1 font-bold text-[#0B1D33]">
                          {activeOrg.registrationNo || '—'}
                        </p>
                      </div>
                      <div className="rounded-xl bg-[#F8FAFC] p-3 sm:col-span-2 lg:col-span-3">
                        <p className="text-[#64748B]">Address</p>
                        <p className="mt-1 font-semibold text-[#0B1D33]">
                          {activeOrg.address || '—'}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'vehicles' && (
                <div className="space-y-6">
                  <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-3">
                    <div className="flex items-center gap-2">
                      <Upload className="h-4 w-4 text-[#168B8B]" />
                      <h3 className="font-display text-base font-bold text-[#0B1D33]">
                        Bulk CSV Vehicle Onboarding (Brand, Model, RegNo, Type, Slot)
                      </h3>
                    </div>
                    <textarea
                      rows={4}
                      value={csvText}
                      onChange={(e) => setCsvText(e.target.value)}
                      className="w-full rounded-xl border border-[#E2E8F0] p-3 font-mono-tabular text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleBulkCsvImport()}
                      className="rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33]"
                    >
                      Import Vehicles from CSV
                    </button>
                  </div>

                  <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-[#E2E8F0] bg-[#F5F7FA] text-xs font-semibold text-[#64748B]">
                        <tr>
                          <th className="px-5 py-3">Reg Number</th>
                          <th className="px-5 py-3">Vehicle</th>
                          <th className="px-5 py-3">Type</th>
                          <th className="px-5 py-3">Slot</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {vehicles.map((v) => (
                          <tr key={v.vehicleId}>
                            <td className="px-5 py-3 font-mono-tabular text-xs font-bold">
                              {v.registrationNumber}
                            </td>
                            <td className="px-5 py-3 text-xs">
                              {v.brand} {v.model}
                            </td>
                            <td className="px-5 py-3 text-xs capitalize">{v.vehicleType}</td>
                            <td className="px-5 py-3 font-mono-tabular text-xs">
                              {v.parkingSlot || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === 'members' && (
                <div className="space-y-6">
                  <form
                    onSubmit={handleAddMember}
                    className="rounded-2xl border border-[#E2E8F0] bg-white p-6 flex flex-wrap gap-3"
                  >
                    <input
                      type="email"
                      required
                      placeholder="resident.or.guard@email.com"
                      value={memberEmail}
                      onChange={(e) => setMemberEmail(e.target.value)}
                      className="flex-1 min-w-[220px] rounded-xl border border-[#E2E8F0] px-3.5 py-2 text-sm"
                    />
                    <select
                      value={memberRole}
                      onChange={(e) =>
                        setMemberRole(e.target.value as OrganizationMember['role'])
                      }
                      className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    >
                      <option value="security_guard">Security Guard</option>
                      <option value="resident">Verified Resident</option>
                      <option value="employee">Office Employee</option>
                      <option value="fleet_manager">Fleet Manager</option>
                      <option value="org_admin">Organization Admin</option>
                    </select>
                    <button
                      type="submit"
                      className="rounded-xl bg-[#0B1D33] px-5 py-2 text-xs font-bold text-white"
                    >
                      Invite Member
                    </button>
                  </form>

                  <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 divide-y divide-[#E2E8F0]">
                    {members.map((m) => (
                      <div
                        key={m.membershipId}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                      >
                        <div>
                          <p className="font-semibold text-[#0B1D33]">{m.email}</p>
                          <p className="text-xs text-[#64748B] capitalize">
                            {m.role.replace(/_/g, ' ')} · {m.status}
                          </p>
                        </div>
                        {m.status === 'invited' && (
                          <button
                            type="button"
                            onClick={async () => {
                              const msg = await dispatchOrgInviteEmail({
                                recipientEmail: m.email,
                                orgName: activeOrg.name,
                                roleValue: m.role,
                                membershipId: m.membershipId,
                              });
                              setStatusMsg(msg);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs font-semibold text-[#168B8B] hover:bg-teal-50"
                          >
                            <Mail className="h-3.5 w-3.5" />
                            Resend Email
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'guard' && guardPortalEnabled && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <form
                    onSubmit={handleGuardIncident}
                    className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4"
                  >
                    <div className="flex items-center gap-2">
                      <Shield className="h-5 w-5 text-[#168B8B]" />
                      <h3 className="font-display text-base font-bold text-[#0B1D33]">
                        Security Guard Incident Dispatch
                      </h3>
                    </div>
                    <p className="text-xs text-[#64748B]">
                      Notify a vehicle owner privately without exposing resident mobile numbers at
                      the gate.
                    </p>
                    <select
                      required
                      value={guardVehicleId}
                      onChange={(e) => setGuardVehicleId(e.target.value)}
                      className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    >
                      {vehicles.map((v) => (
                        <option key={v.vehicleId} value={v.vehicleId}>
                          {v.registrationNumber} — {v.brand} {v.model} (
                          {v.parkingSlot || 'No slot'})
                        </option>
                      ))}
                    </select>
                    <select
                      value={guardIssue}
                      onChange={(e) => setGuardIssue(e.target.value)}
                      className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    >
                      <option value="Wrong Parking">Wrong Parking</option>
                      <option value="Gate / Driveway Blocked">Gate / Driveway Blocked</option>
                      <option value="Parking Slot Issue">Parking Slot Issue</option>
                      <option value="Headlights Left On">Headlights Left On</option>
                      <option value="Emergency">Emergency</option>
                    </select>
                    <textarea
                      rows={3}
                      placeholder="Gate or security remarks..."
                      value={guardNote}
                      onChange={(e) => setGuardNote(e.target.value)}
                      className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      disabled={!guardVehicleId}
                      className="rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33]"
                    >
                      Send Guard Alert
                    </button>
                  </form>

                  <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
                    <h3 className="font-display text-base font-bold text-[#0B1D33]">
                      Recent Society / Fleet Incidents ({alerts.length})
                    </h3>
                    <div className="mt-4 divide-y divide-[#E2E8F0]">
                      {alerts.map((a) => (
                        <div key={a.alertId} className="py-3 text-xs">
                          <p className="font-bold text-[#0B1D33]">
                            {a.issueCategory} · {a.vehicleLabel}
                          </p>
                          <p className="mt-0.5 text-[#64748B]">{a.message}</p>
                        </div>
                      ))}
                      {alerts.length === 0 && (
                        <p className="py-4 text-xs text-[#64748B]">No incidents logged yet.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )
        )}
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}
