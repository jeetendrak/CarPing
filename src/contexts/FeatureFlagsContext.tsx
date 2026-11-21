import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../services/firebase.ts';
import { apiFetch, isJsonResponse, parseJsonResponse } from '../services/apiClient.ts';
import type { FeatureFlagKey, FeatureFlagsConfig } from '../types/index.ts';

export const DEFAULT_CLIENT_FEATURE_FLAGS: FeatureFlagsConfig = {
  storeOrders: true,
  digitalQrGeneration: true,
  physicalStickerActivation: true,
  anonymousChat: true,
  maskedCalling: true,
  emergencyAlerts: true,
  soundAndPopupNotifications: true,
  familySharing: true,
  organizationPortal: true,
  societyDirectoryAutocomplete: true,
  guardIncidentPortal: true,
  vehicleDocumentsVault: true,
  multiLanguageSwitcher: true,
};

interface FeatureFlagsContextValue {
  flags: FeatureFlagsConfig;
  loading: boolean;
  isEnabled: (key: FeatureFlagKey) => boolean;
  refreshFlags: () => Promise<void>;
}

const FeatureFlagsContext = createContext<FeatureFlagsContextValue>({
  flags: DEFAULT_CLIENT_FEATURE_FLAGS,
  loading: false,
  isEnabled: () => true,
  refreshFlags: async () => {},
});

function mergeFlagsPayload(raw: unknown): FeatureFlagsConfig {
  const next: FeatureFlagsConfig = { ...DEFAULT_CLIENT_FEATURE_FLAGS };
  if (!raw || typeof raw !== 'object') return next;
  const obj = raw as Record<string, unknown>;
  const source =
    obj.flags && typeof obj.flags === 'object'
      ? (obj.flags as Record<string, unknown>)
      : obj;
  for (const key of Object.keys(DEFAULT_CLIENT_FEATURE_FLAGS) as FeatureFlagKey[]) {
    if (typeof source[key] === 'boolean') {
      next[key] = source[key] as boolean;
    }
  }
  return next;
}

export function FeatureFlagsProvider({ children }: { children: React.ReactNode }) {
  const [flags, setFlags] = useState<FeatureFlagsConfig>(DEFAULT_CLIENT_FEATURE_FLAGS);
  const [loading, setLoading] = useState(true);

  const refreshFlags = useCallback(async () => {
    try {
      const res = await apiFetch('/api/feature-flags');
      if (res.ok && isJsonResponse(res)) {
        const data = await parseJsonResponse<{ flags?: unknown }>(res);
        setFlags(mergeFlagsPayload(data.flags ?? data));
      }
    } catch {
      // Ignore network error; Firestore listener or defaults apply
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshFlags();

    const unsub = onSnapshot(
      doc(db, 'applicationSettings', 'feature_flags'),
      (snap) => {
        if (snap.exists()) {
          setFlags(mergeFlagsPayload(snap.data()));
        }
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    return () => unsub();
  }, [refreshFlags]);

  const isEnabled = useCallback(
    (key: FeatureFlagKey) => flags[key] !== false,
    [flags]
  );

  return (
    <FeatureFlagsContext.Provider value={{ flags, loading, isEnabled, refreshFlags }}>
      {children}
    </FeatureFlagsContext.Provider>
  );
}

export function useFeatureFlags() {
  return useContext(FeatureFlagsContext);
}
