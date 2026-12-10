import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Webhook,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';
import {
  apiFetch,
  buildBackendEndpointUrl,
  parseJsonResponse,
} from '../services/apiClient.ts';
import type {
  AdminPaymentGatewayConfig,
  PaymentGatewayId,
  PaymentGatewayMode,
} from '../types/index.ts';

interface GatewayDraft {
  enabled: boolean;
  mode: PaymentGatewayMode;
  primaryId: string;
  secretKeyInput: string;
  clearSecretKey: boolean;
  webhookSecretInput: string;
  clearWebhookSecret: boolean;
  secondaryName: string;
  merchantCode: string;
}

const GATEWAY_ICONS: Record<PaymentGatewayId, React.ReactNode> = {
  razorpay: <CreditCard className="h-5 w-5 text-sky-600" />,
  cashfree: <ShieldCheck className="h-5 w-5 text-violet-600" />,
  easebuzz: <KeyRound className="h-5 w-5 text-emerald-600" />,
  google_upi: <Smartphone className="h-5 w-5 text-amber-600" />,
};

export const PaymentGatewaysManager: React.FC = () => {
  const { getIdToken } = useAuth();
  const [gateways, setGateways] = useState<AdminPaymentGatewayConfig[]>([]);
  const [activeGatewayId, setActiveGatewayId] = useState<PaymentGatewayId | null>(null);
  const [drafts, setDrafts] = useState<Record<string, GatewayDraft>>({});
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const loadGateways = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const res = await apiFetch('/api/admin/payment-gateways', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseJsonResponse<{
        gateways?: AdminPaymentGatewayConfig[];
        activeGatewayId?: PaymentGatewayId | null;
        error?: string;
      }>(res);
      if (!res.ok || !data.gateways) {
        throw new Error(data.error || 'Failed to load payment gateway configurations');
      }
      setGateways(data.gateways);
      setActiveGatewayId(data.activeGatewayId || data.gateways.find((g) => g.active)?.gatewayId || null);
      const initialDrafts: Record<string, GatewayDraft> = {};
      for (const gw of data.gateways) {
        initialDrafts[gw.gatewayId] = {
          enabled: gw.enabled,
          mode: gw.mode,
          primaryId: gw.primaryId || '',
          secretKeyInput: '',
          clearSecretKey: false,
          webhookSecretInput: '',
          clearWebhookSecret: false,
          secondaryName: gw.secondaryName || 'CarPing India',
          merchantCode: gw.merchantCode || '5999',
        };
      }
      setDrafts(initialDrafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load payment gateways');
    } finally {
      setLoading(false);
    }
  }, [getIdToken]);

  useEffect(() => {
    void loadGateways();
  }, [loadGateways]);

  const updateDraft = (id: PaymentGatewayId, patch: Partial<GatewayDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || {
          enabled: true,
          mode: 'sandbox',
          primaryId: '',
          secretKeyInput: '',
          clearSecretKey: false,
          webhookSecretInput: '',
          clearWebhookSecret: false,
          secondaryName: 'CarPing India',
          merchantCode: '5999',
        }),
        ...patch,
      },
    }));
  };

  const buildUpdatePayload = (gwId: PaymentGatewayId) => {
    const d = drafts[gwId];
    if (!d) return null;
    return {
      gatewayId: gwId,
      mode: d.mode,
      primaryId: d.primaryId.trim(),
      ...(d.clearSecretKey
        ? { clearSecretKey: true }
        : d.secretKeyInput.trim()
          ? { secretKey: d.secretKeyInput.trim() }
          : {}),
      ...(d.clearWebhookSecret
        ? { clearWebhookSecret: true }
        : d.webhookSecretInput.trim()
          ? { webhookSecret: d.webhookSecretInput.trim() }
          : {}),
      secondaryName: d.secondaryName.trim(),
      merchantCode: d.merchantCode.trim(),
    };
  };

  const handleSaveSingle = async (gwId: PaymentGatewayId) => {
    const payload = buildUpdatePayload(gwId);
    if (!payload) return;
    setSavingId(gwId);
    setError('');
    setSuccessMsg('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const res = await apiFetch('/api/admin/payment-gateways', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ gateways: [payload] }),
      });
      const data = await parseJsonResponse<{
        gateways?: AdminPaymentGatewayConfig[];
        error?: string;
      }>(res);
      if (!res.ok || !data.gateways) {
        throw new Error(data.error || 'Failed to save gateway configuration');
      }
      setGateways(data.gateways);
      const updated = data.gateways.find((g) => g.gatewayId === gwId);
      if (updated) {
        updateDraft(gwId, {
          enabled: updated.enabled,
          mode: updated.mode,
          primaryId: updated.primaryId || '',
          secretKeyInput: '',
          clearSecretKey: false,
          webhookSecretInput: '',
          clearWebhookSecret: false,
          secondaryName: updated.secondaryName || 'CarPing India',
          merchantCode: updated.merchantCode || '5999',
        });
      }
      setSuccessMsg(`${updated?.name || gwId} settings saved securely.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingId(null);
    }
  };

  const handleActivateGateway = async (gw: AdminPaymentGatewayConfig) => {
    if (!gw.configured) {
      setError(`${gw.name} has no valid credentials and cannot be activated.`);
      return;
    }
    const confirmed = window.confirm(
      `Activate ${gw.name}? New checkout orders will use this gateway. Existing pending orders will keep their original gateway and environment mode.`
    );
    if (!confirmed) return;
    setSavingId(gw.gatewayId);
    setError('');
    setSuccessMsg('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const payload = buildUpdatePayload(gw.gatewayId);
      const res = await apiFetch('/api/admin/payment-gateways', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          activeGatewayId: gw.gatewayId,
          gateways: payload ? [payload] : [{ gatewayId: gw.gatewayId }],
        }),
      });
      const data = await parseJsonResponse<{
        gateways?: AdminPaymentGatewayConfig[];
        activeGatewayId?: PaymentGatewayId | null;
        error?: string;
      }>(res);
      if (!res.ok || !data.gateways) {
        throw new Error(data.error || 'Failed to activate gateway');
      }
      setGateways(data.gateways);
      setActiveGatewayId(data.activeGatewayId || gw.gatewayId);
      setSuccessMsg(`${gw.name} is now the active payment gateway.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveAll = async () => {
    setSavingAll(true);
    setError('');
    setSuccessMsg('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const payloadList = gateways
        .map((g) => buildUpdatePayload(g.gatewayId))
        .filter(Boolean);
      const res = await apiFetch('/api/admin/payment-gateways', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ gateways: payloadList }),
      });
      const data = await parseJsonResponse<{
        gateways?: AdminPaymentGatewayConfig[];
        error?: string;
      }>(res);
      if (!res.ok || !data.gateways) {
        throw new Error(data.error || 'Failed to save all gateway configurations');
      }
      setGateways(data.gateways);
      const nextDrafts: Record<string, GatewayDraft> = {};
      for (const gw of data.gateways) {
        nextDrafts[gw.gatewayId] = {
          enabled: gw.enabled,
          mode: gw.mode,
          primaryId: gw.primaryId || '',
          secretKeyInput: '',
          clearSecretKey: false,
          webhookSecretInput: '',
          clearWebhookSecret: false,
          secondaryName: gw.secondaryName || 'CarPing India',
          merchantCode: gw.merchantCode || '5999',
        };
      }
      setDrafts(nextDrafts);
      setSuccessMsg('All payment gateway configurations saved and applied to checkout.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configurations');
    } finally {
      setSavingAll(false);
    }
  };

  const activeGateway = gateways.find((g) => g.gatewayId === activeGatewayId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-extrabold text-slate-900">
              Payment Gateways Configuration
            </h2>
            <span className="rounded-lg bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
              {activeGateway ? `Active: ${activeGateway.name}` : 'No active gateway'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Configure Merchant IDs, Secret Keys, and Sandbox/Live environments. Exactly one configured gateway is active for new checkouts; backups remain switchable without re-entering credentials.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadGateways()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAll()}
            disabled={savingAll || loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {savingAll ? 'Saving All...' : 'Save All Gateways'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          {successMsg}
        </div>
      )}

      {loading && gateways.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Loading payment gateway configurations...
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {gateways.map((gw) => {
            const draft = drafts[gw.gatewayId];
            if (!draft) return null;
            const showSecret = Boolean(showSecrets[gw.gatewayId]);
            const isSaving = savingId === gw.gatewayId;

            return (
              <div
                key={gw.gatewayId}
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  draft.enabled
                    ? 'border-slate-200 bg-white shadow-sm'
                    : 'border-slate-200 bg-slate-50/70 opacity-85'
                }`}
              >
                <div className="space-y-4">
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div className="flex items-start gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100">
                        {GATEWAY_ICONS[gw.gatewayId]}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-extrabold text-slate-900">
                            {gw.name}
                          </h3>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                              gw.configured
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {gw.configured ? 'Credentials Ready' : 'Test / Unconfigured'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">{gw.tagline}</p>
                      </div>
                    </div>

                    {activeGatewayId === gw.gatewayId ? (
                      <span className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white">
                        <span className="h-2 w-2 rounded-full bg-white" />
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleActivateGateway(gw)}
                        disabled={isSaving || !gw.configured}
                        className="shrink-0 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Activate backup
                      </button>
                    )}
                  </div>

                  {/* Mode Selector */}
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3.5 py-2.5">
                    <span className="text-xs font-bold text-slate-700">
                      Environment Mode
                    </span>
                    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                      {(['sandbox', 'live'] as PaymentGatewayMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => updateDraft(gw.gatewayId, { mode: m })}
                          className={`rounded-md px-3 py-1 text-xs font-bold capitalize transition ${
                            draft.mode === m
                              ? m === 'live'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-900 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Primary ID / Key / VPA */}
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      {gw.idLabel}
                    </label>
                    <input
                      type="text"
                      value={draft.primaryId}
                      onChange={(e) =>
                        updateDraft(gw.gatewayId, { primaryId: e.target.value })
                      }
                      placeholder={
                        gw.gatewayId === 'google_upi'
                          ? 'e.g. carping@okaxis'
                          : 'Enter Merchant Key / App ID'
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  {/* Secret Key / Salt */}
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="text-xs font-bold text-slate-700">
                        {gw.secretLabel}
                      </label>
                      {gw.hasSecret && !draft.clearSecretKey && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                          <Lock className="h-3 w-3" />
                          Stored ({gw.secretMasked})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          type={showSecret ? 'text' : 'password'}
                          value={draft.secretKeyInput}
                          disabled={draft.clearSecretKey}
                          onChange={(e) =>
                            updateDraft(gw.gatewayId, {
                              secretKeyInput: e.target.value,
                              clearSecretKey: false,
                            })
                          }
                          placeholder={
                            gw.hasSecret
                              ? 'Leave blank to keep existing secret'
                              : 'Enter secret key / salt'
                          }
                          className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 pr-9 text-sm text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowSecrets((prev) => ({
                              ...prev,
                              [gw.gatewayId]: !prev[gw.gatewayId],
                            }))
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          title={showSecret ? 'Hide secret' : 'Show secret'}
                        >
                          {showSecret ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                      {gw.hasSecret && (
                        <button
                          type="button"
                          onClick={() =>
                            updateDraft(gw.gatewayId, {
                              clearSecretKey: !draft.clearSecretKey,
                              secretKeyInput: '',
                            })
                          }
                          className={`rounded-xl border px-2.5 py-2 text-xs font-bold ${
                            draft.clearSecretKey
                              ? 'border-red-300 bg-red-50 text-red-700'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {draft.clearSecretKey ? 'Will Clear' : 'Clear'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Google UPI extra fields */}
                  {gw.gatewayId === 'google_upi' && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Merchant Payee Name
                        </label>
                        <input
                          type="text"
                          value={draft.secondaryName}
                          onChange={(e) =>
                            updateDraft('google_upi', {
                              secondaryName: e.target.value,
                            })
                          }
                          placeholder="CarPing India"
                          className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          MCC (Merchant Code)
                        </label>
                        <div className="relative">
                          <QrCode className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                          <input
                            type="text"
                            value={draft.merchantCode}
                            onChange={(e) =>
                              updateDraft('google_upi', {
                                merchantCode: e.target.value,
                              })
                            }
                            placeholder="5999"
                            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Webhook Secret when supported */}
                  {gw.supportsWebhookSecret && (
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label className="inline-flex items-center gap-1 text-xs font-bold text-slate-700">
                          <Webhook className="h-3.5 w-3.5 text-slate-400" />
                          Webhook Secret
                        </label>
                        {gw.hasWebhookSecret && !draft.clearWebhookSecret && (
                          <span className="text-[11px] font-semibold text-emerald-700">
                            Stored ({gw.webhookSecretMasked})
                          </span>
                        )}
                      </div>
                      <input
                        type={showSecret ? 'text' : 'password'}
                        value={draft.webhookSecretInput}
                        onChange={(e) =>
                          updateDraft(gw.gatewayId, {
                            webhookSecretInput: e.target.value,
                            clearWebhookSecret: false,
                          })
                        }
                        placeholder={
                          gw.hasWebhookSecret
                            ? 'Leave blank to keep existing webhook secret'
                            : 'Enter webhook signing secret'
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      {gw.webhookPath && (
                        <p className="mt-1 text-[11px] text-slate-500">
                          Endpoint:{' '}
                          <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700">
                            {buildBackendEndpointUrl(gw.webhookPath)}
                          </code>
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Footer Save */}
                <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
                  <span className="text-[11px] text-slate-400">
                    {gw.updatedAt
                      ? `Updated ${new Date(gw.updatedAt).toLocaleString()}`
                      : 'Using server defaults'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleSaveSingle(gw.gatewayId)}
                    disabled={isSaving}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {isSaving ? 'Saving...' : `Save ${gw.name.split(' ')[0]}`}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
