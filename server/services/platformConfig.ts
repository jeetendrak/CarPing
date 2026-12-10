import crypto from 'node:crypto';
import { getAdminDb } from '../configuration/firebaseConfig.ts';
import {
  SERVER_TIMESTAMP_SENTINEL,
  commitWrites,
  getDocByPath,
  listCollectionByPath,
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
  credentialOverride?: 'none' | 'configured' | 'cleared';
  credentialVersion?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export type StoredGatewayMap = Record<PaymentGatewayId, StoredGatewayEntry>;

export type ActiveGatewayResolution =
  | { status: 'resolved'; gatewayId: PaymentGatewayId }
  | { status: 'none' }
  | { status: 'ambiguous'; gatewayIds: PaymentGatewayId[] };

export function resolveActiveGateway(params: {
  configuredActiveGatewayId?: unknown;
  gatewayEntries?: Partial<Record<PaymentGatewayId, { enabled?: unknown }>>;
}): ActiveGatewayResolution {
  const explicit = params.configuredActiveGatewayId;
  if (typeof explicit === 'string' && explicit in PAYMENT_GATEWAY_META) {
    const explicitId = explicit as PaymentGatewayId;
    if (
      params.gatewayEntries &&
      params.gatewayEntries[explicitId]?.enabled !== true
    ) {
      return { status: 'none' };
    }
    return { status: 'resolved', gatewayId: explicitId };
  }

  const enabledIds = (Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]).filter(
    (gatewayId) => params.gatewayEntries?.[gatewayId]?.enabled === true
  );
  if (enabledIds.length === 1) {
    return { status: 'resolved', gatewayId: enabledIds[0] };
  }
  if (enabledIds.length === 0) return { status: 'none' };
  return { status: 'ambiguous', gatewayIds: enabledIds };
}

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

export function isSuperAdminRole(role: unknown): boolean {
  return role === 'super_admin' || role === 'superadmin';
}

export class FeatureFlagsUnavailableError extends Error {
  constructor() {
    super('Platform feature configuration is temporarily unavailable.');
    this.name = 'FeatureFlagsUnavailableError';
  }
}

export async function loadFeatureFlags(
  readDocument: () => Promise<Record<string, unknown> | null>
): Promise<FeatureFlagsConfig> {
  let doc: Record<string, unknown> | null;
  try {
    doc = await readDocument();
  } catch {
    throw new FeatureFlagsUnavailableError();
  }

  const merged: FeatureFlagsConfig = { ...DEFAULT_FEATURE_FLAGS };
  const storedFlags =
    doc && typeof doc.flags === 'object' && doc.flags
      ? (doc.flags as Record<string, unknown>)
      : doc;
  if (storedFlags) {
    for (const key of Object.keys(DEFAULT_FEATURE_FLAGS) as FeatureFlagKey[]) {
      if (typeof storedFlags[key] === 'boolean') {
        merged[key] = storedFlags[key] as boolean;
      }
    }
  }
  return merged;
}

export async function getFeatureFlags(
  idToken?: string,
  options: { forceRefresh?: boolean } = {}
): Promise<FeatureFlagsConfig> {
  const now = Date.now();
  if (!options.forceRefresh && cachedFlags && now - cachedFlagsAt < CONFIG_CACHE_TTL_MS) {
    return cachedFlags;
  }

  try {
    const merged = await loadFeatureFlags(() => getDocByPath(
      'applicationSettings/feature_flags',
      getAdminDb() ? undefined : idToken
    ));

    cachedFlags = merged;
    cachedFlagsAt = now;
    return merged;
  } catch (err) {
    if (err instanceof FeatureFlagsUnavailableError) {
      console.warn('[CarPing] Feature flag configuration is unavailable.');
      throw err;
    }
    throw err;
  }
}

export async function saveFeatureFlags(params: {
  updates: Partial<Record<FeatureFlagKey, boolean>>;
  actorUid: string;
  idToken?: string;
}): Promise<FeatureFlagsConfig> {
  const current = await getFeatureFlags(params.idToken, { forceRefresh: true });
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
      sEntry.credentialOverride === 'cleared'
        ? ''
        : sEntry.credentialOverride === 'configured'
          ? sanitizeText(sEntry.primaryId, 160)
          : sanitizeText(sEntry.primaryId, 160) ||
            sanitizeText(memEntry?.primaryId, 160) ||
            sanitizeText(
              (pEntry.publicConfig as Record<string, unknown> | undefined)?.keyId ||
                (pEntry.publicConfig as Record<string, unknown> | undefined)?.upiId,
              160
            ) ||
            envDef.primaryId;

    const secretKey =
      sEntry.credentialOverride === 'cleared'
        ? ''
        : sEntry.credentialOverride === 'configured'
          ? sanitizeText(sEntry.secretKey, 240)
          : sanitizeText(sEntry.secretKey, 240) ||
            sanitizeText(memEntry?.secretKey, 240) ||
            envDef.secretKey;

    const webhookSecret =
      sEntry.credentialOverride === 'cleared'
        ? ''
        : sEntry.credentialOverride === 'configured'
          ? sanitizeText(sEntry.webhookSecret, 240)
          : sanitizeText(sEntry.webhookSecret, 240) ||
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
      credentialOverride:
        sEntry.credentialOverride === 'cleared'
          ? 'cleared'
          : sEntry.credentialOverride === 'configured'
            ? 'configured'
            : 'none',
      credentialVersion:
        typeof sEntry.credentialVersionId === 'string'
          ? sEntry.credentialVersionId
          : typeof sEntry.credentialVersion === 'string'
            ? sEntry.credentialVersion
          : createCredentialVersionId(id, {
              primaryId,
              secretKey,
              webhookSecret,
              secondaryName,
              merchantCode,
              mode,
            }),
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

export async function resolveRuntimeActiveGateway(
  idToken?: string
): Promise<ActiveGatewayResolution> {
  try {
    const [secretDoc, publicDoc, runtime] = await Promise.all([
      getAdminDb()
        ? getDocByPath('serverSecrets/payment_gateways')
        : Promise.resolve(null),
      getDocByPath('applicationSettings/payment_gateways', idToken),
      getRuntimePaymentGateways(idToken),
    ]);
    const explicit =
      secretDoc?.activeGatewayId ||
      publicDoc?.activeGatewayId ||
      undefined;
    const resolution = resolveActiveGateway({
      configuredActiveGatewayId: explicit,
      gatewayEntries: runtime,
    });
    if (
      resolution.status === 'resolved' &&
      !isGatewayConfigured(runtime[resolution.gatewayId])
    ) {
      return { status: 'none' };
    }
    return resolution;
  } catch {
    return { status: 'none' };
  }
}

export function isGatewayConfigured(entry: StoredGatewayEntry): boolean {
  if (entry.gatewayId === 'google_upi') {
    return Boolean(entry.primaryId && entry.primaryId.includes('@'));
  }
  return Boolean(entry.primaryId && entry.secretKey);
}

export function createCredentialVersionId(
  gatewayId: PaymentGatewayId,
  entry: Pick<
    StoredGatewayEntry,
    'primaryId' | 'secretKey' | 'webhookSecret' | 'secondaryName' | 'merchantCode' | 'mode'
  >
): string {
  return crypto
    .createHash('sha256')
    .update(
      `${gatewayId}|${entry.primaryId}|${entry.secretKey}|${entry.webhookSecret}|${entry.secondaryName}|${entry.merchantCode}|${entry.mode}`
    )
    .digest('hex')
    .slice(0, 24);
}

export function isPendingPaymentOrder(order: Record<string, unknown>): boolean {
  const paymentStatus = String(order.paymentStatus || 'pending');
  const fulfilmentStatus = String(order.fulfilmentStatus || 'pending');
  return (
    paymentStatus === 'pending' ||
    paymentStatus === 'authorized' ||
    paymentStatus === 'processing' ||
    ['pending', 'authorized', 'processing'].includes(fulfilmentStatus)
  ) && paymentStatus !== 'paid' && paymentStatus !== 'failed' && paymentStatus !== 'refunded';
}

export async function findOrdersDependingOnCredentialVersion(
  gatewayId: PaymentGatewayId,
  credentialVersionId: string,
  idToken?: string
): Promise<Array<Record<string, unknown>>> {
  const orders = await listCollectionByPath('orders', idToken);
  return orders.filter(
    (order) =>
      isPendingPaymentOrder(order) &&
      String(order.paymentGatewayId || order.selectedGateway || '') === gatewayId &&
      (
        String(order.credentialVersionId || order.credentialVersion || '') === credentialVersionId ||
        !String(order.credentialVersionId || order.credentialVersion || '')
      )
  );
}

export async function getCredentialsForOrder(
  gatewayId: PaymentGatewayId,
  credentialVersionId: string | undefined,
  idToken?: string
): Promise<StoredGatewayEntry | null> {
  if (!credentialVersionId) return null;
  const secretDoc = getAdminDb()
    ? await getDocByPath('serverSecrets/payment_gateways')
    : await getDocByPath('serverSecrets/payment_gateways', idToken);
  const versions =
    secretDoc?.credentialVersions &&
    typeof secretDoc.credentialVersions === 'object'
      ? (secretDoc.credentialVersions as Record<string, Record<string, unknown>>)
      : {};
  const gatewayVersions =
    versions[gatewayId] && typeof versions[gatewayId] === 'object'
      ? versions[gatewayId]
      : {};
  const stored = gatewayVersions[credentialVersionId];
  if (!stored || typeof stored !== 'object') return null;
  const storedEntry = stored as Record<string, unknown>;
  return {
    gatewayId,
    enabled: storedEntry.enabled !== false,
    mode: storedEntry.mode === 'live' ? 'live' : 'sandbox',
    primaryId: sanitizeText(storedEntry.primaryId, 160),
    secretKey: sanitizeText(storedEntry.secretKey, 240),
    webhookSecret: sanitizeText(storedEntry.webhookSecret, 240),
    secondaryName: sanitizeText(storedEntry.secondaryName, 120),
    merchantCode: sanitizeText(storedEntry.merchantCode, 20),
    credentialVersion: credentialVersionId,
  };
}

export async function ensureCredentialVersionPersisted(params: {
  gatewayId: PaymentGatewayId;
  entry: StoredGatewayEntry;
  idToken?: string;
}): Promise<string> {
  const { gatewayId, entry, idToken } = params;
  if (!isGatewayConfigured(entry)) {
    throw new Error(
      `${PAYMENT_GATEWAY_META[gatewayId].name} credentials are not configured.`
    );
  }
  const versionId = createCredentialVersionId(gatewayId, entry);
  const secretDoc = getAdminDb()
    ? await getDocByPath('serverSecrets/payment_gateways')
    : await getDocByPath('serverSecrets/payment_gateways', idToken);
  const existingVersions =
    secretDoc?.credentialVersions &&
    typeof secretDoc.credentialVersions === 'object'
      ? (secretDoc.credentialVersions as Record<string, Record<string, unknown>>)
      : {};
  const gatewayVersions =
    existingVersions[gatewayId] &&
    typeof existingVersions[gatewayId] === 'object'
      ? existingVersions[gatewayId]
      : {};
  const existing = gatewayVersions[versionId];
  if (existing && typeof existing === 'object') {
    const exact = existing as Record<string, unknown>;
    if (
      exact.gatewayId === gatewayId &&
      exact.mode === entry.mode &&
      exact.primaryId === entry.primaryId &&
      exact.secretKey === entry.secretKey &&
      exact.webhookSecret === entry.webhookSecret
    ) {
      return versionId;
    }
  }

  const nextVersions: Record<string, Record<string, unknown>> =
    JSON.parse(JSON.stringify(existingVersions));
  nextVersions[gatewayId] = nextVersions[gatewayId] || {};
  nextVersions[gatewayId][versionId] = {
    gatewayId,
    enabled: entry.enabled,
    mode: entry.mode,
    primaryId: entry.primaryId,
    secretKey: entry.secretKey,
    webhookSecret: entry.webhookSecret,
    secondaryName: entry.secondaryName,
    merchantCode: entry.merchantCode,
    createdAt: new Date().toISOString(),
  };
  try {
    await commitWrites(
      [
        {
          docPath: 'serverSecrets/payment_gateways',
          data: {
            secretId: 'payment_gateways',
            credentialVersions: nextVersions,
          },
          mergeFields: ['credentialVersions'],
        },
      ],
      getAdminDb() ? undefined : idToken
    );
  } catch (err) {
    throw new Error(
      `Unable to persist credential version ${versionId}: ${err instanceof Error ? err.message : 'persistence failed'}`
    );
  }

  const persisted = await getCredentialsForOrder(gatewayId, versionId, idToken);
  if (!persisted) {
    throw new Error(
      `Unable to verify persistence of credential version ${versionId}.`
    );
  }
  return versionId;
}


export function buildPublicGatewayList(
  map: StoredGatewayMap,
  activeGatewayId?: PaymentGatewayId
): PublicPaymentGatewayInfo[] {
  return (Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]).map((id) => {
    const meta = PAYMENT_GATEWAY_META[id];
    const entry = map[id];
    const configured = isGatewayConfigured(entry);

    let publicConfig: Record<string, string> = {};

    if (id === 'razorpay' && configured && entry.primaryId) {
      publicConfig = {
        keyId: entry.primaryId,
      };
    } else if (id === 'google_upi') {
      publicConfig = {
        ...(entry.primaryId ? { upiId: entry.primaryId } : {}),
        merchantName: entry.secondaryName || 'CarPing India',
        merchantCode: entry.merchantCode || '5999',
      };
    }

    return {
      gatewayId: id,
      name: meta.name,
      tagline: meta.tagline,
      enabled: activeGatewayId ? id === activeGatewayId : entry.enabled,
      active: Boolean(activeGatewayId && id === activeGatewayId),
      mode: entry.mode,
      configured,
      supportsSdk: meta.supportsSdk,
      publicConfig,
    };
  });
}
export function buildAdminGatewayList(
  map: StoredGatewayMap,
  activeGatewayId?: PaymentGatewayId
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
      active: Boolean(activeGatewayId && id === activeGatewayId),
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
  clearCredentials?: boolean;
  secondaryName?: string;
  merchantCode?: string;
}

export class PendingCredentialDependencyError extends Error {
  orderIds: string[];
  gatewayId: PaymentGatewayId;

  constructor(gatewayId: PaymentGatewayId, orderIds: string[]) {
    super(
      `Credential changes for ${PAYMENT_GATEWAY_META[gatewayId].name} are blocked because pending orders still depend on the current credential version: ${orderIds.join(', ')}`
    );
    this.name = 'PendingCredentialDependencyError';
    this.gatewayId = gatewayId;
    this.orderIds = orderIds;
  }
}

export function assertActiveGatewaySelectable(
  activeGatewayId: PaymentGatewayId | undefined,
  gateways: StoredGatewayMap
): void {
  if (!activeGatewayId) return;

  const selected = gateways[activeGatewayId];
  if (!selected?.enabled) {
    throw new Error(
      `${PAYMENT_GATEWAY_META[activeGatewayId].name} must be enabled before it can be selected as the active payment gateway.`
    );
  }
  if (!isGatewayConfigured(selected)) {
    throw new Error(
      `${PAYMENT_GATEWAY_META[activeGatewayId].name} does not have valid credentials configured.`
    );
  }
}

export async function savePaymentGatewayConfigs(params: {
  updates: GatewayUpdateInput[];
  activeGatewayId?: PaymentGatewayId;
  actorUid: string;
  auditId?: string;
  previousActiveGatewayId?: PaymentGatewayId | null;
  idToken?: string;
}): Promise<StoredGatewayMap> {
  const current = await getRuntimePaymentGateways(params.idToken);
  const next: StoredGatewayMap = { ...current };
  const nowIso = new Date().toISOString();
  const secretDoc = getAdminDb()
    ? await getDocByPath('serverSecrets/payment_gateways')
    : await getDocByPath('serverSecrets/payment_gateways', params.idToken);
  const existingVersions =
    secretDoc?.credentialVersions &&
    typeof secretDoc.credentialVersions === 'object'
      ? (secretDoc.credentialVersions as Record<string, Record<string, unknown>>)
      : {};
  const retainedVersions: Record<string, Record<string, unknown>> =
    JSON.parse(JSON.stringify(existingVersions));

  for (const upd of params.updates) {
    const id = upd.gatewayId;
    if (!(id in PAYMENT_GATEWAY_META)) continue;
    const prev = current[id];

    const nextSecret = upd.clearCredentials || upd.clearSecretKey
      ? ''
      : typeof upd.secretKey === 'string' && upd.secretKey.trim()
        ? sanitizeText(upd.secretKey, 240)
        : prev.secretKey;

    const nextWebhookSecret = upd.clearCredentials || upd.clearWebhookSecret
      ? ''
      : typeof upd.webhookSecret === 'string' && upd.webhookSecret.trim()
        ? sanitizeText(upd.webhookSecret, 240)
        : prev.webhookSecret;

    next[id] = {
      gatewayId: id,
      enabled: typeof upd.enabled === 'boolean' ? upd.enabled : prev.enabled,
      mode: upd.mode === 'live' ? 'live' : upd.mode === 'sandbox' ? 'sandbox' : prev.mode,
      primaryId:
        upd.clearCredentials
          ? ''
          : typeof upd.primaryId === 'string'
          ? sanitizeText(upd.primaryId, 160)
          : prev.primaryId,
      secretKey: nextSecret,
      webhookSecret: nextWebhookSecret,
      secondaryName:
        typeof upd.secondaryName === 'string'
          ? sanitizeText(upd.secondaryName, 120)
          : prev.secondaryName,
      merchantCode:
        upd.clearCredentials
          ? ''
          : typeof upd.merchantCode === 'string'
          ? sanitizeText(upd.merchantCode, 20)
          : prev.merchantCode,
      credentialOverride:
        upd.clearCredentials || upd.clearSecretKey
          ? 'cleared'
          : 'configured',
      credentialVersion: prev.credentialVersion,
      updatedAt: nowIso,
      updatedBy: params.actorUid,
    };

    const sensitiveCredentialChanged =
      upd.clearCredentials === true ||
      (typeof upd.primaryId === 'string' &&
        sanitizeText(upd.primaryId, 160) !== prev.primaryId) ||
      (typeof upd.secretKey === 'string' &&
        sanitizeText(upd.secretKey, 240) !== prev.secretKey) ||
      upd.clearSecretKey === true ||
      (typeof upd.webhookSecret === 'string' &&
        sanitizeText(upd.webhookSecret, 240) !== prev.webhookSecret) ||
      upd.clearWebhookSecret === true ||
      (typeof upd.secondaryName === 'string' &&
        sanitizeText(upd.secondaryName, 120) !== prev.secondaryName) ||
      (typeof upd.merchantCode === 'string' &&
        sanitizeText(upd.merchantCode, 20) !== prev.merchantCode);
    const configurationChanged =
      sensitiveCredentialChanged ||
      (upd.mode === 'live' || upd.mode === 'sandbox') && upd.mode !== prev.mode;

    if (configurationChanged) {
      const oldVersionId =
        prev.credentialVersion ||
        createCredentialVersionId(id, prev);
      const pendingOrders = sensitiveCredentialChanged
        ? await findOrdersDependingOnCredentialVersion(
            id,
            oldVersionId,
            params.idToken
          )
        : [];
      if (pendingOrders.length > 0) {
        throw new PendingCredentialDependencyError(
          id,
          pendingOrders
            .map((order) => String(order.orderId || ''))
            .filter(Boolean)
        );
      }

      retainedVersions[id] = retainedVersions[id] || {};
      retainedVersions[id][oldVersionId] = {
        gatewayId: id,
        enabled: prev.enabled,
        mode: prev.mode,
        primaryId: prev.primaryId,
        secretKey: prev.secretKey,
        webhookSecret: prev.webhookSecret,
        secondaryName: prev.secondaryName,
        merchantCode: prev.merchantCode,
        retainedAt: nowIso,
      };

      const newVersionId = createCredentialVersionId(id, next[id]);
      retainedVersions[id][newVersionId] = {
        gatewayId: id,
        enabled: next[id].enabled,
        mode: next[id].mode,
        primaryId: next[id].primaryId,
        secretKey: next[id].secretKey,
        webhookSecret: next[id].webhookSecret,
        secondaryName: next[id].secondaryName,
        merchantCode: next[id].merchantCode,
        createdAt: nowIso,
      };
      next[id].credentialVersion = newVersionId;
    }
  }

  for (const gatewayId of Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]) {
    const gateway = next[gatewayId];
    const versionId =
      gateway.credentialVersion ||
      createCredentialVersionId(gatewayId, gateway);
    gateway.credentialVersion = versionId;
    retainedVersions[gatewayId] = retainedVersions[gatewayId] || {};
    if (!retainedVersions[gatewayId][versionId]) {
      retainedVersions[gatewayId][versionId] = {
        gatewayId,
        enabled: gateway.enabled,
        mode: gateway.mode,
        primaryId: gateway.primaryId,
        secretKey: gateway.secretKey,
        webhookSecret: gateway.webhookSecret,
        secondaryName: gateway.secondaryName,
        merchantCode: gateway.merchantCode,
        createdAt: nowIso,
      };
    }
  }

  const activeResolution = await resolveRuntimeActiveGateway(params.idToken);
  const currentActiveGatewayId =
    activeResolution.status === 'resolved' ? activeResolution.gatewayId : undefined;
  const nextActiveGatewayId = params.activeGatewayId || currentActiveGatewayId;
  if (
    currentActiveGatewayId &&
    params.updates.some(
      (upd) =>
        upd.gatewayId === currentActiveGatewayId &&
        (upd.clearCredentials === true ||
          upd.clearSecretKey === true ||
          (typeof upd.primaryId === 'string' &&
            sanitizeText(upd.primaryId, 160) === ''))
    ) &&
    !params.activeGatewayId
  ) {
    throw new Error(
      'The active payment gateway cannot be cleared without selecting another configured gateway in the same operation.'
    );
  }
  assertActiveGatewaySelectable(nextActiveGatewayId, next);

  // Persist non-secret summary to applicationSettings/payment_gateways
  const publicGatewaysRecord: Record<string, unknown> = {};
  for (const pub of buildPublicGatewayList(next, nextActiveGatewayId)) {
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
        activeGatewayId: nextActiveGatewayId || null,
        updatedBy: params.actorUid,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      },
    },
  ];

  if (params.auditId) {
    const previousActiveGatewayId = params.previousActiveGatewayId || null;
    const newActiveGatewayId = nextActiveGatewayId || null;
    const updatedGateways = params.updates.map((update) => {
      const before = current[update.gatewayId];
      const after = next[update.gatewayId];
      const beforeSecret = before?.secretKey || '';
      const afterSecret = after?.secretKey || '';
      const beforeWebhookSecret = before?.webhookSecret || '';
      const afterWebhookSecret = after?.webhookSecret || '';
      return {
        gatewayId: update.gatewayId,
        primaryIdChanged: (before?.primaryId || '') !== (after?.primaryId || ''),
        secretKeyChanged: beforeSecret !== afterSecret,
        secretKeyCleared: Boolean(beforeSecret) && !afterSecret,
        webhookSecretChanged: beforeWebhookSecret !== afterWebhookSecret,
        webhookSecretCleared: Boolean(beforeWebhookSecret) && !afterWebhookSecret,
        modeChanged: before?.mode !== after?.mode,
        activeGatewayChanged: previousActiveGatewayId !== newActiveGatewayId,
      };
    });
    writes.push(
      {
        docPath: `auditLogs/${params.auditId}`,
        data: {
          auditId: params.auditId,
          actorId: params.actorUid,
          actorRole: 'super_admin',
          action: 'ADMIN_PAYMENT_GATEWAYS_UPDATED',
          entityType: 'paymentGateways',
          entityId: 'payment_gateways',
          details: { previousActiveGatewayId, newActiveGatewayId, updatedGateways },
          timestamp: SERVER_TIMESTAMP_SENTINEL,
        },
      },
      {
        docPath: `auditOutbox/${params.auditId}`,
        data: {
          auditId: params.auditId,
          status: 'pending',
          action: 'ADMIN_PAYMENT_GATEWAYS_UPDATED',
          payload: {
            actorId: params.actorUid,
            actorRole: 'super_admin',
            gatewayUpdates: params.updates.map((update) => update.gatewayId),
            previousActiveGatewayId,
            newActiveGatewayId,
          },
          timestamp: SERVER_TIMESTAMP_SENTINEL,
        },
      }
    );
  }

  if (getAdminDb()) {
    const privateGatewayMap: Record<string, unknown> = {};

    for (const gatewayId of Object.keys(PAYMENT_GATEWAY_META) as PaymentGatewayId[]) {
      const gatewayEntry = next[gatewayId];

      const privateEntry = {
        ...gatewayEntry,
        credentialVersionId: gatewayEntry.credentialVersion,
      };

      privateGatewayMap[gatewayId] = Object.fromEntries(
        Object.entries(privateEntry).filter(
          ([, value]) => value !== undefined
        )
      );
    }
    writes.push({
      docPath: 'serverSecrets/payment_gateways',
      data: {
        secretId: 'payment_gateways',
        gateways: privateGatewayMap,
        credentialVersions: retainedVersions,
        activeGatewayId: nextActiveGatewayId || null,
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
