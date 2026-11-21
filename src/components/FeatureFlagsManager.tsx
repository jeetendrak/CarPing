import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../contexts/FeatureFlagsContext.tsx';
import { apiFetch, parseJsonResponse } from '../services/apiClient.ts';
import type { FeatureFlagKey, FeatureFlagsConfig } from '../types/index.ts';

interface FlagCatalogItem {
  key: FeatureFlagKey;
  label: string;
  description: string;
  category: string;
}

const CATEGORIES_ORDER = [
  'Commerce & QR Tags',
  'Alerts & Communication',
  'Family, Societies & Fleet',
  'Owner Tools & Localization',
];

export const FeatureFlagsManager: React.FC = () => {
  const { getIdToken } = useAuth();
  const { flags: liveFlags, refreshFlags } = useFeatureFlags();
  const [catalog, setCatalog] = useState<FlagCatalogItem[]>([]);
  const [draft, setDraft] = useState<FeatureFlagsConfig>(liveFlags);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const loadFlags = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const res = await apiFetch('/api/admin/feature-flags', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseJsonResponse<{
        flags?: FeatureFlagsConfig;
        catalog?: FlagCatalogItem[];
        error?: string;
      }>(res);
      if (!res.ok || !data.flags) {
        throw new Error(data.error || 'Failed to load feature flags');
      }
      setDraft(data.flags);
      if (Array.isArray(data.catalog)) {
        setCatalog(data.catalog);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch feature flags');
    } finally {
      setLoading(false);
    }
  }, [getIdToken]);

  useEffect(() => {
    void loadFlags();
  }, [loadFlags]);

  const toggleFlag = (key: FeatureFlagKey) => {
    setDraft((prev) => ({ ...prev, [key]: !prev[key] }));
    setSuccessMsg('');
  };

  const handleEnableAll = () => {
    const next = { ...draft };
    for (const item of catalog) {
      next[item.key] = true;
    }
    setDraft(next);
    setSuccessMsg('');
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSuccessMsg('');
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication required');
      const res = await apiFetch('/api/admin/feature-flags', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ flags: draft }),
      });
      const data = await parseJsonResponse<{
        flags?: FeatureFlagsConfig;
        error?: string;
      }>(res);
      if (!res.ok || !data.flags) {
        throw new Error(data.error || 'Failed to save feature flags');
      }
      setDraft(data.flags);
      await refreshFlags();
      setSuccessMsg(
        'Feature flags saved and synced across navigation, checkout, and dashboard modules.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const enabledCount = Object.values(draft).filter(Boolean).length;
  const totalCount = catalog.length || Object.keys(draft).length;

  const grouped = CATEGORIES_ORDER.map((category) => ({
    category,
    items: catalog.filter((item) => item.category === category),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-amber-500" />
            <h2 className="text-lg font-extrabold text-slate-900">
              Application Feature Flags
            </h2>
            <span className="rounded-lg bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
              {enabledCount} / {totalCount} Active
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Turn entire CarPing modules ON or OFF dynamically. Disabled modules are hidden from user navigation, guarded at route level, and blocked on API endpoints.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadFlags()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleEnableAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Enable All Defaults
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Feature Flags'}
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

      {loading && catalog.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Loading platform feature flags...
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => (
            <div
              key={group.category}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-sm font-extrabold uppercase tracking-wider text-slate-700">
                  {group.category}
                </h3>
                <span className="text-xs font-semibold text-slate-400">
                  {group.items.filter((i) => draft[i.key]).length} of{' '}
                  {group.items.length} enabled
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                {group.items.map((item) => {
                  const enabled = Boolean(draft[item.key]);
                  return (
                    <div
                      key={item.key}
                      className={`flex items-start justify-between gap-4 rounded-xl border p-4 transition ${
                        enabled
                          ? 'border-slate-200 bg-white'
                          : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {item.label}
                          </span>
                          <code className="hidden rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono text-slate-500 sm:inline">
                            {item.key}
                          </code>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-500">
                          {item.description}
                        </p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        onClick={() => toggleFlag(item.key)}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                          enabled
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                            : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                        }`}
                      >
                        {enabled ? (
                          <ToggleRight className="h-4 w-4" />
                        ) : (
                          <ToggleLeft className="h-4 w-4" />
                        )}
                        {enabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
