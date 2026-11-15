import React, { useEffect, useState } from 'react';
import { collection, onSnapshot, query, limit } from 'firebase/firestore';
import { ShieldCheck, KeyRound, Printer, Database } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db } from '../../services/firebase.ts';
import { QrSticker } from '../../components/QrSticker.tsx';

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
    adminSdkConfigured: boolean;
  };
  providers: Record<string, unknown>;
}

export function AdminPortalPage() {
  const { isAdmin, getIdToken } = useAuth();
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [counts, setCounts] = useState({
    users: 0,
    vehicles: 0,
    tags: 0,
    alerts: 0,
    orders: 0,
    orgs: 0,
  });
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [credentials, setCredentials] = useState<Array<Record<string, unknown>>>([]);

  const [batchCount, setBatchCount] = useState(2);
  const [batchType, setBatchType] = useState('physical_car');
  const [generatedCards, setGeneratedCards] = useState<GeneratedCard[]>([]);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d: HealthReport) => setHealth(d))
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
      onSnapshot(query(collection(db, 'auditLogs'), limit(20)), (s) =>
        setAuditLogs(s.docs.map((d) => d.data()))
      ),
      onSnapshot(query(collection(db, 'tagActivationCredentials'), limit(20)), (s) =>
        setCredentials(s.docs.map((d) => d.data()))
      ),
    ];
    return () => unsubs.forEach((u) => u());
  }, [isAdmin]);

  const handleBulkGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Sign in required');
      const res = await fetch('/api/admin/tags/bulk-generate', {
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
      const data = (await res.json()) as {
        cards?: GeneratedCard[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Bulk generation failed');
      setGeneratedCards(data.cards || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation error');
    } finally {
      setGenerating(false);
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
      <div className="space-y-8">
        {/* Platform Analytics */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Customers', val: counts.users },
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

        {/* Bulk Physical Sticker & Sealed PIN Generator */}
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[#168B8B]" />
            <h2 className="font-display text-lg font-bold text-[#0B1D33]">
              Bulk Physical QR Sticker & Activation PIN Card Generator
            </h2>
          </div>
          <p className="text-xs text-[#64748B]">
            Generates serialized physical stickers and separate 12-character one-time activation PINs. Only salted HMAC hashes are stored in Firestore; raw PINs are displayed once for packaging print and never persisted.
          </p>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              {error}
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
              className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-5 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
            >
              <Printer className="h-4 w-4" />
              {generating ? 'Generating Batch...' : 'Generate Stickers & Sealed PINs'}
            </button>
          </form>

          {generatedCards.length > 0 && (
            <div className="grid grid-cols-1 gap-6 border-t border-[#E2E8F0] pt-6 md:grid-cols-2">
              {generatedCards.map((card) => (
                <div
                  key={card.tagId}
                  className="rounded-2xl border border-[#E2E8F0] bg-[#F5F7FA] p-5 flex flex-col items-center"
                >
                  <QrSticker
                    scanUrl={`${window.location.origin}/scan/${card.publicToken}`}
                    tagId={card.tagId}
                    size="sm"
                    showActions
                  />
                  <div className="mt-4 w-full rounded-xl border border-amber-200 bg-amber-50 p-3 text-center">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                      Separate Packaging Activation Card (One-Time Display)
                    </p>
                    <p className="mt-1 font-mono-tabular text-base font-extrabold text-[#0B1D33]">
                      {card.activationPinFormatted}
                    </p>
                    <p className="mt-1 font-mono-tabular text-[11px] text-[#64748B]">
                      Tag ID: {card.tagId}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Activation Credential Status Monitor (Never Exposes Plaintext PINs) */}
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

          {/* Firebase & Provider Readiness */}
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Database className="h-5 w-5 text-[#168B8B]" />
              <h3 className="font-display text-base font-bold text-[#0B1D33]">
                Firebase & Integration Status Report
              </h3>
            </div>
            {health && (
              <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4 text-xs">
                <p>
                  Project ID: <strong className="font-mono-tabular">{health.firebase.projectId}</strong>
                </p>
                <p>
                  Database ID: <strong className="font-mono-tabular">{health.firebase.databaseId}</strong>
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
      </div>
    </DashboardLayout>
  );
}
