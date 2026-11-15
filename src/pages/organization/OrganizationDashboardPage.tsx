import React, { useEffect, useState } from 'react';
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
import { Building2, Shield, Upload, Plus, Users, Car, AlertTriangle, Mail } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import { FULLSTACK_APP_ORIGIN, isJsonResponse } from '../../services/tagFallback.ts';
import type {
  AlertRecord,
  Organization,
  OrganizationMember,
  Vehicle,
} from '../../types/index.ts';

export function OrganizationDashboardPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [activeOrg, setActiveOrg] = useState<Organization | null>(null);
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [tab, setTab] = useState<'overview' | 'vehicles' | 'members' | 'guard'>('overview');

  const [newOrg, setNewOrg] = useState({
    name: '',
    type: 'housing_society' as Organization['type'],
    address: '',
  });
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<OrganizationMember['role']>('security_guard');
  const [csvText, setCsvText] = useState(
    'Tata,Nexon,MH12AB1001,car,A-101\nHonda,Activa,MH12CD2002,scooter,B-204'
  );
  const [guardVehicleId, setGuardVehicleId] = useState('');
  const [guardIssue, setGuardIssue] = useState('Wrong Parking');
  const [guardNote, setGuardNote] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'organizations'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Organization);
        setOrgs(list);
        if (!activeOrg && list.length > 0) setActiveOrg(list[0]);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'organizations')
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
      (snap) => setMembers(snap.docs.map((d) => d.data() as OrganizationMember))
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
      }
    );
    const u3 = onSnapshot(
      query(
        collection(db, 'alerts'),
        where('organizationId', '==', activeOrg.organizationId)
      ),
      (snap) => setAlerts(snap.docs.map((d) => d.data() as AlertRecord))
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [activeOrg?.organizationId]);

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !newOrg.name.trim()) return;
    const organizationId = `org_${Date.now().toString(36)}`;
    const orgPayload: Organization = {
      organizationId,
      ownerId: firebaseUser.uid,
      name: newOrg.name.trim(),
      type: newOrg.type,
      address: newOrg.address.trim(),
      blocks: ['Block A', 'Block B'],
      parkingZones: ['Visitor Bay', 'Basement 1'],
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
    setNewOrg({ name: '', type: 'housing_society', address: '' });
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
      const res = await fetch('/api/invitations/send-email', {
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
      const data = (await res.json()) as {
        error?: string;
        emailResult?: { detail?: string };
      };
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

  return (
    <DashboardLayout
      title={activeOrg ? activeOrg.name : 'Society, Office & Fleet Portal'}
      breadcrumb="Organization / Dashboard"
    >
      <div className="space-y-6">
        {statusMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
            {statusMsg}
          </div>
        )}

        {!activeOrg ? (
          <form
            onSubmit={handleCreateOrg}
            className="max-w-xl rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-[#168B8B]" />
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                Register Housing Society, Office, or Fleet
              </h2>
            </div>
            <input
              type="text"
              required
              placeholder="Organization Name (e.g. Emerald Greens CHS)"
              value={newOrg.name}
              onChange={(e) => setNewOrg({ ...newOrg, name: e.target.value })}
              className="w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
            <select
              value={newOrg.type}
              onChange={(e) =>
                setNewOrg({ ...newOrg, type: e.target.value as Organization['type'] })
              }
              className="w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            >
              <option value="housing_society">Housing Society</option>
              <option value="apartment_complex">Apartment Complex</option>
              <option value="office">Corporate Office / Tech Park</option>
              <option value="parking_operator">Parking Operator</option>
              <option value="fleet_company">Commercial Fleet Company</option>
            </select>
            <input
              type="text"
              placeholder="City & Address"
              value={newOrg.address}
              onChange={(e) => setNewOrg({ ...newOrg, address: e.target.value })}
              className="w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
            >
              <Plus className="h-4 w-4" />
              Create Organization
            </button>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1">
                {[
                  { id: 'overview', label: 'Overview' },
                  { id: 'vehicles', label: 'Vehicles & CSV Import' },
                  { id: 'members', label: 'Members & Guards' },
                  { id: 'guard', label: 'Security Guard Portal' },
                ].map((tItem) => (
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
              {orgs.length > 1 && (
                <select
                  value={activeOrg.organizationId}
                  onChange={(e) =>
                    setActiveOrg(
                      orgs.find((o) => o.organizationId === e.target.value) || activeOrg
                    )
                  }
                  className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold"
                >
                  {orgs.map((o) => (
                    <option key={o.organizationId} value={o.organizationId}>
                      {o.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {tab === 'overview' && (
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
                    <span>Members & Guards</span>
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
                    <div key={m.membershipId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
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

            {tab === 'guard' && (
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
                    Notify a vehicle owner privately without exposing resident mobile numbers at the gate.
                  </p>
                  <select
                    required
                    value={guardVehicleId}
                    onChange={(e) => setGuardVehicleId(e.target.value)}
                    className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    {vehicles.map((v) => (
                      <option key={v.vehicleId} value={v.vehicleId}>
                        {v.registrationNumber} — {v.brand} {v.model} ({v.parkingSlot || 'No slot'})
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
        )}
      </div>
    </DashboardLayout>
  );
}
