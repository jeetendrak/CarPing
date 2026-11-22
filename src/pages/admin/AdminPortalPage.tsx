import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { collection, onSnapshot, query, limit } from 'firebase/firestore';
import { sendPasswordResetEmail } from 'firebase/auth';
import {
  ShieldCheck,
  KeyRound,
  Printer,
  Database,
  Users,
  UserPlus,
  Pencil,
  Trash2,
  Copy,
  Check,
  Mail,
  Lock,
  Search,
  ExternalLink,
  X,
  AlertTriangle,
  Building2,
  CreditCard,
  Sliders,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { auth, db } from '../../services/firebase.ts';
import { QrSticker } from '../../components/QrSticker.tsx';
import { SocietyDirectoryManager } from '../../components/SocietyDirectoryManager.tsx';
import { PaymentGatewaysManager } from '../../components/PaymentGatewaysManager.tsx';
import { FeatureFlagsManager } from '../../components/FeatureFlagsManager.tsx';
import {
  bulkGeneratePhysicalTagsDirect,
  deleteUserDirect,
  isJsonResponse,
  listUsersDirect,
  updateUserDirect,
  type ManagedUserRecord,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import type { LanguageCode } from '../../types/index.ts';

interface GeneratedCard {
  tagId: string;
  publicToken: string;
  activationPinFormatted: string;
  tagType: string;
}

interface HealthReport {
  status: string;
  mode: string;
  firebase: {
    projectId: string;
    databaseId: string;
    region: string;
    singleDatabaseEnforced?: boolean;
    projectMatch?: boolean;
    adminSdkConfigured: boolean;
    adminAuthConfigured?: boolean;
    firestoreConnected?: boolean;
    firestoreError?: string;
  };
  providers: Record<string, unknown>;
}

type AdminTab = 'tags' | 'users' | 'gateways' | 'flags' | 'societies' | 'system';

const VALID_ADMIN_TABS: AdminTab[] = [
  'tags',
  'users',
  'gateways',
  'flags',
  'societies',
  'system',
];

function tabFromPath(pathname: string): AdminTab {
  const seg = pathname.replace(/^\/admin\/?/, '').split('/')[0] as AdminTab;
  return VALID_ADMIN_TABS.includes(seg) ? seg : 'tags';
}

export function AdminPortalPage() {
  const { firebaseUser, isAdmin, isSuperAdmin, getIdToken } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [activeTab, setActiveTabState] = useState<AdminTab>(() =>
    tabFromPath(location.pathname)
  );

  useEffect(() => {
    setActiveTabState(tabFromPath(location.pathname));
  }, [location.pathname]);

  const setActiveTab = (tab: AdminTab) => {
    setActiveTabState(tab);
    navigate(tab === 'tags' ? '/admin' : `/admin/${tab}`);
  };

  const [health, setHealth] = useState<HealthReport | null>(null);
  const [counts, setCounts] = useState({
    users: 0,
    vehicles: 0,
    tags: 0,
    alerts: 0,
    orders: 0,
    orgs: 0,
    societies: 0,
    pendingSocietyRequests: 0,
  });
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [credentials, setCredentials] = useState<Array<Record<string, unknown>>>([]);

  // Bulk Tag & PIN Generator State
  const [batchCount, setBatchCount] = useState(2);
  const [batchType, setBatchType] = useState('physical_car');
  const [generatedCards, setGeneratedCards] = useState<GeneratedCard[]>([]);
  const [generating, setGenerating] = useState(false);
  const [tagError, setTagError] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // User Management State
  const [managedUsers, setManagedUsers] = useState<ManagedUserRecord[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userError, setUserError] = useState('');
  const [userNotice, setUserNotice] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'user' | 'admin' | 'superadmin'>('all');

  // Add User Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [addForm, setAddForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    role: 'user' as 'user' | 'admin' | 'superadmin',
    preferredLanguage: 'en' as LanguageCode,
    accountStatus: 'active' as 'active' | 'suspended',
  });
  const [addSubmitting, setAddSubmitting] = useState(false);

  // Edit User Modal
  const [editingUser, setEditingUser] = useState<ManagedUserRecord | null>(null);
  const [editForm, setEditForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'user' as 'user' | 'admin' | 'superadmin',
    preferredLanguage: 'en' as LanguageCode,
    accountStatus: 'active' as 'active' | 'suspended',
    newPassword: '',
  });
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Inline Delete Confirmation State
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [deletingUid, setDeletingUid] = useState<string | null>(null);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  useEffect(() => {
    apiFetch('/api/health')
      .then(async (r) => {
        if (r.ok && isJsonResponse(r)) {
          const d = await parseJsonResponse<HealthReport>(r);
          setHealth(d);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    const unsubs = [
      onSnapshot(collection(db, 'users'), (s) =>
        setCounts((c) => ({ ...c, users: s.size }))
      ),
      onSnapshot(collection(db, 'vehicles'), (s) =>
        setCounts((c) => ({ ...c, vehicles: s.size }))
      ),
      onSnapshot(collection(db, 'qrTags'), (s) =>
        setCounts((c) => ({ ...c, tags: s.size }))
      ),
      onSnapshot(collection(db, 'alerts'), (s) =>
        setCounts((c) => ({ ...c, alerts: s.size }))
      ),
      onSnapshot(collection(db, 'orders'), (s) =>
        setCounts((c) => ({ ...c, orders: s.size }))
      ),
      onSnapshot(collection(db, 'organizations'), (s) =>
        setCounts((c) => ({ ...c, orgs: s.size }))
      ),
      onSnapshot(collection(db, 'societies'), (s) =>
        setCounts((c) => ({ ...c, societies: s.size }))
      ),
      onSnapshot(collection(db, 'societyRequests'), (s) => {
        const pending = s.docs.filter((d) => d.data().status === 'pending').length;
        setCounts((c) => ({ ...c, pendingSocietyRequests: pending }));
      }),
      onSnapshot(query(collection(db, 'auditLogs'), limit(20)), (s) =>
        setAuditLogs(s.docs.map((d) => d.data()))
      ),
      onSnapshot(query(collection(db, 'tagActivationCredentials'), limit(20)), (s) =>
        setCredentials(s.docs.map((d) => d.data()))
      ),
    ];
    return () => unsubs.forEach((u) => u());
  }, [isAdmin]);

  const loadManagedUsers = useCallback(async () => {
    if (!isSuperAdmin) return;
    setUsersLoading(true);
    setUserError('');
    try {
      const idToken = await getIdToken();
      if (idToken) {
        try {
          const res = await apiFetch('/api/admin/users', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (isJsonResponse(res)) {
            const data = await parseJsonResponse<{
              users?: ManagedUserRecord[];
              error?: string;
            }>(res);
            if (!res.ok) throw new Error(data.error || 'Failed to load users');
            setManagedUsers(data.users || []);
            return;
          }
        } catch (err) {
          // Fall through to Firestore if API unreachable
          if (err instanceof Error && !err.message.includes('Failed to fetch')) {
            throw err;
          }
        }
      }
      const directUsers = await listUsersDirect();
      setManagedUsers(directUsers);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Unable to load users.');
    } finally {
      setUsersLoading(false);
    }
  }, [getIdToken, isSuperAdmin]);

  useEffect(() => {
    if (isSuperAdmin && activeTab === 'users') {
      void loadManagedUsers();
    }
  }, [isSuperAdmin, activeTab, loadManagedUsers]);

  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return managedUsers.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (!term) return true;
      return (
        u.fullName.toLowerCase().includes(term) ||
        u.email.toLowerCase().includes(term) ||
        u.phone.toLowerCase().includes(term) ||
        u.userId.toLowerCase().includes(term)
      );
    });
  }, [managedUsers, searchTerm, roleFilter]);

  const handleBulkGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !firebaseUser) {
      setTagError('Super Admin authorization is required to generate Tag IDs and PINs.');
      return;
    }
    setGenerating(true);
    setTagError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Sign in required');

      const res = await apiFetch('/api/admin/tags/bulk-generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          count: batchCount,
          tagType: batchType,
        }),
      });

      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          cards?: GeneratedCard[];
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Bulk generation failed');
        setGeneratedCards(data.cards || []);
      } else {
        const cards = await bulkGeneratePhysicalTagsDirect({
          actorUid: firebaseUser.uid,
          count: batchCount,
          tagType: batchType,
        });
        setGeneratedCards(cards);
      }
    } catch (err) {
      setTagError(err instanceof Error ? err.message : 'Generation error');
    } finally {
      setGenerating(false);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setUserError('');
    setUserNotice('');
    setAddSubmitting(true);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expired. Please sign in again.');
      const res = await apiFetch('/api/admin/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(addForm),
      });

      if (!isJsonResponse(res)) {
        throw new Error(
          'Creating a new Firebase Auth account with a password requires the full-stack backend server with FIREBASE_SERVICE_ACCOUNT_KEY configured.'
        );
      }

      const data = await parseJsonResponse<{ user?: ManagedUserRecord; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to add user');

      setShowAddModal(false);
      setAddForm({
        fullName: '',
        email: '',
        phone: '',
        password: '',
        role: 'user',
        preferredLanguage: 'en',
        accountStatus: 'active',
      });
      setUserNotice(`Created account for ${data.user?.email || 'user'} (${data.user?.role}).`);
      await loadManagedUsers();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Failed to create user');
    } finally {
      setAddSubmitting(false);
    }
  };

  const openEditModal = (u: ManagedUserRecord) => {
    setEditingUser(u);
    setEditForm({
      fullName: u.fullName,
      email: u.email,
      phone: u.phone,
      role: u.role,
      preferredLanguage: u.preferredLanguage,
      accountStatus: u.accountStatus,
      newPassword: '',
    });
    setUserError('');
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser || !firebaseUser) return;
    setUserError('');
    setUserNotice('');
    setEditSubmitting(true);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expired. Please sign in again.');

      const payload = {
        fullName: editForm.fullName.trim(),
        email: editForm.email.trim().toLowerCase(),
        phone: editForm.phone.trim(),
        role: editForm.role,
        preferredLanguage: editForm.preferredLanguage,
        accountStatus: editForm.accountStatus,
        ...(editForm.newPassword.trim() ? { newPassword: editForm.newPassword.trim() } : {}),
      };

      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(editingUser.userId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });

      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          success?: boolean;
          passwordChanged?: boolean;
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to update user');
        setUserNotice(
          `Updated ${payload.fullName} (${payload.role})${
            data.passwordChanged ? ' and updated password' : ''
          }.`
        );
      } else {
        if (editForm.newPassword.trim()) {
          throw new Error(
            'Direct password changes require the full-stack backend server with FIREBASE_SERVICE_ACCOUNT_KEY configured. Clear the password field to save profile/role changes or use "Send Reset Email".'
          );
        }
        await updateUserDirect(firebaseUser.uid, editingUser.userId, {
          fullName: payload.fullName,
          email: payload.email,
          phone: payload.phone,
          role: payload.role,
          preferredLanguage: payload.preferredLanguage,
          accountStatus: payload.accountStatus,
        });
        setUserNotice(`Updated ${payload.fullName} (${payload.role}) in Firestore.`);
      }

      setEditingUser(null);
      await loadManagedUsers();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleSendResetEmail = async (email: string) => {
    setUserError('');
    setUserNotice('');
    if (!email || !email.includes('@')) {
      setUserError('User does not have a valid email address for password reset.');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      setUserNotice(`Password reset email sent to ${email}.`);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Failed to send reset email.');
    }
  };

  const handleDeleteUser = async (targetUser: ManagedUserRecord) => {
    if (!firebaseUser) return;
    setUserError('');
    setUserNotice('');
    setDeletingUid(targetUser.userId);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expired.');

      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(targetUser.userId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });

      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          success?: boolean;
          authAccountDeleted?: boolean;
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to delete user');
        setUserNotice(
          `Deleted ${targetUser.email || targetUser.fullName}${
            data.authAccountDeleted
              ? ' from Firestore and Firebase Auth.'
              : ' from Firestore (configure FIREBASE_SERVICE_ACCOUNT_KEY to also delete Firebase Auth login).'
          }`
        );
      } else {
        await deleteUserDirect(firebaseUser.uid, targetUser.userId);
        setUserNotice(
          `Deleted ${targetUser.email || targetUser.fullName} from Firestore.`
        );
      }
      setConfirmDeleteUid(null);
      await loadManagedUsers();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setDeletingUid(null);
    }
  };

  if (!isAdmin) {
    return (
      <DashboardLayout title="Super Admin Portal" breadcrumb="Admin">
        <div className="rounded-2xl border border-red-200 bg-white p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-red-600" />
          <h2 className="mt-3 font-display text-lg font-bold text-[#0B1D33]">
            Super Admin Authorization Required
          </h2>
          <p className="mt-1 text-sm text-[#64748B]">
            This portal is restricted to verified platform administrators.
          </p>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title="Super Admin Portal" breadcrumb="Admin / Platform Control">
      <div className="space-y-6">
        {/* Role & Platform KPIs */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Users', val: counts.users },
            { label: 'Vehicles', val: counts.vehicles },
            { label: 'QR Tags', val: counts.tags },
            { label: 'Alerts', val: counts.alerts },
            { label: 'Orders', val: counts.orders },
            { label: 'Organizations', val: counts.orgs },
          ].map((k) => (
            <div key={k.label} className="rounded-2xl border border-[#E2E8F0] bg-white p-4">
              <p className="text-xs font-medium text-[#64748B]">{k.label}</p>
              <p className="mt-2 font-mono-tabular text-2xl font-extrabold text-[#0B1D33]">
                {k.val}
              </p>
            </div>
          ))}
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-[#E2E8F0] pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('tags')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'tags'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <KeyRound className="h-4 w-4" />
            QR Stickers &amp; PINs
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'users'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <Users className="h-4 w-4" />
            User Management
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('gateways')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'gateways'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <CreditCard className="h-4 w-4" />
            Payment Gateways
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('flags')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'flags'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <Sliders className="h-4 w-4" />
            Feature Flags
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('societies')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'societies'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <Building2 className="h-4 w-4" />
            Societies Directory &amp; Uploads
            {counts.pendingSocietyRequests > 0 && (
              <span className="rounded-md bg-[#FFC900] px-1.5 py-0.5 text-[10px] font-extrabold text-[#0B1D33]">
                {counts.pendingSocietyRequests}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('system')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
              activeTab === 'system'
                ? 'bg-[#0B1D33] text-white'
                : 'border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-slate-50'
            }`}
          >
            <Database className="h-4 w-4" />
            System &amp; Audit Logs
          </button>
        </div>

        {/* TAB 1: Tag ID / Scanned QR URL / Sealed PIN Generator */}
        {activeTab === 'tags' && (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-[#168B8B]" />
                <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                  Super Admin QR Sticker, Scan URL & 12-Character PIN Generator
                </h2>
              </div>
              {isSuperAdmin && (
                <span className="rounded-lg bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                  Super Admin Authorized
                </span>
              )}
            </div>

            <p className="text-xs text-[#64748B]">
              Generates serialized physical stickers with copyable <strong>Tag ID</strong>,{' '}
              <strong>Scanned QR URL</strong>, printable QR sticker PDF, and a one-time{' '}
              <strong>12-Character Activation PIN</strong> ready for{' '}
              <Link to="/activate-tag" className="font-semibold text-[#168B8B] underline">
                /activate-tag
              </Link>
              .
            </p>

            {!isSuperAdmin ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                Only Super Admins can generate new Tag IDs, Scanned QR URLs, and 12-Character Activation PINs.
              </div>
            ) : (
              <>
                {tagError && (
                  <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                    {tagError}
                  </div>
                )}

                <form onSubmit={handleBulkGenerate} className="flex flex-wrap items-end gap-4">
                  <div>
                    <label className="block text-xs font-semibold">Quantity (1–50)</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={batchCount}
                      onChange={(e) => setBatchCount(Number(e.target.value))}
                      className="mt-1 w-28 rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold">Sticker Type</label>
                    <select
                      value={batchType}
                      onChange={(e) => setBatchType(e.target.value)}
                      className="mt-1 rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    >
                      <option value="physical_car">Physical Car Sticker</option>
                      <option value="physical_bike">Physical Bike Sticker</option>
                      <option value="society">Society Bulk Sticker</option>
                      <option value="fleet">Fleet Sticker</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={generating}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
                  >
                    <Printer className="h-4 w-4" />
                    {generating ? 'Generating Batch...' : 'Generate Tag IDs, URLs & Sealed PINs'}
                  </button>
                </form>

                {generatedCards.length > 0 && (
                  <div className="grid grid-cols-1 gap-6 border-t border-[#E2E8F0] pt-6 md:grid-cols-2">
                    {generatedCards.map((card) => {
                      const scanUrl = `${window.location.origin}/scan/${card.publicToken}`;
                      const activatePath = `/activate-tag?tag=${encodeURIComponent(
                        card.tagId
                      )}&pin=${encodeURIComponent(card.activationPinFormatted)}`;

                      return (
                        <div
                          key={card.tagId}
                          className="rounded-2xl border border-[#E2E8F0] bg-[#F5F7FA] p-5 flex flex-col items-center space-y-4"
                        >
                          <QrSticker
                            scanUrl={scanUrl}
                            tagId={card.tagId}
                            size="sm"
                            showActions
                          />

                          <div className="w-full space-y-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-left">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                              Sealed Packaging Activation Credentials (One-Time Display)
                            </p>

                            {/* Tag ID Row */}
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
                              <div className="min-w-0">
                                <p className="text-[10px] font-semibold uppercase text-[#64748B]">
                                  Tag ID
                                </p>
                                <p className="truncate font-mono-tabular text-xs font-bold text-[#0B1D33]">
                                  {card.tagId}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleCopy(`id_${card.tagId}`, card.tagId)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E2E8F0] px-2.5 py-1 text-[11px] font-semibold text-[#0B1D33] hover:bg-slate-50"
                              >
                                {copiedKey === `id_${card.tagId}` ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy Tag ID
                                  </>
                                )}
                              </button>
                            </div>

                            {/* Scanned QR URL Row */}
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
                              <div className="min-w-0">
                                <p className="text-[10px] font-semibold uppercase text-[#64748B]">
                                  Scanned QR URL
                                </p>
                                <p className="truncate font-mono-tabular text-[11px] text-[#0B1D33]">
                                  {scanUrl}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleCopy(`url_${card.tagId}`, scanUrl)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E2E8F0] px-2.5 py-1 text-[11px] font-semibold text-[#0B1D33] hover:bg-slate-50"
                              >
                                {copiedKey === `url_${card.tagId}` ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy URL
                                  </>
                                )}
                              </button>
                            </div>

                            {/* 12-Character PIN Row */}
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2">
                              <div className="min-w-0">
                                <p className="text-[10px] font-semibold uppercase text-[#64748B]">
                                  12-Character Activation PIN
                                </p>
                                <p className="font-mono-tabular text-base font-extrabold tracking-wider text-[#0B1D33]">
                                  {card.activationPinFormatted}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopy(
                                    `pin_${card.tagId}`,
                                    card.activationPinFormatted
                                  )
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#FFC900] px-2.5 py-1.5 text-[11px] font-bold text-[#0B1D33] hover:bg-[#eab800]"
                              >
                                {copiedKey === `pin_${card.tagId}` ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-800" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy PIN
                                  </>
                                )}
                              </button>
                            </div>

                            <div className="pt-1 flex justify-end">
                              <Link
                                to={activatePath}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#07182B]"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open Activation Form with Tag & PIN
                              </Link>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 2: User Management */}
        {activeTab === 'users' && (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-[#168B8B]" />
                  <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                    User & Role Management
                  </h2>
                </div>
                <p className="mt-0.5 text-xs text-[#64748B]">
                  Add, edit, delete, change passwords, and assign roles (user, admin, superadmin).
                </p>
              </div>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setUserError('');
                    setShowAddModal(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-4 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                >
                  <UserPlus className="h-4 w-4" />
                  Add New User
                </button>
              )}
            </div>

            {!isSuperAdmin ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                User management (add, edit, delete, password updates, and role promotion) is restricted to Super Admins.
              </div>
            ) : (
              <>
                {health && !health.firebase.adminAuthConfigured && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div>
                      <strong>Firebase Admin Auth Not Yet Configured on Server:</strong> You can edit profiles, roles (<code>user</code> / <code>admin</code> / <code>superadmin</code>), account status, delete Firestore records, and send password reset emails immediately. Adding accounts with an initial password or directly overwriting another user&apos;s password requires adding <code>FIREBASE_SERVICE_ACCOUNT_KEY</code> in Secrets.
                    </div>
                  </div>
                )}

                {userError && (
                  <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                    {userError}
                  </div>
                )}
                {userNotice && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
                    {userNotice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search name, email, phone, or user ID..."
                      className="w-full rounded-xl border border-[#E2E8F0] pl-9 pr-3 py-2 text-sm"
                    />
                  </div>
                  <select
                    value={roleFilter}
                    onChange={(e) =>
                      setRoleFilter(
                        e.target.value as 'all' | 'user' | 'admin' | 'superadmin'
                      )
                    }
                    className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="all">All Roles ({managedUsers.length})</option>
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                    <option value="superadmin">Super Admin</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadManagedUsers()}
                    className="rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-slate-50"
                  >
                    Refresh
                  </button>
                </div>

                <div className="overflow-x-auto rounded-xl border border-[#E2E8F0]">
                  <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-xs">
                    <thead className="bg-[#F5F7FA] text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                      <tr>
                        <th className="px-4 py-3">User</th>
                        <th className="px-4 py-3">Contact</th>
                        <th className="px-4 py-3">Role</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0] bg-white">
                      {usersLoading ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-[#64748B]">
                            Loading users...
                          </td>
                        </tr>
                      ) : filteredUsers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-[#64748B]">
                            No users matched your filter.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((u) => {
                          const isSelf = u.userId === firebaseUser?.uid;
                          const isConfirming = confirmDeleteUid === u.userId;
                          return (
                            <tr key={u.userId} className="hover:bg-slate-50">
                              <td className="px-4 py-3">
                                <p className="font-semibold text-[#0B1D33]">{u.fullName}</p>
                                <p className="font-mono-tabular text-[11px] text-[#64748B]">
                                  {u.userId}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <p className="text-[#0B1D33]">{u.email || '—'}</p>
                                <p className="font-mono-tabular text-[11px] text-[#64748B]">
                                  {u.phone || 'No phone'}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                                    u.role === 'superadmin'
                                      ? 'bg-amber-100 text-amber-900'
                                      : u.role === 'admin'
                                        ? 'bg-teal-100 text-teal-900'
                                        : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {u.role}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize ${
                                    u.accountStatus === 'active'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-red-50 text-red-700'
                                  }`}
                                >
                                  {u.accountStatus}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(u)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 font-semibold text-[#0B1D33] hover:bg-slate-100"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    Edit / Role / Password
                                  </button>
                                  {u.email && (
                                    <button
                                      type="button"
                                      onClick={() => void handleSendResetEmail(u.email)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 font-semibold text-[#168B8B] hover:bg-teal-50"
                                      title="Send Firebase password reset link via email"
                                    >
                                      <Mail className="h-3 w-3" />
                                      Reset Email
                                    </button>
                                  )}
                                  {!isSelf && (
                                    isConfirming ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={deletingUid === u.userId}
                                          onClick={() => void handleDeleteUser(u)}
                                          className="rounded-lg bg-red-600 px-2.5 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                                        >
                                          {deletingUid === u.userId ? 'Deleting...' : 'Confirm'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteUid(null)}
                                          className="rounded-lg border border-[#E2E8F0] px-2 py-1.5 text-[#64748B]"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteUid(u.userId)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                        Delete
                                      </button>
                                    )
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: System & Audit Logs */}
        {activeTab === 'system' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
              <h3 className="font-display text-base font-bold text-[#0B1D33]">
                Activation PIN Credential Status (Hashed Only)
              </h3>
              <div className="mt-4 divide-y divide-[#E2E8F0]">
                {credentials.map((c) => (
                  <div key={String(c.tagId)} className="flex items-center justify-between py-2.5 text-xs">
                    <div>
                      <p className="font-mono-tabular font-bold text-[#0B1D33]">
                        {String(c.tagId)}
                      </p>
                      <p className="text-[#64748B]">
                        Failed attempts: {Number(c.failedAttempts || 0)}
                      </p>
                    </div>
                    <span className="font-semibold capitalize text-[#168B8B]">
                      {String(c.status)}
                    </span>
                  </div>
                ))}
                {credentials.length === 0 && (
                  <p className="py-4 text-xs text-[#64748B]">No physical PIN credentials generated yet.</p>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Database className="h-5 w-5 text-[#168B8B]" />
                <h3 className="font-display text-base font-bold text-[#0B1D33]">
                  Firebase & Integration Status Report
                </h3>
              </div>
              {health ? (
                <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4 text-xs">
                  <p>
                    Project ID: <strong className="font-mono-tabular">{health.firebase.projectId}</strong>
                  </p>
                  <p>
                    Database ID: <strong className="font-mono-tabular">{health.firebase.databaseId}</strong>
                  </p>
                  <p>
                    Single Database Enforced:{' '}
                    <strong className={health.firebase.singleDatabaseEnforced !== false ? 'text-emerald-700' : 'text-red-700'}>
                      {health.firebase.singleDatabaseEnforced !== false
                        ? `Yes (${health.firebase.databaseId})`
                        : 'Mismatch Detected'}
                    </strong>
                  </p>
                  <p>
                    Firestore Connection:{' '}
                    <strong className={health.firebase.firestoreConnected ? 'text-emerald-700' : 'text-red-700'}>
                      {health.firebase.firestoreConnected
                        ? 'Connected'
                        : `Error (${health.firebase.firestoreError || 'Unavailable'})`}
                    </strong>
                  </p>
                  <p>
                    Service Account Project Match:{' '}
                    <strong className={health.firebase.projectMatch !== false ? 'text-emerald-700' : 'text-red-700'}>
                      {health.firebase.projectMatch !== false ? 'Verified' : 'Mismatch'}
                    </strong>
                  </p>
                  <p>
                    Firestore Region: <strong>{health.firebase.region} (Mumbai)</strong>
                  </p>
                  <p>
                    Runtime Mode: <strong className="uppercase">{health.mode}</strong>
                  </p>
                  <p>
                    Admin SDK Service Account:{' '}
                    <strong>{health.firebase.adminSdkConfigured ? 'Configured' : 'Using Token-Scoped REST + Rules'}</strong>
                  </p>
                </div>
              ) : (
                <p className="text-xs text-[#64748B]">
                  Running in client-connected Firestore mode (static preview).
                </p>
              )}

              <div>
                <h4 className="font-display text-sm font-bold text-[#0B1D33]">
                  Recent Security Audit Logs ({auditLogs.length})
                </h4>
                <div className="mt-2 max-h-48 overflow-y-auto divide-y divide-[#E2E8F0] text-xs">
                  {auditLogs.map((log) => (
                    <div key={String(log.auditId)} className="py-2">
                      <span className="font-mono-tabular font-bold text-[#0B1D33]">
                        {String(log.action)}
                      </span>{' '}
                      · <span className="text-[#64748B]">{String(log.entityId)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3B: Societies Directory, .xls/.xlsx/.csv Bulk Upload & Requests */}
        {activeTab === 'societies' && <SocietyDirectoryManager />}

        {/* TAB 4: Payment Gateways Configuration */}
        {activeTab === 'gateways' && <PaymentGatewaysManager />}

        {/* TAB 5: Application Feature Flags */}
        {activeTab === 'flags' && <FeatureFlagsManager />}
      </div>

      {/* Add User Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <h3 className="font-display text-base font-bold text-[#0B1D33]">
                Add New CarPing User
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-[#64748B] hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAddUser} className="mt-4 space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#0B1D33]">Full Name</label>
                <input
                  type="text"
                  required
                  value={addForm.fullName}
                  onChange={(e) => setAddForm({ ...addForm, fullName: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0B1D33]">Email Address</label>
                <input
                  type="email"
                  required
                  value={addForm.email}
                  onChange={(e) => setAddForm({ ...addForm, email: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0B1D33]">Phone Number (Optional)</label>
                <input
                  type="text"
                  value={addForm.phone}
                  onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                  placeholder="+91 98XXXXXXXX"
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0B1D33]">
                  Initial Password (min 6 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={addForm.password}
                  onChange={(e) => setAddForm({ ...addForm, password: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Role</label>
                  <select
                    value={addForm.role}
                    onChange={(e) =>
                      setAddForm({
                        ...addForm,
                        role: e.target.value as 'user' | 'admin' | 'superadmin',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="user">user</option>
                    <option value="admin">admin</option>
                    <option value="superadmin">superadmin</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Account Status</label>
                  <select
                    value={addForm.accountStatus}
                    onChange={(e) =>
                      setAddForm({
                        ...addForm,
                        accountStatus: e.target.value as 'active' | 'suspended',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="active">active</option>
                    <option value="suspended">suspended</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-xl border border-[#E2E8F0] px-4 py-2 font-semibold text-[#64748B]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSubmitting}
                  className="rounded-xl bg-[#FFC900] px-5 py-2 font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
                >
                  {addSubmitting ? 'Creating...' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit User / Role / Password Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <h3 className="font-display text-base font-bold text-[#0B1D33]">
                  Edit User & Permissions
                </h3>
                <p className="font-mono-tabular text-[11px] text-[#64748B]">
                  {editingUser.userId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="rounded-lg p-1 text-[#64748B] hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveUserEdit} className="mt-4 space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#0B1D33]">Full Name</label>
                <input
                  type="text"
                  required
                  value={editForm.fullName}
                  onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0B1D33]">Email Address</label>
                <input
                  type="email"
                  required
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0B1D33]">Phone Number</label>
                <input
                  type="text"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Role</label>
                  <select
                    value={editForm.role}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        role: e.target.value as 'user' | 'admin' | 'superadmin',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="user">user</option>
                    <option value="admin">admin</option>
                    <option value="superadmin">superadmin</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#0B1D33]">Account Status</label>
                  <select
                    value={editForm.accountStatus}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        accountStatus: e.target.value as 'active' | 'suspended',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="active">active</option>
                    <option value="suspended">suspended</option>
                  </select>
                </div>
              </div>

              <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-[#0B1D33]">
                    <Lock className="h-3.5 w-3.5 text-[#168B8B]" />
                    Change Password (Optional)
                  </label>
                  {editForm.email && (
                    <button
                      type="button"
                      onClick={() => void handleSendResetEmail(editForm.email)}
                      className="text-[11px] font-semibold text-[#168B8B] hover:underline"
                    >
                      Send Reset Email Instead
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  minLength={6}
                  placeholder="Leave blank to keep existing password"
                  value={editForm.newPassword}
                  onChange={(e) => setEditForm({ ...editForm, newPassword: e.target.value })}
                  className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="rounded-xl border border-[#E2E8F0] px-4 py-2 font-semibold text-[#64748B]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  className="rounded-xl bg-[#0B1D33] px-5 py-2 font-bold text-white hover:bg-[#07182B] disabled:opacity-50"
                >
                  {editSubmitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
