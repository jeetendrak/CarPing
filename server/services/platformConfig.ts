import { getAdminDb } from '../configuration/firebaseConfig.ts';
import {
  SERVER_TIMESTAMP_SENTINEL,
  commitWrites,
  getDocByPath,
} from '../repositories/firestoreBridge.ts';
import { sanitizeText } from './securityService.ts';
import type {
  AdminPaymentGatewayConfig,
  FeatureFlagKey,
  FeatureFlagsConfig,
  PaymentGatewayId,
  PaymentGatewayMode,
  PublicPaymentGatewayInfo,
} from '../../src/types/index.ts';

export const DEFAULT_FEATURE_FLAGS: FeatureFlagsConfig = {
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

export const FEATURE_FLAG_CATALOG: Array<{
  key: FeatureFlagKey;
  label: string;
  description: string;
  category:
    | 'Commerce & QR Tags'
    | 'Alerts & Communication'
    | 'Family, Societies & Fleet'
    | 'Owner Tools & Localization';
}> = [
  {
    key: 'storeOrders',
    label: 'Online QR Store & Checkout',
    description:
      'Enables the public Order QR store, header Order QR CTA, and My Orders & Invoices page.',
    category: 'Commerce & QR Tags',
  },
  {
    key: 'digitalQrGeneration',
    label: 'Instant Digital QR Generation',
    description:
      'Allows vehicle owners to generate digital QR tags directly from Vehicles & QR Tags pages.',
    category: 'Commerce & QR Tags',
  },
  {
    key: 'physicalStickerActivation',
    label: 'Physical Sticker PIN Activation',
    description:
      'Enables the /activate-tag flow for claiming printed CarPing QR stickers with a 12-character PIN.',
    category: 'Commerce & QR Tags',
  },
  {
    key: 'anonymousChat',
    label: 'Anonymous Two-Way Chat',
    description:
      'Enables live anonymous chat threads between visitors who scan a QR tag and the vehicle owner.',
    category: 'Alerts & Communication',
  },
  {
    key: 'maskedCalling',
    label: 'Privacy Masked Calling',
    description:
      'Displays the Masked Call option on public QR scan pages and vehicle privacy toggles.',
    category: 'Alerts & Communication',
  },
  {
    key: 'emergencyAlerts',
    label: 'Emergency Alerts & Contacts',
    description:
      'Enables high-priority emergency escalation on QR scans and the owner Emergency Contacts vault.',
    category: 'Alerts & Communication',
  },
  {
    key: 'soundAndPopupNotifications',
    label: 'In-App Sound & Alert Popups',
    description:
      'Controls real-time audio chimes and instant popup overlays for new parking alerts and chat replies.',
    category: 'Alerts & Communication',
  },
  {
    key: 'familySharing',
    label: 'Family & Household Sharing',
    description:
      'Allows primary owners to invite household co-managers and alert responders to share vehicle access.',
    category: 'Family, Societies & Fleet',
  },
  {
    key: 'organizationPortal',
    label: 'Society, Office & Fleet Workspace',
    description:
      'Enables the /organization portal for housing societies, tech parks, and fleet operators.',
    category: 'Family, Societies & Fleet',
  },
  {
    key: 'societyDirectoryAutocomplete',
    label: 'Society Directory Suggestions & Requests',
    description:
      'Enables Pune/city society autocomplete and unlisted society submission requests to Admin.',
    category: 'Family, Societies & Fleet',
  },
  {
    key: 'guardIncidentPortal',
    label: 'Security Guard Incident Portal',
    description:
      'Enables the Security Guard Incident Reporting tab inside the Society / Organization workspace.',
    category: 'Family, Societies & Fleet',
  },
  {
    key: 'vehicleDocumentsVault',
    label: 'Vehicle Document & Expiry Vault',
    description:
      'Enables Insurance, PUC, RC, and Permit expiry tracking and 30/15/7/1-day reminders.',
    category: 'Owner Tools & Localization',
  },
  {
    key: 'multiLanguageSwitcher',
    label: 'Multi-Language Switcher (EN / HI / MR)',
    description:
      'Shows English, Hindi, and Marathi language selectors across public pages and owner settings.',
    category: 'Owner Tools & Localization',
  },
];

export const PAYMENT_GATEWAY_META: Record<
  PaymentGatewayId,
  {
    name: string;
    tagline: string;
    idLabel: string;
    secretLabel: string;
    supportsWebhookSecret: boolean;
    supportsSdk: boolean;
    webhookPath?: string;
    defaultEnabled: boolean;
  }
> = {
  razorpay: {
    name: 'Razorpay',
    tagline: 'UPI, Credit/Debit Cards, NetBanking & Wallets',
    idLabel: 'Razorpay Key ID (rzp_test_... / rzp_live_...)',
    secretLabel: 'Razorpay Key Secret',
    supportsWebhookSecret: true,
    supportsSdk: true,
    webhookPath: '/api/webhooks/razorpay',
    defaultEnabled: true,
  },
  cashfree: {
    name: 'Cashfree Payments',
    tagline: 'UPI Intent, Cards, NetBanking & Instant Checkout',
    idLabel: 'Cashfree App ID / Client ID',
    secretLabel: 'Cashfree Secret Key',
    supportsWebhookSecret: true,
    supportsSdk: true,
    webhookPath: '/api/webhooks/cashfree',
    defaultEnabled: true,
  },
  easebuzz: {
    name: 'Easebuzz',
    tagline: 'Hosted Payment Page, UPI, Cards & NetBanking',
    idLabel: 'Easebuzz Merchant Key',
    secretLabel: 'Easebuzz Salt Key',
    supportsWebhookSecret: false,
    supportsSdk: false,
    defaultEnabled: true,
  },
  google_upi: {
    name: 'Google Pay / Direct UPI',
    tagline: 'Scan Dynamic UPI QR or Open Google Pay / UPI App',
    idLabel: 'Merchant UPI ID (VPA, e.g. carping@okaxis)',
    secretLabel: 'Merchant / Gateway API Key (Optional)',
    supportsWebhookSecret: false,
    supportsSdk: false,
    defaultEnabled: true,
  },
};

export interface StoredGatewayEntry {
  gatewayId: PaymentGatewayId;
  enabled: boolean;
  mode: PaymentGatewayMode;
  primaryId: string;
  secretKey: string;
  webhookSecret: string;
  secondaryName: string;
  merchantCode: string;
  updatedAt?: string;
  updatedBy?: string;
}

export type StoredGatewayMap = Record<PaymentGatewayId, StoredGatewayEntry>;

let cachedFlags: FeatureFlagsConfig | null = null;
let cachedFlagsAt = 0;

let cachedGateways: StoredGatewayMap | null = null;
let cachedGatewaysAt = 0;
let memoryFallbackSecrets: Partial<StoredGatewayMap> | null = null;

const CONFIG_CACHE_TTL_MS = 15_000;

export function invalidateFeatureFlagsCache() {
  cachedFlags = null;
  cachedFlagsAt = 0;
}

export function invalidatePaymentGatewaysCache() {
  cachedGateways = null;
  cachedGatewaysAt = 0;
}

export function maskSecret(value: string): string {
  const clean = value.trim();
  if (!clean) return '';
  if (clean.length <= 4) return '••••';
  return `••••••••${clean.slice(-4)}`;
}

export async function getFeatureFlags(idToken?: string): Promise<FeatureFlagsConfig> {
  const now = Date.now();
  if (cachedFlags && now - cachedFlagsAt < CONFIG_CACHE_TTL_MS) {
    return cachedFlags;
  }

  try {
    const doc = await getDocByPath(
      'applicationSettings/feature_flags',
      getAdminDb() ? undefined : idToken
    );
    const merged: FeatureFlagsConfig = { ...DEFAULT_FEATURE_FLAGS };
    const storedFlags =
      doc && typeof doc.flags === 'object' && doc.flags
        ? (doc.flags as Record<string, unknown>)
        : (doc as Record<string, unknown> | null);

    if (storedFlags) {
      for (const key of Object.keys(DEFAULT_FEATURE_FLAGS) as FeatureFlagKey[]) {
        if (typeof storedFlags[key] === 'boolean') {
          merged[key] = storedFlags[key] as boolean;
        }
      }
    }

    cachedFlags = merged;
    cachedFlagsAt = now;
    return merged;
  } catch (err) {
    console.warn(
      '[CarPing] Failed to load feature_flags from Firestore; using defaults:',
      err instanceof Error ? err.message : String(err)
    );
    return { ...DEFAULT_FEATURE_FLAGS };
  }
}

export async function saveFeatureFlags(params: {
  updates: Partial<Record<FeatureFlagKey, boolean>>;
  actorUid: string;
  idToken?: string;
}): Promise<FeatureFlagsConfig> {
  const current = await getFeatureFlags(params.idToken);
  const next: FeatureFlagsConfig = { ...current };

  for (const key of Object.keys(DEFAULT_FEATURE_FLAGS) as FeatureFlagKey[]) {
    if (typeof params.updates[key] === 'boolean') {
      next[key] = Boolean(params.updates[key]);
    }
  }

  await commitWrites(
    [
      {
        docPath: 'applicationSettings/feature_flags',
        data: {
          settingsId: 'feature_flags',
          flags: next,
          updatedBy: params.actorUid,
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        },
      },
    ],
    getAdminDb() ? undefined : params.idToken
  );

  cachedFlags = next;
  cachedFlagsAt = Date.now();
  return next;
}

function getEnvGatewayDefaults(gatewayId: PaymentGatewayId): {
  primaryId: string;
  secretKey: string;
  webhookSecret: string;
  secondaryName: string;
  merchantCode: string;
} {
  switch (gatewayId) {
    case 'razorpay':
      return {
        primaryId: process.env.RAZORPAY_KEY_ID || '',
        secretKey: process.env.RAZORPAY_KEY_SECRET || '',
        webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
        secondaryName: 'CarPing India',
        merchantCode: '',
      };
    case 'cashfree':
      return {
        primaryId: process.env.CASHFREE_APP_ID || '',
        secretKey: process.env.CASHFREE_SECRET_KEY || '',
        webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || '',
        secondaryName: 'CarPing India',
        merchantCode: '',
      };
    case 'easebuzz':
      return {
        primaryId: process.env.EASEBUZZ_KEY || '',
        secretKey: process.env.EASEBUZZ_SALT || '',
        webhookSecret: '',
        secondaryName: 'CarPing India',
        merchantCode: '',
      };
    case 'google_upi':
      return {
        primaryId: process.env.GOOGLE_UPI_VPA || '',
        secretKey: process.env.GOOGLE_UPI_GATEWAY_KEY || '',
        webhookSecret: '',
        secondaryName: process.env.GOOGLE_UPI_MERCHANT_NAME || 'CarPing India',
        merchantCode: process.env.GOOGLE_UPI_MERCHANT_CODE || '5999',
      };
  }
}

export async function getRuntimePaymentGateways(
  idToken?: string
): Promise<StoredGatewayMap> {
  const now = Date.now();
  if (cachedGateways && now - cachedGatewaysAt < CONFIG_CACHE_TTL_MS) {
    return cachedGateways;
  }

  let secretDoc: Record<string, unknown> | null = null;
  let publicDoc: Record<string, unknown> | null = null;

  try {
    if (getAdminDb()) {
      [secretDoc, publicDoc] = await Promise.all([
        getDocByPath('serverSecrets/payment_gateways'),
        getDocByPath('applicationSettings/payment_gateways'),
      ]);
    } else {
      publicDoc = await getDocByPath('applicationSettings/payment_gateways', idToken);
    }
  } catch (err) {
    console.warn(
      '[CarPing] Failed to load payment_gateways from Firestore; using env/memory fallback:',
      err instanceof Error ? err.message : String(err)
    );
  }

  const secretMap =
    secretDoc && typeof secretDoc.gateways === 'object' && secretDoc.gateways
      ? (secretDoc.gateways as Record<string, Record<string, unknown>>)
      : {};
  const publicMap =
    publicDoc && typeof publicDoc.gateways === 'object' && publicDoc.gateways
      ? (publicDoc.gateways as Record<string, Record<string, unknown>>)
      : {};

  const out = {} as StoredGatewayMap;
  for (const id of Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]) {
    const meta = PAYMENT_GATEWAY_META[id];
    const envDef = getEnvGatewayDefaults(id);
    const sEntry = secretMap[id] || {};
    const pEntry = publicMap[id] || {};
    const memEntry = memoryFallbackSecrets?.[id];

    const primaryId =
      sanitizeText(sEntry.primaryId, 160) ||
      sanitizeText(memEntry?.primaryId, 160) ||
      sanitizeText(
        (pEntry.publicConfig as Record<string, unknown> | undefined)?.keyId ||
          (pEntry.publicConfig as Record<string, unknown> | undefined)?.upiId,
        160
      ) ||
      envDef.primaryId;

    const secretKey =
      sanitizeText(sEntry.secretKey, 240) ||
      sanitizeText(memEntry?.secretKey, 240) ||
      envDef.secretKey;

    const webhookSecret =
      sanitizeText(sEntry.webhookSecret, 240) ||
      sanitizeText(memEntry?.webhookSecret, 240) ||
      envDef.webhookSecret;

    const secondaryName =
      sanitizeText(sEntry.secondaryName, 120) ||
      sanitizeText(memEntry?.secondaryName, 120) ||
      sanitizeText(
        (pEntry.publicConfig as Record<string, unknown> | undefined)?.merchantName,
        120
      ) ||
      envDef.secondaryName;

    const merchantCode =
      sanitizeText(sEntry.merchantCode, 20) ||
      sanitizeText(memEntry?.merchantCode, 20) ||
      sanitizeText(
        (pEntry.publicConfig as Record<string, unknown> | undefined)?.merchantCode,
        20
      ) ||
      envDef.merchantCode;

    const enabled =
      typeof sEntry.enabled === 'boolean'
        ? sEntry.enabled
        : typeof pEntry.enabled === 'boolean'
          ? pEntry.enabled
          : typeof memEntry?.enabled === 'boolean'
            ? memEntry.enabled
            : meta.defaultEnabled;

    const rawMode = sEntry.mode || pEntry.mode || memEntry?.mode;
    const mode: PaymentGatewayMode = rawMode === 'live' ? 'live' : 'sandbox';

    out[id] = {
      gatewayId: id,
      enabled,
      mode,
      primaryId,
      secretKey,
      webhookSecret,
      secondaryName,
      merchantCode,
      updatedAt:
        typeof sEntry.updatedAt === 'string'
          ? sEntry.updatedAt
          : typeof pEntry.updatedAt === 'string'
            ? pEntry.updatedAt
            : undefined,
      updatedBy:
        typeof sEntry.updatedBy === 'string'
          ? sEntry.updatedBy
          : typeof pEntry.updatedBy === 'string'
            ? pEntry.updatedBy
            : undefined,
    };
  }

  cachedGateways = out;
  cachedGatewaysAt = now;
  return out;
}

export function isGatewayConfigured(entry: StoredGatewayEntry): boolean {
  if (entry.gatewayId === 'google_upi') {
    return Boolean(entry.primaryId && entry.primaryId.includes('@'));
  }
  return Boolean(entry.primaryId && entry.secretKey);
}

export function buildPublicGatewayList(
  map: StoredGatewayMap
): PublicPaymentGatewayInfo[] {
  return (Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]).map((id) => {
    const meta = PAYMENT_GATEWAY_META[id];
    const entry = map[id];
    const configured = isGatewayConfigured(entry);
    return {
      gatewayId: id,
      name: meta.name,
      tagline: meta.tagline,
      enabled: entry.enabled,
      mode: entry.mode,
      configured,
      supportsSdk: meta.supportsSdk,
      publicConfig:
        id === 'razorpay'
          ? { keyId: configured ? entry.primaryId : undefined }
          : id === 'google_upi'
            ? {
                upiId: entry.primaryId || undefined,
                merchantName: entry.secondaryName || 'CarPing India',
                merchantCode: entry.merchantCode || '5999',
              }
            : {},
    };
  });
}

export function buildAdminGatewayList(
  map: StoredGatewayMap
): AdminPaymentGatewayConfig[] {
  return (Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]).map((id) => {
    const meta = PAYMENT_GATEWAY_META[id];
    const entry = map[id];
    const envDef = getEnvGatewayDefaults(id);
    const configured = isGatewayConfigured(entry);
    return {
      gatewayId: id,
      name: meta.name,
      tagline: meta.tagline,
      enabled: entry.enabled,
      mode: entry.mode,
      configured,
      idLabel: meta.idLabel,
      secretLabel: meta.secretLabel,
      supportsWebhookSecret: meta.supportsWebhookSecret,
      primaryId: entry.primaryId,
      secondaryName: entry.secondaryName,
      merchantCode: entry.merchantCode,
      hasSecret: Boolean(entry.secretKey),
      secretMasked: maskSecret(entry.secretKey),
      hasWebhookSecret: Boolean(entry.webhookSecret),
      webhookSecretMasked: maskSecret(entry.webhookSecret),
      webhookPath: meta.webhookPath,
      envFallbackActive: Boolean(
        !configured && (envDef.primaryId || envDef.secretKey)
      ),
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
    };
  });
}

export interface GatewayUpdateInput {
  gatewayId: PaymentGatewayId;
  enabled?: boolean;
  mode?: PaymentGatewayMode;
  primaryId?: string;
  secretKey?: string;
  clearSecretKey?: boolean;
  webhookSecret?: string;
  clearWebhookSecret?: boolean;
  secondaryName?: string;
  merchantCode?: string;
}

export async function savePaymentGatewayConfigs(params: {
  updates: GatewayUpdateInput[];
  actorUid: string;
  idToken?: string;
}): Promise<StoredGatewayMap> {
  const current = await getRuntimePaymentGateways(params.idToken);
  const next: StoredGatewayMap = { ...current };
  const nowIso = new Date().toISOString();

  for (const upd of params.updates) {
    const id = upd.gatewayId;
    if (!(id in PAYMENT_GATEWAY_META)) continue;
    const prev = current[id];

    const nextSecret = upd.clearSecretKey
      ? ''
      : typeof upd.secretKey === 'string' && upd.secretKey.trim()
        ? sanitizeText(upd.secretKey, 240)
        : prev.secretKey;

    const nextWebhookSecret = upd.clearWebhookSecret
      ? ''
      : typeof upd.webhookSecret === 'string' && upd.webhookSecret.trim()
        ? sanitizeText(upd.webhookSecret, 240)
        : prev.webhookSecret;

    next[id] = {
      gatewayId: id,
      enabled: typeof upd.enabled === 'boolean' ? upd.enabled : prev.enabled,
      mode: upd.mode === 'live' ? 'live' : upd.mode === 'sandbox' ? 'sandbox' : prev.mode,
      primaryId:
        typeof upd.primaryId === 'string'
          ? sanitizeText(upd.primaryId, 160)
          : prev.primaryId,
      secretKey: nextSecret,
      webhookSecret: nextWebhookSecret,
      secondaryName:
        typeof upd.secondaryName === 'string'
          ? sanitizeText(upd.secondaryName, 120)
          : prev.secondaryName,
      merchantCode:
        typeof upd.merchantCode === 'string'
          ? sanitizeText(upd.merchantCode, 20)
          : prev.merchantCode,
      updatedAt: nowIso,
      updatedBy: params.actorUid,
    };
  }

  // Persist non-secret summary to applicationSettings/payment_gateways
  const publicGatewaysRecord: Record<string, unknown> = {};
  for (const pub of buildPublicGatewayList(next)) {
    publicGatewaysRecord[pub.gatewayId] = {
      ...pub,
      updatedAt: next[pub.gatewayId].updatedAt || nowIso,
    };
  }

  const writes: Array<{ docPath: string; data: Record<string, unknown> }> = [
    {
      docPath: 'applicationSettings/payment_gateways',
      data: {
        settingsId: 'payment_gateways',
        gateways: publicGatewaysRecord,
        updatedBy: params.actorUid,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      },
    },
  ];

  if (getAdminDb()) {
    writes.push({
      docPath: 'serverSecrets/payment_gateways',
      data: {
        secretId: 'payment_gateways',
        gateways: next,
        updatedBy: params.actorUid,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      },
    });
    await commitWrites(writes);
  } else {
    memoryFallbackSecrets = next;
    await commitWrites(writes, params.idToken);
  }

  cachedGateways = next;
  cachedGatewaysAt = Date.now();
  return next;
}
