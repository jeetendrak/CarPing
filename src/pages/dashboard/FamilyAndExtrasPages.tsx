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
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  Users,
  PhoneCall,
  FileText,
  ShoppingBag,
  Settings,
  Trash2,
  Plus,
  Mail,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { useNotifications } from '../../contexts/NotificationContext.tsx';
import { useLanguage } from '../../contexts/LanguageContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import { FULLSTACK_APP_ORIGIN, isJsonResponse } from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import type {
  EmergencyContact,
  HouseholdMember,
  LanguageCode,
  OrderRecord,
  Vehicle,
  VehicleDocument,
} from '../../types/index.ts';

export function FamilyPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [invitedToMe, setInvitedToMe] = useState<HouseholdMember[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'co_manager' | 'alert_responder' | 'alert_viewer'>('alert_responder');
  const [sending, setSending] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [inviteFeedback, setInviteFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!firebaseUser) return;
    const u1 = onSnapshot(
      query(collection(db, 'householdMembers'), where('primaryOwnerId', '==', firebaseUser.uid)),
      (snap) => setMembers(snap.docs.map((d) => d.data() as HouseholdMember)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'householdMembers')
    );
    const u2 = firebaseUser.email
      ? onSnapshot(
          query(
            collection(db, 'householdMembers'),
            where('memberEmail', '==', firebaseUser.email.toLowerCase())
          ),
          (snap) => setInvitedToMe(snap.docs.map((d) => d.data() as HouseholdMember)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'householdMembers')
        )
      : () => {};
    return () => {
      u1();
      u2();
    };
  }, [firebaseUser]);

  const dispatchInviteEmail = async (params: {
    recipientEmail: string;
    householdName: string;
    roleValue: string;
    membershipId: string;
  }) => {
    const idToken = await getIdToken();
    if (!idToken) {
      return {
        type: 'warning' as const,
        text: `Invitation saved in Firestore for ${params.recipientEmail}, but your session token expired before sending email.`,
      };
    }

    try {
      const res = await apiFetch('/api/invitations/send-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          recipientEmail: params.recipientEmail,
          inviteType: 'household',
          entityName: params.householdName,
          roleLabel: params.roleValue.replace(/_/g, ' '),
          membershipId: params.membershipId,
        }),
      });

      if (!isJsonResponse(res)) {
        return {
          type: 'warning' as const,
          text: `Invitation saved for ${params.recipientEmail}, but automated email sending requires the full-stack backend server (${FULLSTACK_APP_ORIGIN}/dashboard/family). The invitee can still sign in and accept directly on the Family page.`,
        };
      }

      const data = await parseJsonResponse<{
        success?: boolean;
        error?: string;
        emailResult?: { status?: string; detail?: string };
      }>(res);

      if (!res.ok) {
        return {
          type: 'error' as const,
          text: `Invitation saved, but email delivery failed: ${data.error || data.emailResult?.detail || 'SMTP error'}.`,
        };
      }

      return {
        type: 'success' as const,
        text:
          data.emailResult?.detail ||
          `Invitation saved and email sent to ${params.recipientEmail}.`,
      };
    } catch (err) {
      return {
        type: 'error' as const,
        text: `Invitation saved, but email request failed: ${err instanceof Error ? err.message : 'Network error'}.`,
      };
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !email.trim()) return;
    setSending(true);
    setInviteFeedback(null);

    const cleanEmail = email.trim().toLowerCase();
    const householdId = `hh_${firebaseUser.uid.slice(0, 12)}`;
    const householdName = `${firebaseUser.displayName || 'Family'} Household`;
    const membershipId = `${householdId}_${cleanEmail.replace(/[^a-z0-9]/g, '_')}`;
    const permissions = {
      viewVehicles: true,
      readAlerts: true,
      replyAlerts: role !== 'alert_viewer',
      downloadQr: role === 'co_manager',
      editVehicles: role === 'co_manager',
    };

    try {
      const hhRef = doc(db, 'households', householdId);
      const hhSnap = await getDoc(hhRef);
      if (!hhSnap.exists()) {
        await setDoc(hhRef, {
          householdId,
          primaryOwnerId: firebaseUser.uid,
          name: householdName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const memRef = doc(db, 'householdMembers', membershipId);
      const memSnap = await getDoc(memRef);
      if (!memSnap.exists()) {
        await setDoc(memRef, {
          membershipId,
          householdId,
          primaryOwnerId: firebaseUser.uid,
          memberEmail: cleanEmail,
          role,
          permissions,
          status: 'invited',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(memRef, {
          role,
          permissions,
          status: 'invited',
          updatedAt: serverTimestamp(),
        });
      }

      const result = await dispatchInviteEmail({
        recipientEmail: cleanEmail,
        householdName,
        roleValue: role,
        membershipId,
      });
      setInviteFeedback(result);
      setEmail('');
    } catch (err) {
      setInviteFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to create invitation.',
      });
    } finally {
      setSending(false);
    }
  };

  const handleResendInvite = async (m: HouseholdMember) => {
    if (!firebaseUser) return;
    setResendingId(m.membershipId);
    setInviteFeedback(null);
    const householdName = `${firebaseUser.displayName || 'Family'} Household`;
    const result = await dispatchInviteEmail({
      recipientEmail: m.memberEmail,
      householdName,
      roleValue: m.role,
      membershipId: m.membershipId,
    });
    setInviteFeedback(result);
    setResendingId(null);
  };

  const acceptInvite = async (m: HouseholdMember) => {
    if (!firebaseUser) return;
    await updateDoc(doc(db, 'householdMembers', m.membershipId), {
      userId: firebaseUser.uid,
      status: 'active',
      updatedAt: serverTimestamp(),
    });
  };

  const revokeMember = async (membershipId: string) => {
    await updateDoc(doc(db, 'householdMembers', membershipId), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  };

  return (
    <DashboardLayout title="Family Vehicle Sharing" breadcrumb="Dashboard / My Family">
      <FeatureGate
        flag="familySharing"
        title="Family Vehicle Sharing"
        description="Household co-manager and family sharing invites are currently disabled by your administrator."
      >
      <div className="space-y-6">
        <form
          onSubmit={handleInvite}
          className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-[#168B8B]" />
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Invite Family Member
            </h2>
          </div>
          <p className="text-xs text-[#64748B]">
            Share access to your household cars, bikes, and scooters without sharing your login credentials. An email invitation is sent automatically.
          </p>
          {inviteFeedback && (
            <div
              className={`rounded-xl border p-3.5 text-xs ${
                inviteFeedback.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : inviteFeedback.type === 'warning'
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {inviteFeedback.text}
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <input
              type="email"
              required
              placeholder="family.member@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="flex-1 min-w-[220px] rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
              className="rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
            >
              <option value="co_manager">Co-Manager (Full Vehicle & Alert Access)</option>
              <option value="alert_responder">Alert Responder (View & Reply)</option>
              <option value="alert_viewer">Alert Viewer (Read Only)</option>
            </select>
            <button
              type="submit"
              disabled={sending}
              className="rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
            >
              {sending ? 'Sending...' : 'Send Invitation'}
            </button>
          </div>
        </form>

        {invitedToMe.length > 0 && (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-3">
            <h3 className="font-display text-sm font-bold text-[#0B1D33]">
              Invitations Sent to You
            </h3>
            {invitedToMe.map((inv) => (
              <div
                key={inv.membershipId}
                className="flex items-center justify-between rounded-xl border border-[#E2E8F0] p-3 text-sm"
              >
                <div>
                  <p className="font-semibold">Role: {inv.role.replace(/_/g, ' ')}</p>
                  <p className="text-xs text-[#64748B]">Status: {inv.status}</p>
                </div>
                {inv.status === 'invited' && (
                  <button
                    type="button"
                    onClick={() => void acceptInvite(inv)}
                    className="rounded-lg bg-[#0B1D33] px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Accept Invite
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h3 className="font-display text-base font-bold text-[#0B1D33]">
            Household Members ({members.length})
          </h3>
          {members.length === 0 ? (
            <p className="mt-3 text-xs text-[#64748B]">No family members invited yet.</p>
          ) : (
            <div className="mt-4 divide-y divide-[#E2E8F0]">
              {members.map((m) => (
                <div key={m.membershipId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <p className="font-semibold text-[#0B1D33]">{m.memberEmail}</p>
                    <p className="text-xs text-[#64748B] capitalize">
                      {m.role.replace(/_/g, ' ')} · {m.status}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {m.status === 'invited' && (
                      <button
                        type="button"
                        disabled={resendingId === m.membershipId}
                        onClick={() => void handleResendInvite(m)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs font-semibold text-[#168B8B] hover:bg-teal-50 disabled:opacity-50"
                      >
                        <Mail className="h-3.5 w-3.5" />
                        {resendingId === m.membershipId ? 'Sending...' : 'Resend Email'}
                      </button>
                    )}
                    {m.status !== 'revoked' && (
                      <button
                        type="button"
                        onClick={() => void revokeMember(m.membershipId)}
                        className="text-xs font-semibold text-red-700 hover:underline"
                      >
                        Revoke Access
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}

export function EmergencyContactsPage() {
  const { firebaseUser } = useAuth();
  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [relationship, setRelationship] = useState('');
  const [consentGiven, setConsentGiven] = useState(false);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'emergencyContacts'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => setContacts(snap.docs.map((d) => d.data() as EmergencyContact)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'emergencyContacts')
    );
    return () => unsub();
  }, [firebaseUser]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !consentGiven) return;
    const contactId = `emc_${Date.now().toString(36)}`;
    await setDoc(doc(db, 'emergencyContacts', contactId), {
      contactId,
      ownerId: firebaseUser.uid,
      name: name.trim(),
      phone: phone.trim(),
      relationship: relationship.trim(),
      notifyOnEmergency: true,
      consentGiven: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setName('');
    setPhone('');
    setRelationship('');
    setConsentGiven(false);
  };

  return (
    <DashboardLayout title="Emergency Contacts" breadcrumb="Dashboard / Emergency Contacts">
      <FeatureGate
        flag="emergencyAlerts"
        title="Emergency Contacts & Escalation"
        description="Emergency escalation alerts and contacts are currently disabled by your administrator."
      >
      <div className="space-y-6">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
          For immediate threats to life, injury, fire or trapped persons, always contact emergency services (112) or local security first. CarPing emergency escalation is an additional notification channel.
        </div>

        <form onSubmit={handleAdd} className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
          <div className="flex items-center gap-2">
            <PhoneCall className="h-5 w-5 text-[#168B8B]" />
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Add Trusted Emergency Contact
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <input
              type="text"
              required
              placeholder="Contact Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            />
            <input
              type="tel"
              required
              placeholder="+91 98XXXXXXXX"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Relationship (e.g. Spouse)"
              value={relationship}
              onChange={(e) => setRelationship(e.target.value)}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-[#64748B]">
            <input
              type="checkbox"
              required
              checked={consentGiven}
              onChange={(e) => setConsentGiven(e.target.checked)}
            />
            <span>I confirm I have consent to notify this person during vehicle emergency alerts.</span>
          </label>
          <button
            type="submit"
            className="rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33]"
          >
            Save Emergency Contact
          </button>
        </form>

        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h3 className="font-display text-base font-bold text-[#0B1D33]">
            Registered Emergency Contacts ({contacts.length})
          </h3>
          <div className="mt-4 divide-y divide-[#E2E8F0]">
            {contacts.map((c) => (
              <div key={c.contactId} className="flex items-center justify-between py-3 text-sm">
                <div>
                  <p className="font-semibold text-[#0B1D33]">
                    {c.name} · <span className="text-xs text-[#64748B]">{c.relationship}</span>
                  </p>
                  <p className="font-mono-tabular text-xs text-[#64748B]">{c.phone}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void deleteDoc(doc(db, 'emergencyContacts', c.contactId))}
                  className="text-red-600 p-2"
                  aria-label="Remove contact"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            {contacts.length === 0 && (
              <p className="py-4 text-xs text-[#64748B]">No emergency contacts added yet.</p>
            )}
          </div>
        </div>
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}

export function DocumentsPage() {
  const { firebaseUser } = useAuth();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [documents, setDocuments] = useState<VehicleDocument[]>([]);
  const [form, setForm] = useState({
    vehicleId: '',
    documentType: 'insurance' as VehicleDocument['documentType'],
    name: '',
    expiryDate: '',
  });

  useEffect(() => {
    if (!firebaseUser) return;
    const u1 = onSnapshot(
      query(collection(db, 'vehicles'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Vehicle);
        setVehicles(list);
        if (list.length > 0 && !form.vehicleId) {
          setForm((prev) => ({ ...prev, vehicleId: list[0].vehicleId }));
        }
      }
    );
    const u2 = onSnapshot(
      query(collection(db, 'vehicleDocuments'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => setDocuments(snap.docs.map((d) => d.data() as VehicleDocument)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicleDocuments')
    );
    return () => {
      u1();
      u2();
    };
  }, [firebaseUser]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !form.vehicleId) return;
    const documentId = `doc_${Date.now().toString(36)}`;
    await setDoc(doc(db, 'vehicleDocuments', documentId), {
      documentId,
      vehicleId: form.vehicleId,
      ownerId: firebaseUser.uid,
      documentType: form.documentType,
      name: form.name.trim(),
      expiryDate: form.expiryDate,
      reminderDays: [30, 15, 7, 1],
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setForm((prev) => ({ ...prev, name: '', expiryDate: '' }));
  };

  return (
    <DashboardLayout title="Document Expiry Reminders" breadcrumb="Dashboard / Documents">
      <FeatureGate
        flag="vehicleDocumentsVault"
        title="Document Expiry Vault"
        description="Insurance, PUC, Permit, and Fitness certificate reminders are currently disabled by your administrator."
      >
      <div className="space-y-6">
        <form onSubmit={handleSave} className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[#168B8B]" />
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Track Insurance, PUC, Permit & Fitness Certificate
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <select
              required
              value={form.vehicleId}
              onChange={(e) => setForm({ ...form, vehicleId: e.target.value })}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            >
              {vehicles.map((v) => (
                <option key={v.vehicleId} value={v.vehicleId}>
                  {v.brand} {v.model} ({v.registrationNumber})
                </option>
              ))}
            </select>
            <select
              value={form.documentType}
              onChange={(e) =>
                setForm({
                  ...form,
                  documentType: e.target.value as VehicleDocument['documentType'],
                })
              }
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            >
              <option value="insurance">Motor Insurance</option>
              <option value="puc">PUC Certificate</option>
              <option value="permit">Permit</option>
              <option value="fitness">Fitness Certificate</option>
              <option value="rc">Registration Certificate</option>
            </select>
            <input
              type="text"
              required
              placeholder="Policy / Document Name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            />
            <input
              type="date"
              required
              value={form.expiryDate}
              onChange={(e) => setForm({ ...form, expiryDate: e.target.value })}
              className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={!form.vehicleId}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33]"
          >
            <Plus className="h-3.5 w-3.5" />
            Save Reminder (30 / 15 / 7 / 1 Days)
          </button>
        </form>

        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h3 className="font-display text-base font-bold text-[#0B1D33]">
            Saved Vehicle Documents ({documents.length})
          </h3>
          <div className="mt-4 divide-y divide-[#E2E8F0]">
            {documents.map((d) => {
              const daysLeft = Math.ceil(
                (new Date(d.expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
              );
              return (
                <div key={d.documentId} className="flex items-center justify-between py-3 text-sm">
                  <div>
                    <p className="font-semibold text-[#0B1D33]">
                      {d.name}{' '}
                      <span className="text-xs uppercase text-[#64748B]">
                        ({d.documentType})
                      </span>
                    </p>
                    <p className="font-mono-tabular text-xs text-[#64748B]">
                      Expires: {d.expiryDate} ·{' '}
                      <strong className={daysLeft <= 15 ? 'text-red-600' : 'text-[#168B8B]'}>
                        {daysLeft < 0 ? 'Expired' : `${daysLeft} days left`}
                      </strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deleteDoc(doc(db, 'vehicleDocuments', d.documentId))}
                    className="p-2 text-red-600"
                    aria-label="Delete document"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
            {documents.length === 0 && (
              <p className="py-4 text-xs text-[#64748B]">No vehicle documents added yet.</p>
            )}
          </div>
        </div>
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}

export function OrdersPage() {
  const { firebaseUser } = useAuth();
  const [orders, setOrders] = useState<OrderRecord[]>([]);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'orders'), where('userId', '==', firebaseUser.uid)),
      (snap) => setOrders(snap.docs.map((d) => d.data() as OrderRecord)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
    );
    return () => unsub();
  }, [firebaseUser]);

  return (
    <DashboardLayout title="Orders & Invoices" breadcrumb="Dashboard / Orders">
      <FeatureGate
        flag="storeOrders"
        title="Orders & Invoices"
        description="Physical sticker store orders and invoice history are currently disabled by your administrator."
      >
      <div className="rounded-2xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-6 py-4">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-[#168B8B]" />
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              My CarPing Orders
            </h2>
          </div>
        </div>
        {orders.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#64748B]">No orders placed yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E2E8F0] bg-[#F5F7FA] text-xs font-semibold text-[#64748B]">
                <tr>
                  <th className="px-6 py-3">Invoice</th>
                  <th className="px-6 py-3">Item</th>
                  <th className="px-6 py-3">Amount (INR)</th>
                  <th className="px-6 py-3">Payment</th>
                  <th className="px-6 py-3">Fulfilment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {orders.map((o) => (
                  <tr key={o.orderId}>
                    <td className="px-6 py-3.5 font-mono-tabular text-xs font-semibold">
                      {o.invoiceNumber || o.orderId}
                    </td>
                    <td className="px-6 py-3.5 text-xs">
                      {o.items.map((i) => `${i.name} × ${i.quantity}`).join(', ')}
                    </td>
                    <td className="px-6 py-3.5 font-mono-tabular text-xs font-bold">
                      ₹{o.totalAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-6 py-3.5 text-xs capitalize">{o.paymentStatus}</td>
                    <td className="px-6 py-3.5 text-xs capitalize">{o.fulfilmentStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}

export function SettingsPage() {
  const { firebaseUser, privateProfile, getIdToken, refreshUserSession } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const { soundEnabled, setSoundEnabled, testSound } = useNotifications();
  const { language, setLanguage } = useLanguage();
  const [phone, setPhone] = useState(privateProfile?.phone || '');
  const [whatsappNumber, setWhatsappNumber] = useState(
    privateProfile?.whatsappNumber || ''
  );
  const [prefs, setPrefs] = useState(
    privateProfile?.preferences || {
      inAppAlerts: true,
      emailAlerts: true,
      smsAlerts: false,
      whatsappAlerts: false,
    }
  );
  const [privacy, setPrivacy] = useState(
    privateProfile?.privacySettings || {
      allowAnonymousMessages: true,
      allowMaskedCalls: false,
      enableEmergencyNotifications: true,
    }
  );
  const [savedMsg, setSavedMsg] = useState('');
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (privateProfile) {
      setPhone(privateProfile.phone || '');
      setWhatsappNumber(privateProfile.whatsappNumber || '');
      setPrefs(privateProfile.preferences);
      setPrivacy(privateProfile.privacySettings);
    }
  }, [privateProfile]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSavedMsg('');
    setSaveError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Your session has expired. Please sign in again.');
      const response = await apiFetch('/api/owner/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + idToken,
        },
        body: JSON.stringify({
          phone,
          whatsappNumber,
          preferredLanguage: language,
          preferences: prefs,
          privacySettings: privacy,
        }),
      });
      const result = await parseJsonResponse<{ success?: boolean; error?: string }>(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Unable to save preferences.');
      }
      await refreshUserSession();
      setSavedMsg('Preferences saved securely.');
      setTimeout(() => setSavedMsg(''), 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save preferences.');
    }
  };

  const visitorPermissionItems = [
    {
      key: 'allowAnonymousMessages',
      label: 'Allow Anonymous Visitor Messaging',
      visible: isEnabled('anonymousChat'),
    },
    {
      key: 'allowMaskedCalls',
      label: 'Allow Masked Calling (when provider configured)',
      visible: isEnabled('maskedCalling'),
    },
    {
      key: 'enableEmergencyNotifications',
      label: 'Enable Emergency Notifications',
      visible: isEnabled('emergencyAlerts'),
    },
  ].filter((item) => item.visible);

  return (
    <DashboardLayout title="Privacy & Notification Settings" breadcrumb="Dashboard / Settings">
      <form onSubmit={handleSave} className="max-w-3xl space-y-6">
        {savedMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
            {savedMsg}
          </div>
        )}
        {saveError && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800">
            {saveError}
          </div>
        )}

        {/* Group 1: Private Contact & Language */}
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-[#168B8B]" />
            <div>
              <h2 className="font-display text-base font-bold text-[#0B1D33]">
                Contact &amp; Regional Preferences
              </h2>
              <p className="text-xs text-[#64748B]">
                Your phone numbers remain strictly private and are never shown on public QR scan pages.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">
                Primary Mobile (Private)
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">
                WhatsApp Number (Private)
              </label>
              <input
                type="tel"
                value={whatsappNumber}
                onChange={(e) => setWhatsappNumber(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              />
            </div>
          </div>

          {isEnabled('multiLanguageSwitcher') && (
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">
                Preferred Language
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी (Hindi)</option>
                <option value="mr">मराठी (Marathi)</option>
              </select>
            </div>
          )}
        </div>

        {/* Group 2: Notification Channels & Sound */}
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4 text-sm">
          <div>
            <p className="font-display text-sm font-bold text-[#0B1D33]">
              Notification Channels &amp; Sound Alerts
            </p>
            <p className="text-xs text-[#64748B]">
              Choose how CarPing notifies you when someone scans your vehicle QR tag.
            </p>
          </div>
          <div className="space-y-3 pt-1">
            {[
              { key: 'inAppAlerts', label: 'In-App Dashboard Alerts' },
              { key: 'emailAlerts', label: 'Email Notifications' },
              { key: 'whatsappAlerts', label: 'WhatsApp Notifications' },
              { key: 'smsAlerts', label: 'SMS Notifications' },
            ].map((item) => (
              <label key={item.key} className="flex items-center justify-between">
                <span>{item.label}</span>
                <input
                  type="checkbox"
                  checked={prefs[item.key as keyof typeof prefs]}
                  onChange={(e) =>
                    setPrefs({ ...prefs, [item.key]: e.target.checked })
                  }
                />
              </label>
            ))}
          </div>

          {isEnabled('soundAndPopupNotifications') && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-4">
              <div>
                <span className="font-medium text-[#0B1D33]">
                  Notification Sounds &amp; Popups (Alerts &amp; Chat)
                </span>
                <p className="text-xs text-[#64748B]">
                  Plays an instant chime and shows a popup when an alert or chat message arrives.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void testSound('alert')}
                  className="rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-2.5 py-1 text-xs font-semibold text-[#0B1D33] hover:bg-slate-200"
                >
                  Test Alert Sound
                </button>
                <button
                  type="button"
                  onClick={() => void testSound('message')}
                  className="rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-2.5 py-1 text-xs font-semibold text-[#0B1D33] hover:bg-slate-200"
                >
                  Test Chat Sound
                </button>
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => setSoundEnabled(e.target.checked)}
                  aria-label="Enable notification sounds"
                />
              </div>
            </div>
          )}
        </div>

        {/* Group 3: Visitor Privacy Controls */}
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-3 text-sm">
          <div>
            <p className="font-display text-sm font-bold text-[#0B1D33]">
              Visitor Privacy &amp; Contact Controls
            </p>
            <p className="text-xs text-[#64748B]">
              Control which interaction channels visitors see when scanning your QR tag.
            </p>
          </div>
          {visitorPermissionItems.length === 0 ? (
            <p className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#64748B]">
              Interactive visitor channels (Anonymous Chat, Masked Calling, Emergency Alerts) are currently turned off in Platform Feature Flags.
            </p>
          ) : (
            <div className="space-y-3 pt-1">
              {visitorPermissionItems.map((item) => (
                <label key={item.key} className="flex items-center justify-between">
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={privacy[item.key as keyof typeof privacy]}
                    onChange={(e) =>
                      setPrivacy({ ...privacy, [item.key]: e.target.checked })
                    }
                  />
                </label>
              ))}
            </div>
          )}
        </div>

        <button
          type="submit"
          className="rounded-xl bg-[#FFC900] px-6 py-2.5 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
        >
          Save Preferences
        </button>
      </form>
    </DashboardLayout>
  );
}
