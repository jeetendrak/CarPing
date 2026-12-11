import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  checkSingleDatabaseHealth,
  firebaseConfig,
  IS_STAGING_ENVIRONMENT,
  getAdminAuth,
  getAdminDb,
  verifyFirebaseIdToken,
  type VerifiedUser,
} from '../configuration/firebaseConfig.ts';
import {
  DEFAULT_ISSUE_CATEGORIES,
  DEFAULT_PRODUCTS,
} from '../configuration/catalogDefaults.ts';
import {
  DELETE_FIELD_SENTINEL,
  SERVER_TIMESTAMP_SENTINEL,
  commitWrites,
  deleteDocByPath,
  getDocByPath,
  listCollectionByPath,
  queryCollectionEqual,
  type CommitWrite,
} from '../repositories/firestoreBridge.ts';
import {
  checkRateLimit,
  createActivationPinCredentialHash,
  generateActivationPin,
  generateId,
  generateSecureToken,
  hasActivationPinAttemptsRemaining,
  isActivationCredentialPending,
  normalizePin,
  sanitizeText,
  sha256Hex,
  verifyActivationPinHash,
  ActivationPinPepperConfigurationError,
} from '../services/securityService.ts';
import {
  createMessageService,
  deriveInitialAlertVisitorToken,
} from '../services/messageService.ts';
import { projectConversationStatusToAlert } from '../services/conversationStatusProjection.ts';
import type { CanonicalMessage } from '../../src/types/index.ts';
import {
  messageRepository,
  MessageRepositoryError,
} from '../repositories/messageRepository.ts';
import {
  ConversationAuthorizationError,
} from '../services/conversationAuthorization.ts';
import {
  MessageValidationError,
} from '../services/messageValidation.ts';
import {
  applyProviderStatus,
} from '../repositories/notificationRepository.ts';
import {
  isAllowedProviderCallbackIp,
  exotelCallbackEventIdentity,
  normalizeE164,
  normalizeExotelCallStatus,
  normalizeMetaStatus,
  normalizeMsg91Status,
  verifyCallbackToken,
  verifyCallbackAuthorization,
  verifyMetaWebhookSignature,
} from '../providers/notificationAdapters.ts';
import {
  dispatchOwnerAlertMessages,
  maskedCallAlertRejection,
} from '../services/notificationService.ts';
import {
  EmailNotificationProvider,
  MaskedCallingProvider,
  getProviderStatuses,
} from '../providers/notificationProviders.ts';
import {
  PUNE_MASTER_SOCIETIES,
  PUNE_PINCODE_CATALOG,
  fetchNominatimSocietiesForPincode,
  lookupIndiaPostPincode,
  type MasterSocietySeed,
} from '../data/puneSocietiesMaster.ts';
import {
  FEATURE_FLAG_CATALOG,
  PAYMENT_GATEWAY_META,
  FeatureFlagsUnavailableError,
  buildAdminGatewayList,
  buildPublicGatewayList,
  getFeatureFlags,
  getRuntimePaymentGateways,
  isGatewayConfigured,
  resolveRuntimeActiveGateway,
  getCredentialsForOrder,
  ensureCredentialVersionPersisted,
  PendingCredentialDependencyError,
  saveFeatureFlags,
  savePaymentGatewayConfigs,
  type GatewayUpdateInput,
} from '../services/platformConfig.ts';
import { getHealthHttpStatus } from './healthStatus.ts';
import type { FeatureFlagKey, PaymentGatewayId } from '../../src/types/index.ts';

interface AuthedRequest extends Request {
  user?: VerifiedUser;
  idToken?: string;
}

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function timingSafeEqualHex(expectedHex: string, actualHex: string): boolean {
  const expectedBuf = Buffer.from(expectedHex.trim().toLowerCase(), 'utf8');
  const actualBuf = Buffer.from(actualHex.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function paymentWebhookEventDocumentId(provider: string, identity: string): string {
  return sha256Hex(`${provider}:${identity}`);
}

const ANONYMOUS_CHAT_DISABLED_ERROR = 'Anonymous chat is disabled.';

const CASHFREE_WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;

function isFreshCashfreeWebhookTimestamp(value: string, now = Date.now()): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  const timestamp = Number(value);
  return Number.isSafeInteger(timestamp) &&
    Math.abs(now - timestamp) <= CASHFREE_WEBHOOK_MAX_AGE_MS;
}

async function recordWebhookEvent(params: {
  provider: string;
  documentIds: string[];
  eventType: string;
  orderId?: string;
  providerOrderId?: string;
  providerPaymentId?: string;
  paymentRecord?: { documentId: string; data: Record<string, unknown> };
}): Promise<boolean> {
  const db = getAdminDb();
  if (!db) throw new Error('Webhook event persistence requires Firebase Admin SDK.');
  const eventRefs = [...new Set(params.documentIds)].map((id) =>
    db.doc(`paymentWebhookEvents/${id}`)
  );
  const paymentRef = params.paymentRecord
    ? db.doc(`payments/${params.paymentRecord.documentId}`)
    : null;
  return db.runTransaction(async (transaction) => {
    const [eventSnaps, paymentSnap] = await Promise.all([
      Promise.all(eventRefs.map((ref) => transaction.get(ref))),
      paymentRef ? transaction.get(paymentRef) : Promise.resolve(null),
    ]);
    if (eventSnaps.some((snap) => snap.exists)) return false;
    const eventData = {
      provider: params.provider,
      eventType: params.eventType,
      ...(params.orderId ? { orderId: params.orderId } : {}),
      ...(params.providerOrderId ? { providerOrderId: params.providerOrderId } : {}),
      ...(params.providerPaymentId ? { providerPaymentId: params.providerPaymentId } : {}),
      processedAt: FieldValue.serverTimestamp(),
    };
    for (const eventRef of eventRefs) transaction.create(eventRef, eventData);
    if (paymentRef && params.paymentRecord && !paymentSnap?.exists) {
      transaction.create(paymentRef, params.paymentRecord.data);
    }
    return true;
  });
}

async function safeReadExternalJson<T>(
  res: globalThis.Response,
  gatewayName: string
): Promise<{ ok: boolean; status: number; data: T | null; parseError?: string }> {
  const rawText = await res.text();
  if (!rawText.trim()) {
    return { ok: res.ok, status: res.status, data: null };
  }
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(rawText) as T };
  } catch {
    console.warn(
      `[CarPing] ${gatewayName} returned non-JSON response (HTTP ${res.status}).`
    );
    return {
      ok: false,
      status: res.status,
      data: null,
      parseError: `${gatewayName} returned an unexpected non-JSON response (HTTP ${res.status}).`,
    };
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token' });
    return;
  }
  const token = authHeader.slice(7).trim();
  try {
    const user = await verifyFirebaseIdToken(token);
    req.user = user;
    req.idToken = token;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid authentication token',
    });
  }
}

async function isUserAdmin(user: VerifiedUser, idToken?: string): Promise<boolean> {
  if (
    user.emailVerified &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  ) {
    return true;
  }
  try {
    const adminDoc = await getDocByPath(`admins/${user.uid}`, idToken);
    return Boolean(adminDoc);
  } catch {
    return false;
  }
}

async function isUserSuperAdmin(user: VerifiedUser, idToken?: string): Promise<boolean> {
  if (
    user.emailVerified &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  ) {
    return true;
  }
  try {
    const adminDoc = await getDocByPath(`admins/${user.uid}`, idToken);
    return Boolean(
      adminDoc && (adminDoc.role === 'super_admin' || adminDoc.role === 'superadmin')
    );
  } catch {
    return false;
  }
}

async function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const ok = await isUserAdmin(req.user, req.idToken);
  if (!ok) {
    res.status(403).json({ error: 'Admin privileges required' });
    return;
  }
  next();
}

async function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const ok = await isUserSuperAdmin(req.user, req.idToken);
  if (!ok) {
    res.status(403).json({ error: 'Super Admin privileges required' });
    return;
  }
  next();
}

async function getFeatureFlagsOrRespond(
  res: Response,
  idToken?: string,
  reader: typeof getFeatureFlags = getFeatureFlags,
  forceRefresh = true
): Promise<Awaited<ReturnType<typeof getFeatureFlags>> | null> {
  try {
    return await reader(idToken, { forceRefresh });
  } catch (err) {
    if (!(err instanceof FeatureFlagsUnavailableError)) throw err;
    res.status(503).json({ error: 'Platform feature configuration is temporarily unavailable.' });
    return null;
  }
}

async function isConversationMessagingEnabled(
  publicConversation: Record<string, unknown>
): Promise<boolean> {
  const conversationId = sanitizeText(publicConversation.conversationId, 128);
  if (!conversationId) return false;
  const conversation = await getDocByPath(`conversations/${conversationId}`);
  const alertId = sanitizeText(publicConversation.alertId || conversation?.alertId, 128);
  const alert = alertId ? await getDocByPath(`alerts/${alertId}`) : null;
  const tagId = sanitizeText(conversation?.tagId || alert?.tagId, 128);
  if (!tagId) return false;
  const tag = await getDocByPath(`qrTags/${tagId}`);
  const publicTokenHash = sanitizeText(tag?.publicTokenHash, 128);
  if (!publicTokenHash) return false;
  const publicTag = await getDocByPath(`publicTagIndex/${publicTokenHash}`);
  return Boolean(publicTag) && publicTag?.allowAnonymousMessages !== false;
}

function respondWithMessagingError(res: Response, error: unknown): void {
  if (error instanceof MessageValidationError) {
    res.status(400).json({ error: 'Invalid message request.' });
    return;
  }
  if (error instanceof ConversationAuthorizationError) {
    if (error.code === 'TERMINAL_CONVERSATION') {
      res.status(409).json({ error: 'This conversation cannot accept messages.' });
    } else {
      res.status(404).json({ error: 'Conversation unavailable.' });
    }
    return;
  }
  if (error instanceof MessageRepositoryError) {
    if (error.code === 'INVALID_ARGUMENT') {
      res.status(400).json({ error: 'Invalid message request.' });
    } else if (error.code === 'MESSAGE_CONFLICT') {
      res.status(409).json({ error: 'Message request conflicts with an existing send.' });
    } else if (error.code === 'TRANSACTION_UNAVAILABLE') {
      res.status(503).json({ error: 'Messaging is temporarily unavailable.' });
    } else {
      res.status(500).json({ error: 'Messaging request failed.' });
    }
    return;
  }
  res.status(500).json({ error: 'Messaging request failed.' });
}

export function createApiRouter(options: {
  featureFlagsReader?: typeof getFeatureFlags;
} = {}) {
  const router = express.Router();
  const messaging = createMessageService(messageRepository, {
    isPushEnabled: () => false,
  });
  const readFlags = (res: Response, idToken?: string) =>
    getFeatureFlagsOrRespond(res, idToken, options.featureFlagsReader || getFeatureFlags, true);

  // Health & Single-Database Firebase Status Report
  router.get('/health', async (_req: Request, res: Response) => {
    const isProd = process.env.NODE_ENV === 'production';

    const [firebaseHealth, runtimeGateways] = await Promise.all([
      checkSingleDatabaseHealth(),
      getRuntimePaymentGateways(),
    ]);

    const providerStatuses = getProviderStatuses();

    const providers = {
      ...providerStatuses,
      razorpay: {
        configured: isGatewayConfigured(runtimeGateways.razorpay),
        mode:
          runtimeGateways.razorpay.mode === 'live'
            ? 'production'
            : 'test',
      },
    };

    res.status(getHealthHttpStatus(firebaseHealth)).json({
      status: firebaseHealth.firestoreConnected ? 'ok' : 'unhealthy',
      service: 'CarPing API',
      mode: isProd ? 'production' : 'development',
      firebase: firebaseHealth,
      providers,
      timestamp: new Date().toISOString(),
    });
  });

  // Public Catalog & Settings
  router.get('/catalog', async (_req: Request, res: Response) => {
    try {
      const featureFlags = await readFlags(res);
      if (!featureFlags) return;
      const [settings, runtimeGateways, activeResolution] = await Promise.all([
        getDocByPath('applicationSettings/public_catalog'),
        getRuntimePaymentGateways(),
        resolveRuntimeActiveGateway(),
      ]);
      const activeGatewayId =
        activeResolution.status === 'resolved' ? activeResolution.gatewayId : undefined;
      const storedProducts =
        Array.isArray(settings?.products) && settings.products.length > 0
          ? settings.products
          : DEFAULT_PRODUCTS;
      const storedCategories =
        Array.isArray(settings?.issueCategories) && settings.issueCategories.length > 0
          ? settings.issueCategories
          : DEFAULT_ISSUE_CATEGORIES;
      res.json({
        currency: 'INR',
        products: storedProducts,
        issueCategories: storedCategories,
        providers: getProviderStatuses(),
        featureFlags,
        paymentGateways: buildPublicGatewayList(runtimeGateways, activeGatewayId),
      });
    } catch (err) {
      if (err instanceof FeatureFlagsUnavailableError) {
        res.status(503).json({ error: 'Platform feature configuration is temporarily unavailable.' });
        return;
      }
      res.json({
        currency: 'INR',
        products: DEFAULT_PRODUCTS,
        issueCategories: DEFAULT_ISSUE_CATEGORIES,
        providers: getProviderStatuses(),
      });
    }
  });

  // Public Feature Flags
  router.get('/feature-flags', async (_req: Request, res: Response) => {
    try {
      const flags = await readFlags(res);
      if (!flags) return;
      res.json({ success: true, flags, catalog: FEATURE_FLAG_CATALOG });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load feature flags',
      });
    }
  });

  // Admin: Read Feature Flags
  router.get(
    '/admin/feature-flags',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      try {
        const flags = await readFlags(res, req.idToken);
        if (!flags) return;
        res.json({ success: true, flags, catalog: FEATURE_FLAG_CATALOG });
      } catch (err) {
        res.status(err instanceof FeatureFlagsUnavailableError ? 503 : 500).json({
          error: err instanceof Error ? err.message : 'Failed to read admin feature flags',
        });
      }
    }
  );

  // Admin: Update Feature Flags
  router.put(
    '/admin/feature-flags',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const rawFlags = (req.body?.flags || req.body || {}) as Record<string, unknown>;
      const updates: Partial<Record<FeatureFlagKey, boolean>> = {};
      for (const item of FEATURE_FLAG_CATALOG) {
        if (typeof rawFlags[item.key] === 'boolean') {
          updates[item.key] = Boolean(rawFlags[item.key]);
        }
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: 'No valid feature flag updates provided.' });
        return;
      }

      try {
        const saved = await saveFeatureFlags({
          updates,
          actorUid: actor.uid,
          idToken,
        });

        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: actor.uid,
                action: 'ADMIN_FEATURE_FLAGS_UPDATED',
                entityType: 'applicationSettings',
                entityId: 'feature_flags',
                details: { updates },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        );

        res.json({ success: true, flags: saved });
      } catch (err) {
        res.status(err instanceof FeatureFlagsUnavailableError ? 503 : 500).json({
          error: err instanceof Error ? err.message : 'Failed to update feature flags',
        });
      }
    }
  );

  // Public Payment Gateways (enabled state + non-secret identifiers)
  router.get('/payments/gateways', async (_req: Request, res: Response) => {
    try {
      const [runtime, activeResolution] = await Promise.all([
        getRuntimePaymentGateways(),
        resolveRuntimeActiveGateway(),
      ]);
      const activeGatewayId =
        activeResolution.status === 'resolved' ? activeResolution.gatewayId : undefined;
      res.json({
        success: true,
        gateways: buildPublicGatewayList(runtime, activeGatewayId),
        activeGatewayId: activeGatewayId || null,
        checkoutAvailable:
          Boolean(activeGatewayId && isGatewayConfigured(runtime[activeGatewayId as PaymentGatewayId])),
        devTestCheckoutAvailable: false,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch payment gateways',
      });
    }
  });

  // Admin: Read Payment Gateway Configurations (secrets are strictly masked, never raw)
  router.get(
    '/admin/payment-gateways',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      try {
        const [runtime, activeResolution] = await Promise.all([
          getRuntimePaymentGateways(req.idToken),
          resolveRuntimeActiveGateway(req.idToken),
        ]);
        const activeGatewayId =
          activeResolution.status === 'resolved' ? activeResolution.gatewayId : undefined;
        res.json({
          success: true,
          gateways: buildAdminGatewayList(runtime, activeGatewayId),
          activeGatewayId: activeGatewayId || null,
          activeGatewayStatus: activeResolution.status,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to fetch payment gateway configs',
        });
      }
    }
  );

  // Admin: Update Payment Gateway Configurations (Razorpay, Cashfree, Easebuzz, Google UPI)
  router.put(
    '/admin/payment-gateways',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const rawList = Array.isArray(req.body?.gateways)
        ? (req.body.gateways as Array<Record<string, unknown>>)
        : req.body?.gatewayId
          ? [req.body as Record<string, unknown>]
          : [];

      const updates: GatewayUpdateInput[] = [];
      for (const item of rawList) {
        const gatewayId = String(item.gatewayId || '') as PaymentGatewayId;
        if (!(gatewayId in PAYMENT_GATEWAY_META)) continue;
        updates.push({
          gatewayId,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
          mode:
            item.mode === 'live'
              ? 'live'
              : item.mode === 'sandbox'
                ? 'sandbox'
                : undefined,
          primaryId: typeof item.primaryId === 'string' ? item.primaryId : undefined,
          secretKey: typeof item.secretKey === 'string' ? item.secretKey : undefined,
          clearSecretKey: item.clearSecretKey === true,
          webhookSecret:
            typeof item.webhookSecret === 'string' ? item.webhookSecret : undefined,
          clearWebhookSecret: item.clearWebhookSecret === true,
          clearCredentials: item.clearCredentials === true,
          secondaryName:
            typeof item.secondaryName === 'string' ? item.secondaryName : undefined,
          merchantCode:
            typeof item.merchantCode === 'string' ? item.merchantCode : undefined,
        });
      }

      if (updates.length === 0) {
        res.status(400).json({ error: 'No valid payment gateway configurations provided.' });
        return;
      }

      try {
        const previousResolution = await resolveRuntimeActiveGateway(idToken);
        const previousActiveGatewayId =
          previousResolution.status === 'resolved'
            ? previousResolution.gatewayId
            : null;
        const auditId = generateId('aud');
        const requestedActiveGatewayId =
          typeof req.body?.activeGatewayId === 'string' &&
          req.body.activeGatewayId in PAYMENT_GATEWAY_META
            ? (req.body.activeGatewayId as PaymentGatewayId)
            : undefined;
        const saved = await savePaymentGatewayConfigs({
          updates,
          activeGatewayId: requestedActiveGatewayId,
          actorUid: actor.uid,
          auditId,
          previousActiveGatewayId,
          idToken,
        });

        res.json({
          success: true,
          gateways: buildAdminGatewayList(
            saved,
            requestedActiveGatewayId || previousActiveGatewayId || undefined
          ),
          activeGatewayId:
            requestedActiveGatewayId || previousActiveGatewayId || null,
        });
      } catch (err) {
        if (err instanceof PendingCredentialDependencyError) {
          res.status(409).json({
            error: err.message,
            gatewayId: err.gatewayId,
            outstandingOrderIds: err.orderIds,
          });
          return;
        }
        if (
          err instanceof Error &&
          err.message.includes('active payment gateway cannot be cleared')
        ) {
          res.status(409).json({ error: err.message });
          return;
        }
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to save payment gateway settings',
        });
      }
    }
  );

  // Owner: Read/write only for the authenticated owner's private settings.
  router.put('/owner/settings', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const body = req.body as Record<string, unknown> | null;
    const preferenceKeys = ['inAppAlerts', 'emailAlerts', 'smsAlerts', 'whatsappAlerts'] as const;
    const privacyKeys = [
      'allowAnonymousMessages',
      'allowMaskedCalls',
      'enableEmergencyNotifications',
    ] as const;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid owner settings payload.' });
      return;
    }

    const allowedKeys = new Set([
      'phone', 'whatsappNumber', 'preferredLanguage', 'preferences', 'privacySettings',
    ]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
      res.status(400).json({ error: 'Unsupported owner settings field.' });
      return;
    }

    const validatePrivatePhone = (value: unknown): string | null => {
      if (typeof value !== 'string') return null;
      const trimmed = value.trim();
      if (!trimmed) return '';
      const digits = trimmed.replace(/\D/g, '');
      if (!/^[+0-9().\s-]+$/.test(trimmed) || digits.length < 7 || digits.length > 15) {
        return null;
      }
      return trimmed;
    };

    const phone = validatePrivatePhone(body.phone);
    const whatsappNumber = validatePrivatePhone(body.whatsappNumber);
    const preferences = body.preferences as Record<string, unknown> | null;
    const privacySettings = body.privacySettings as Record<string, unknown> | null;
    const preferredLanguage = body.preferredLanguage;

    if (
      phone === null ||
      whatsappNumber === null ||
      !['en', 'hi', 'mr'].includes(String(preferredLanguage)) ||
      !preferences || typeof preferences !== 'object' || Array.isArray(preferences) ||
      !privacySettings || typeof privacySettings !== 'object' || Array.isArray(privacySettings) ||
      preferenceKeys.some((key) => typeof preferences[key] !== 'boolean') ||
      privacyKeys.some((key) => typeof privacySettings[key] !== 'boolean') ||
      Object.keys(preferences).some((key) => !(preferenceKeys as readonly string[]).includes(key)) ||
      Object.keys(privacySettings).some((key) => !(privacyKeys as readonly string[]).includes(key))
    ) {
      res.status(400).json({ error: 'Owner settings contain invalid values.' });
      return;
    }

    try {
      await commitWrites(
        [
          {
            docPath: 'users/' + user.uid,
            data: {
              preferredLanguage,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['preferredLanguage', 'updatedAt'],
          },
          {
            docPath: 'privateProfiles/' + user.uid,
            data: {
              userId: user.uid,
              email: user.email,
              phone,
              whatsappNumber,
              preferences,
              privacySettings,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: [
              'userId', 'email', 'phone', 'whatsappNumber',
              'preferences', 'privacySettings', 'updatedAt',
            ],
          },
        ],
        idToken
      );
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save owner settings.',
      });
    }
  });

  // Bootstrap / Check current user role & admin status
  router.post('/auth/sync-session', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;

    try {
      const isBootstrapped =
        user.emailVerified &&
        user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

      if (isBootstrapped) {
        const [existingAdmin, existingUser] = await Promise.all([
          getDocByPath(`admins/${user.uid}`, idToken),
          getDocByPath(`users/${user.uid}`, idToken),
        ]);
        const writes: CommitWrite[] = [];
        if (!existingAdmin || existingAdmin.role !== 'super_admin') {
          writes.push({
            docPath: `admins/${user.uid}`,
            data: {
              userId: user.uid,
              email: user.email,
              role: 'super_admin',
              ...(!existingAdmin ? { createdAt: SERVER_TIMESTAMP_SENTINEL } : {}),
            },
            ...(existingAdmin ? { mergeFields: ['email', 'role'] } : {}),
          });
        }
        if (existingUser && existingUser.role !== 'superadmin') {
          writes.push({
            docPath: `users/${user.uid}`,
            data: {
              role: 'superadmin',
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['role', 'updatedAt'],
          });
        }
        if (writes.length > 0) {
          await commitWrites(writes, idToken);
        }
      }

      const [isAdmin, isSuperAdmin, userDoc] = await Promise.all([
        isUserAdmin(user, idToken),
        isUserSuperAdmin(user, idToken),
        getDocByPath(`users/${user.uid}`, idToken),
      ]);

      res.json({
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        isAdmin,
        isSuperAdmin,
        role: isSuperAdmin ? 'superadmin' : String(userDoc?.role || 'user'),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to sync session',
      });
    }
  });

  // Anonymous Visitor QR Scan Lookup (Zero PII!)
  router.get('/scan/:publicToken', async (req: Request, res: Response) => {
    const publicToken = sanitizeText(req.params.publicToken, 128);
    if (!publicToken || publicToken.length < 8) {
      res.status(400).json({ error: 'Invalid QR token format' });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    try {
      const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
      if (!publicTag) {
        res.status(404).json({
          found: false,
          status: 'not_found',
          message: 'This CarPing QR tag was not recognized.',
        });
        return;
      }

      if (publicTag.status !== 'active') {
        res.json({
          found: true,
          active: false,
          status: publicTag.status,
          tagId: publicTag.tagId,
          message:
            publicTag.status === 'pending_activation'
              ? 'This CarPing sticker has not been activated by its owner yet.'
              : 'This CarPing QR tag is currently paused, lost, or revoked.',
        });
        return;
      }

      const callingStatus = MaskedCallingProvider.getStatus();
      const flags = await readFlags(res);
      if (!flags) return;
      res.json({
        found: true,
        active: true,
        status: 'active',
        tagId: publicTag.tagId,
        vehicle: {
          vehicleType: publicTag.vehicleType || 'car',
          brand: publicTag.brand || 'Vehicle',
          model: publicTag.model || '',
          colour: publicTag.colour || '',
          publicDescription: publicTag.publicDescription || '',
        },
        capabilities: {
          allowAnonymousMessages:
            flags.anonymousChat && publicTag.allowAnonymousMessages !== false,
          allowMaskedCalls:
            flags.maskedCalling &&
            publicTag.allowMaskedCalls === true &&
            callingStatus.configured,
          maskedCallingConfigured: flags.maskedCalling && callingStatus.configured,
          allowEmergency:
            flags.emergencyAlerts && publicTag.allowEmergency !== false,
        },
        featureFlags: {
          anonymousChat: flags.anonymousChat,
          maskedCalling: flags.maskedCalling,
          emergencyAlerts: flags.emergencyAlerts,
          multiLanguageSwitcher: flags.multiLanguageSwitcher,
        },
        issueCategories: flags.emergencyAlerts
          ? DEFAULT_ISSUE_CATEGORIES
          : DEFAULT_ISSUE_CATEGORIES.filter((c) => c.defaultUrgency !== 'emergency'),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to lookup QR tag',
      });
    }
  });

  // Anonymous Visitor Alert Submission + Conversation Initialization
  router.post('/scan/:publicToken/alert', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const publicToken = sanitizeText(req.params.publicToken, 128);
    const rate = checkRateLimit(`scan_alert:${clientIp}:${publicToken}`, 8, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many alerts submitted. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    try {
      const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
      if (!publicTag || publicTag.status !== 'active') {
        res.status(400).json({
          error: 'This QR tag is inactive or revoked and cannot receive alerts.',
        });
        return;
      }

      const tagId = String(publicTag.tagId);
      const routing = await getDocByPath(`tagRouting/${tagId}`);
      if (!routing || routing.status !== 'active' || !routing.ownerId) {
        res.status(400).json({ error: 'Vehicle routing is inactive for this tag.' });
        return;
      }

      const issueCategory = sanitizeText(req.body?.issueCategory, 80);
      if (!issueCategory) {
        res.status(400).json({ error: 'Please select an issue category.' });
        return;
      }

      const message = sanitizeText(req.body?.message, 500);
      const gateNumber = sanitizeText(req.body?.gateNumber, 40);
      const parkingSlot = sanitizeText(req.body?.parkingSlot, 40);
      const locationDescription = sanitizeText(req.body?.locationDescription, 200);
      const flags = await readFlags(res);
      if (!flags) return;
      const anonymousMessagingEnabled =
        flags.anonymousChat && publicTag.allowAnonymousMessages !== false;
      const rawUrgency = sanitizeText(req.body?.urgency, 20);
      let urgency = ['low', 'medium', 'high', 'emergency'].includes(rawUrgency)
        ? rawUrgency
        : issueCategory.toLowerCase().includes('emergency')
          ? 'emergency'
          : 'medium';
      if (!flags.emergencyAlerts && urgency === 'emergency') {
        urgency = 'high';
      }

      const tagScope = tokenHash;
      const vehicleLabel = [
        publicTag.colour,
        publicTag.brand,
        publicTag.model,
      ]
        .filter(Boolean)
        .join(' ')
        .trim() || 'Registered Vehicle';

      const initialText =
        message ||
        `Visitor reported: ${issueCategory}${gateNumber ? ` (Gate: ${gateNumber})` : ''}${parkingSlot ? ` (Slot: ${parkingSlot})` : ''}.`;

      let alertId: string;
      let conversationId: string | undefined;
      let visitorSecureToken: string | undefined;

      const alertVehicleId = String(routing.vehicleId || publicTag.vehicleId || tagId);
      const alertData: Record<string, unknown> = {
        tagId,
        vehicleId: alertVehicleId,
        ownerId: String(routing.ownerId),
        ...(routing.organizationId ? { organizationId: String(routing.organizationId) } : {}),
        vehicleLabel,
        issueCategory,
        message: initialText,
        ...(gateNumber ? { gateNumber } : {}),
        ...(parkingSlot ? { parkingSlot } : {}),
        ...(locationDescription ? { locationDescription } : {}),
        urgency,
        status: 'new',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (anonymousMessagingEnabled) {
        const idempotencyKey = req.body?.idempotencyKey;
        visitorSecureToken = deriveInitialAlertVisitorToken(tagScope, idempotencyKey);
        const visitorTokenHash = sha256Hex(visitorSecureToken);
        alertId = generateId('alt');
        conversationId = generateId('conv');
        const messageId = generateId('msg');
        const conversationStatus = 'waiting_for_owner';
        const messageSequence = 1;
        const canonicalMessage: CanonicalMessage = {
          messageId,
          conversationId,
          senderType: 'visitor',
          text: initialText,
          channel: 'web',
          createdAt: FieldValue.serverTimestamp(),
          sequence: messageSequence,
          schemaVersion: 1,
        };
        const alertBundleData: Record<string, unknown> = {
          ...alertData,
          alertId,
          visitorReference: `VIS-${alertId.slice(-6).toUpperCase()}`,
          conversationId,
          status: projectConversationStatusToAlert(conversationStatus),
        };
        const conversationData: Record<string, unknown> = {
          conversationId,
          alertId,
          tagId,
          vehicleId: alertVehicleId,
          ownerId: String(routing.ownerId),
          visitorTokenHash,
          vehicleLabel,
          issueCategory,
          status: conversationStatus,
          messageSequence,
          lastMessage: {
            messageId,
            senderType: 'visitor',
            text: initialText,
            sequence: messageSequence,
          },
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        const capabilityData: Record<string, unknown> = {
          visitorTokenHash,
          conversationId,
          alertId,
          vehicleLabel,
          issueCategory,
          status: conversationStatus,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        const created = await messaging.createInitialConversation({
          alertId,
          alert: alertBundleData,
          conversationId,
          conversation: conversationData,
          visitorTokenHash,
          capability: capabilityData,
          message: canonicalMessage,
        }, idempotencyKey, tagScope);
        alertId = created.alertId;
        conversationId = created.conversationId;
        if (created.duplicate) {
          res.status(200).json({
            success: true,
            referenceId: `CP-${alertId.slice(-6).toUpperCase()}`,
            alertId,
            ...(conversationId && visitorSecureToken
              ? {
                  conversationId,
                  conversationToken: visitorSecureToken,
                  conversationUrl: `/conversation/${visitorSecureToken}`,
                }
              : {}),
            issueCategory,
            urgency,
            submittedAt: new Date().toISOString(),
            notificationStatus: {
              inApp: { status: 'delivered', detail: 'Alert was already saved to the owner dashboard.' },
              email: { status: 'unavailable', detail: 'Notifications are not resent for an idempotent retry.', mode: 'retry' },
              whatsapp: { status: 'unavailable', detail: 'Notifications are not resent for an idempotent retry.', mode: 'retry' },
              sms: { status: 'unavailable', detail: 'Notifications are not resent for an idempotent retry.', mode: 'retry' },
            },
          });
          return;
        }
      } else {
        alertId = generateId('alt');
        await commitWrites([{
          docPath: `alerts/${alertId}`,
          data: {
            ...alertData,
            alertId,
            visitorReference: `VIS-${alertId.slice(-6).toUpperCase()}`,
          },
        }]);
      }

      // Resolve owner email securely server-side when Admin SDK is available (never exposed to visitor)
      let ownerRecipientEmail: string | undefined;
      let ownerRecipientPhone: string | undefined;
      let ownerWhatsAppNumber: string | undefined;
      let emailAlertsEnabled = true;
      let whatsappAlertsEnabled = false;
      let smsAlertsEnabled = false;
      if (getAdminDb()) {
        try {
          const ownerPrivate = await getDocByPath(`privateProfiles/${String(routing.ownerId)}`);
          const prefs = (ownerPrivate?.preferences as Record<string, unknown>) || {};
          if (prefs.emailAlerts === false) {
            emailAlertsEnabled = false;
          } else if (typeof ownerPrivate?.email === 'string' && ownerPrivate.email.includes('@')) {
            ownerRecipientEmail = ownerPrivate.email;
          }
          whatsappAlertsEnabled = prefs.whatsappAlerts === true;
          smsAlertsEnabled = prefs.smsAlerts === true;
          if (typeof ownerPrivate?.phone === 'string') ownerRecipientPhone = ownerPrivate.phone;
          if (typeof ownerPrivate?.whatsappNumber === 'string') ownerWhatsAppNumber = ownerPrivate.whatsappNumber;
        } catch {
          // Leave undefined; notification status reports honestly
        }
      }

      // Dispatch modular notifications honestly
      const notifPayload = {
        alertId,
        vehicleLabel,
        issueCategory,
        message: initialText,
        urgency,
        timestamp: new Date().toISOString(),
        dashboardLink: '/dashboard/alerts',
        ownerId: String(routing.ownerId),
        tagId,
        ...(ownerRecipientPhone ? { recipientPhone: ownerRecipientPhone } : {}),
        ...(ownerWhatsAppNumber ? { whatsappNumber: ownerWhatsAppNumber } : {}),
        ...(ownerRecipientEmail ? { recipientEmail: ownerRecipientEmail } : {}),
      };
      const [[whatsappResult, smsResult], emailResult] = await Promise.all([
        dispatchOwnerAlertMessages(notifPayload, {
          whatsapp: whatsappAlertsEnabled,
          sms: smsAlertsEnabled,
        }),
        emailAlertsEnabled
          ? EmailNotificationProvider.send(notifPayload)
          : Promise.resolve({
              channel: 'email' as const,
              configured: EmailNotificationProvider.isConfigured(),
              mode: 'live' as const,
              status: 'unavailable' as const,
              detail: 'Owner disabled email alerts in notification preferences.',
            }),
      ]);

      res.status(201).json({
        success: true,
        referenceId: `CP-${alertId.slice(-6).toUpperCase()}`,
        alertId,
        ...(conversationId && visitorSecureToken
          ? {
              conversationId,
              conversationToken: visitorSecureToken,
              conversationUrl: `/conversation/${visitorSecureToken}`,
            }
          : { conversationError: ANONYMOUS_CHAT_DISABLED_ERROR }),
        issueCategory,
        urgency,
        submittedAt: new Date().toISOString(),
        notificationStatus: {
          inApp: { status: 'delivered', detail: 'Alert saved to owner dashboard' },
          email: emailResult,
          whatsapp: whatsappResult,
          sms: smsResult,
        },
      });
    } catch (err) {
      if (
        err instanceof MessageRepositoryError ||
        err instanceof MessageValidationError ||
        err instanceof ConversationAuthorizationError
      ) {
        respondWithMessagingError(res, err);
      } else {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to submit alert',
        });
      }
    }
  });

  // Anonymous Two-Way Conversation Fetch
  router.get('/conversation/:secureToken', async (req: Request, res: Response) => {
    const secureToken = sanitizeText(req.params.secureToken, 128);
    if (!secureToken || secureToken.length < 16) {
      res.status(400).json({ error: 'Invalid conversation token' });
      return;
    }
    const flags = await readFlags(res);
    if (!flags) return;
    if (!flags.anonymousChat) {
      res.status(403).json({ error: 'Anonymous chat is disabled.' });
      return;
    }
    const visitorTokenHash = sha256Hex(secureToken);
    try {
      const conv = await getDocByPath(`publicConversations/${visitorTokenHash}`);
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found or expired.' });
        return;
      }
      if (!(await isConversationMessagingEnabled(conv))) {
        res.status(403).json({ error: ANONYMOUS_CHAT_DISABLED_ERROR });
        return;
      }
      const history = await messaging.getVisitorHistory(secureToken);
      res.json(history);
    } catch (err) {
      respondWithMessagingError(res, err);
    }
  });

  // Anonymous Visitor Sends Follow-up Message
  router.post('/conversation/:secureToken/messages', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const secureToken = sanitizeText(req.params.secureToken, 128);
    const rate = checkRateLimit(`conv_msg:${clientIp}:${secureToken}`, 20, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Message rate limit exceeded. Wait ${rate.retryAfterSec}s.`,
      });
      return;
    }

    if (!secureToken || secureToken.length < 16) {
      res.status(400).json({ error: 'Invalid conversation token' });
      return;
    }

    const flags = await readFlags(res);
    if (!flags) return;
    if (!flags.anonymousChat) {
      res.status(403).json({ error: 'Anonymous chat is disabled.' });
      return;
    }

    const text = sanitizeText(req.body?.message, 1000);
    if (!text) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    const visitorTokenHash = sha256Hex(secureToken);
    try {
      const conv = await getDocByPath(`publicConversations/${visitorTokenHash}`);
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      if (!(await isConversationMessagingEnabled(conv))) {
        res.status(403).json({ error: ANONYMOUS_CHAT_DISABLED_ERROR });
        return;
      }
      const result = await messaging.sendVisitorMessage(secureToken, req.body);
      res.status(201).json({
        success: true,
        messageId: result.messageId,
        duplicate: result.duplicate,
      });
    } catch (err) {
      respondWithMessagingError(res, err);
    }
  });

  // Owner: list alerts through an authenticated, owner-scoped API.
  router.get('/owner/alerts', requireAuth, async (req: AuthedRequest, res: Response) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const records = await queryCollectionEqual('alerts', 'ownerId', req.user.uid, req.idToken);
      const alerts = records
        .filter((record) => typeof record.alertId === 'string' && record.ownerId === req.user!.uid)
        .sort((a, b) => {
          const toMillis = (value: unknown) => {
            if (value instanceof Date) return value.getTime();
            if (typeof value === 'string' || typeof value === 'number') {
              const parsed = typeof value === 'number' ? value : Date.parse(value);
              return Number.isFinite(parsed) ? parsed : 0;
            }
            if (value && typeof value === 'object' && 'toMillis' in value &&
              typeof (value as { toMillis?: unknown }).toMillis === 'function') {
              return (value as { toMillis: () => number }).toMillis();
            }
            return 0;
          };
          return toMillis(b.createdAt) - toMillis(a.createdAt);
        });
      res.json({ alerts });
    } catch (error) {
      console.error('[CarPing] Owner alert listing failed:', error);
      res.status(503).json({ error: 'Alerts are temporarily unavailable.' });
    }
  });

  // Owner: resolve legacy alert-only records without exposing direct client writes.
  router.post('/owner/alerts/:alertId/resolve', requireAuth, async (req: AuthedRequest, res: Response) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const alertId = sanitizeText(req.params.alertId, 128);
    if (!alertId) {
      res.status(400).json({ error: 'Invalid alert.' });
      return;
    }
    try {
      const alert = await getDocByPath(`alerts/${alertId}`, req.idToken);
      if (!alert || alert.ownerId !== req.user.uid || alert.alertId !== alertId) {
        res.status(404).json({ error: 'Alert unavailable.' });
        return;
      }
      if (typeof alert.conversationId === 'string' && alert.conversationId) {
        res.status(409).json({ error: 'Resolve this alert through its conversation.' });
        return;
      }
      if (!['resolved', 'closed'].includes(String(alert.status))) {
        await commitWrites([{
          docPath: `alerts/${alertId}`,
          data: {
            status: 'resolved',
            resolvedAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'resolvedAt', 'updatedAt'],
        }], req.idToken);
      }
      res.json({ success: true, alertId, status: 'resolved' });
    } catch (error) {
      console.error('[CarPing] Legacy alert resolution failed:', error);
      res.status(503).json({ error: 'Unable to resolve this alert right now.' });
    }
  });

  router.get('/conversations', requireAuth, async (req: AuthedRequest, res: Response) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      res.json(await messaging.getOwnerConversationSnapshot(
        req.user.uid,
        req.query.messageCursor,
        req.query.messageLimit,
      ));
    } catch (error) {
      respondWithMessagingError(res, error);
    }
  });

  router.get(
    '/conversations/:conversationId/messages',
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      try {
        res.json(await messaging.getOwnerHistory(
          req.params.conversationId,
          req.user.uid,
          typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
          req.query.limit,
        ));
      } catch (error) {
        respondWithMessagingError(res, error);
      }
    },
  );

  router.post(
    '/conversations/:conversationId/messages',
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const rate = checkRateLimit(`owner_message:${req.user.uid}`, 60, 5 * 60 * 1000);
      if (!rate.allowed) {
        res.status(429).json({
          error: `Message rate limit exceeded. Wait ${rate.retryAfterSec}s.`,
        });
        return;
      }
      try {
        const result = await messaging.sendOwnerMessage(
          req.params.conversationId,
          req.user.uid,
          req.body,
        );
        res.status(201).json({ success: true, ...result });
      } catch (error) {
        respondWithMessagingError(res, error);
      }
    },
  );

  router.post(
    '/conversations/:conversationId/resolve',
    requireAuth,
    async (req: AuthedRequest, res: Response) => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      try {
        res.json(await messaging.resolveConversation(req.params.conversationId, req.user.uid));
      } catch (error) {
        respondWithMessagingError(res, error);
      }
    },
  );

  // Masked Calling Request (never fakes success when unconfigured)
  router.post('/call-request', async (req: Request, res: Response) => {
    const publicToken = sanitizeText(req.body?.publicToken, 128);
    const visitorPhone = sanitizeText(req.body?.visitorPhone, 20);
    const alertId = sanitizeText(req.body?.alertId, 128);
    const consent = req.body?.consent === true;

    if (!publicToken || !visitorPhone || !alertId || !consent) {
      res.status(400).json({
        error: 'A valid QR token, alert, visitor phone number, and explicit call consent are required.',
      });
      return;
    }

    const clientIp = req.ip || 'unknown';
    const callRate = checkRateLimit(`masked_call:${clientIp}:${publicToken}`, 3, 15 * 60 * 1000);
    if (!callRate.allowed) {
      res.status(429).json({ error: `Too many call requests. Please wait ${callRate.retryAfterSec} seconds.` });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
    if (!publicTag || publicTag.status !== 'active') {
      res.status(404).json({ error: 'Active CarPing QR tag not found.' });
      return;
    }
    const flags = await readFlags(res);
    if (!flags) return;
    if (!flags.maskedCalling) {
      res.status(403).json({ error: 'Masked calling is disabled.' });
      return;
    }
    if (!publicTag.allowMaskedCalls) {
      res.status(403).json({
        error: 'The vehicle owner has disabled masked calling for this vehicle. Please use anonymous messaging instead.',
      });
      return;
    }

    const tagId = sanitizeText(publicTag.tagId, 128);
    const routing = tagId ? await getDocByPath(`tagRouting/${tagId}`) : null;
    const alert = await getDocByPath(`alerts/${alertId}`);
    if (!tagId || !routing || routing.status !== 'active' || !routing.ownerId || !alert ||
      maskedCallAlertRejection(alert, tagId, String(routing.ownerId))) {
      res.status(404).json({ error: 'A matching active CarPing alert was not found.' });
      return;
    }
    const ownerPrivate = await getDocByPath(`privateProfiles/${String(routing.ownerId)}`);
    if (!ownerPrivate || !normalizeE164(ownerPrivate.phone)) {
      res.status(503).json({ error: 'The vehicle owner is not available for masked calling.' });
      return;
    }

    const result = await MaskedCallingProvider.initiateCall({
      alertId,
      tagId,
      ownerId: String(routing.ownerId),
      visitorPhone,
    });
    if (!result.ok) {
      res.status(503).json({
        error: result.message,
        status: result.status,
      });
      return;
    }
    res.json(result);
  });

  async function loadUserDigitalState(uid: string, idToken?: string) {
    const [tags, orders] = await Promise.all([
      queryCollectionEqual('qrTags', 'ownerId', uid, idToken),
      queryCollectionEqual('orders', 'userId', uid, idToken),
    ]);

    const paidDigitalCapacities = new Map<string, number>();
    const paidOrderIds = new Set<string>();
    for (const o of orders) {
      if (o.paymentStatus !== 'paid') continue;
      const oId = String(o.orderId || '');
      if (!oId) continue;
      paidOrderIds.add(oId);
      const items = Array.isArray(o.items) ? (o.items as Array<Record<string, unknown>>) : [];
      const digitalCap = items
        .filter((it) => it.tagType === 'digital')
        .reduce(
          (sum, it) => sum + Number(it.tagCount || 1) * Number(it.quantity || 1),
          0
        );
      if (digitalCap > 0) {
        paidDigitalCapacities.set(oId, digitalCap);
      }
    }

    const nonRevokedDigital = tags.filter(
      (t) => t.tagType === 'digital' && t.status !== 'revoked'
    );

    const existingTagIds = new Set(tags.map((t) => String(t.tagId || '')));
    const usedPerOrder = new Map<string, number>();
    for (const t of tags) {
      const oId = String(t.orderId || '');
      if (oId) {
        usedPerOrder.set(oId, (usedPerOrder.get(oId) || 0) + 1);
      }
    }
    for (const o of orders) {
      if (o.paymentStatus !== 'paid') continue;
      const oId = String(o.orderId || '');
      const shipping = (o.shippingDetails as Record<string, unknown> | undefined) || {};
      const targetTagId = String(shipping.targetTagId || '');
      if (oId && targetTagId && existingTagIds.has(targetTagId)) {
        usedPerOrder.set(oId, Math.max(usedPerOrder.get(oId) || 0, 1));
      }
    }

    let availablePaidOrderId: string | null = null;
    for (const [oId, cap] of paidDigitalCapacities.entries()) {
      if ((usedPerOrder.get(oId) || 0) < cap) {
        availablePaidOrderId = oId;
        break;
      }
    }

    const isTagPaid = (t: Record<string, unknown>) =>
      t.paymentStatus === 'paid' ||
      (typeof t.orderId === 'string' && paidOrderIds.has(t.orderId));

    const unassignedPaidTag = nonRevokedDigital.find(
      (t) => !t.vehicleId && isTagPaid(t)
    );
    const unpaidDigitalTags = nonRevokedDigital.filter((t) => !isTagPaid(t));

    return {
      tags,
      orders,
      nonRevokedDigital,
      paidOrderIds,
      availablePaidOrderId,
      unassignedPaidTag,
      unpaidDigitalTags,
      isTagPaid,
    };
  }

  // Generate Digital QR Tag (with optional vehicleId; respects 1-per-vehicle & payment status)
  router.post('/tags/generate-digital', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({
        error: 'Please verify your email address before generating a QR tag.',
      });
      return;
    }

    const flags = await readFlags(res, idToken);
    if (!flags) return;
    if (!flags.digitalQrGeneration) {
      res.status(403).json({
        error: 'Digital QR generation is currently disabled by your platform administrator.',
      });
      return;
    }

    const vehicleId = sanitizeText(req.body?.vehicleId, 128);

    try {
      let vehicle: Record<string, unknown> | null = null;
      if (vehicleId) {
        vehicle = await getDocByPath(`vehicles/${vehicleId}`, idToken);
        if (!vehicle) {
          res.status(404).json({ error: 'Vehicle not found.' });
          return;
        }
        if (vehicle.ownerId !== user.uid && !(await isUserAdmin(user, idToken))) {
          res.status(403).json({ error: 'You do not own this vehicle.' });
          return;
        }
      }

      const state = await loadUserDigitalState(user.uid, idToken);

      if (vehicleId) {
        const existingForVehicle = state.nonRevokedDigital.find(
          (t) => String(t.vehicleId || '') === vehicleId
        );
        if (existingForVehicle) {
          res.status(409).json({
            error: `This vehicle already has a Digital QR tag (${String(existingForVehicle.tagId)}). Only one digital QR tag is allowed per vehicle.`,
            existingTagId: existingForVehicle.tagId,
          });
          return;
        }
      }

      if (
        state.unpaidDigitalTags.length > 0 &&
        !state.availablePaidOrderId &&
        !state.unassignedPaidTag
      ) {
        const pendingTag = state.unpaidDigitalTags[0];
        res.status(402).json({
          error: `Complete payment for your existing Digital QR tag (${String(pendingTag.tagId)}) before generating a new one.`,
          pendingTagId: String(pendingTag.tagId),
        });
        return;
      }

      // If user already has an unassigned paid digital tag and now passes a vehicleId, bind & activate it
      if (vehicleId && vehicle && state.unassignedPaidTag) {
        const tag = state.unassignedPaidTag;
        const tagId = String(tag.tagId);
        const publicToken = String(tag.publicToken || '');
        const publicTokenHash = String(tag.publicTokenHash || '');
        const pubSettings = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};
        const auditId = generateId('aud');

        await commitWrites(
          [
            {
              docPath: `qrTags/${tagId}`,
              data: {
                vehicleId,
                paymentStatus: 'paid',
                status: 'active',
                activatedAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
              mergeFields: ['vehicleId', 'paymentStatus', 'status', 'activatedAt', 'updatedAt'],
            },
            {
              docPath: `publicTagIndex/${publicTokenHash}`,
              data: {
                publicTokenHash,
                tagId,
                vehicleId,
                ...(vehicle.organizationId
                  ? { organizationId: String(vehicle.organizationId) }
                  : {}),
                vehicleType: String(vehicle.vehicleType || 'car'),
                brand: String(vehicle.brand || ''),
                model: String(vehicle.model || ''),
                colour: String(vehicle.colour || ''),
                publicDescription: String(vehicle.description || ''),
                status: 'active',
                allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
                allowMaskedCalls: pubSettings.allowMaskedCalls === true,
                allowEmergency: pubSettings.allowEmergency !== false,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `tagRouting/${tagId}`,
              data: {
                tagId,
                ownerId: user.uid,
                vehicleId,
                ...(vehicle.organizationId
                  ? { organizationId: String(vehicle.organizationId) }
                  : {}),
                status: 'active',
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: user.uid,
                action: 'DIGITAL_QR_VEHICLE_ATTACHED',
                entityType: 'qrTag',
                entityId: tagId,
                details: { vehicleId, status: 'active' },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        );

        res.status(200).json({
          success: true,
          tagId,
          publicToken,
          status: 'active',
          paymentStatus: 'paid',
          scanUrl: `/scan/${publicToken}`,
        });
        return;
      }

      const hasPaidSlot = Boolean(state.availablePaidOrderId);
      const paymentStatus = hasPaidSlot ? 'paid' : 'pending';
      const initialStatus = hasPaidSlot
        ? vehicleId
          ? 'active'
          : 'pending_activation'
        : 'temporarily_disabled';

      const tagId = generateId('tag');
      const publicToken = generateSecureToken(24);
      const publicTokenHash = sha256Hex(publicToken);
      const auditId = generateId('aud');
      const pubSettings = (vehicle?.publicDisplaySettings as Record<string, unknown>) || {};

      await commitWrites(
        [
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              ownerId: user.uid,
              ...(vehicleId ? { vehicleId } : {}),
              ...(vehicle?.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              ...(state.availablePaidOrderId ? { orderId: state.availablePaidOrderId } : {}),
              paymentStatus,
              tagType: 'digital',
              status: initialStatus,
              scanCount: 0,
              ...(initialStatus === 'active'
                ? { activatedAt: SERVER_TIMESTAMP_SENTINEL }
                : {}),
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              ...(vehicleId ? { vehicleId } : {}),
              ...(vehicle?.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              vehicleType: String(vehicle?.vehicleType || 'car'),
              brand: String(vehicle?.brand || ''),
              model: String(vehicle?.model || ''),
              colour: String(vehicle?.colour || ''),
              publicDescription: String(vehicle?.description || ''),
              status: initialStatus,
              allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
              allowMaskedCalls: pubSettings.allowMaskedCalls === true,
              allowEmergency: pubSettings.allowEmergency !== false,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagRouting/${tagId}`,
            data: {
              tagId,
              ownerId: user.uid,
              ...(vehicleId ? { vehicleId } : {}),
              ...(vehicle?.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              status: initialStatus,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: user.uid,
              action: 'DIGITAL_QR_GENERATED',
              entityType: 'qrTag',
              entityId: tagId,
              details: {
                vehicleId: vehicleId || null,
                paymentStatus,
                status: initialStatus,
              },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.status(201).json({
        success: true,
        tagId,
        publicToken,
        status: initialStatus,
        paymentStatus,
        scanUrl: `/scan/${publicToken}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate digital QR tag',
      });
    }
  });

  // Attach / Assign a Vehicle to an existing QR Tag (enforces 1 digital QR per vehicle & payment-gated activation)
  router.post('/tags/attach-vehicle', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Email verification required.' });
      return;
    }

    const tagId = sanitizeText(req.body?.tagId, 128);
    const vehicleId = sanitizeText(req.body?.vehicleId, 128);
    if (!tagId || !vehicleId) {
      res.status(400).json({ error: 'tagId and vehicleId are required.' });
      return;
    }

    try {
      const [tag, vehicle] = await Promise.all([
        getDocByPath(`qrTags/${tagId}`, idToken),
        getDocByPath(`vehicles/${vehicleId}`, idToken),
      ]);
      if (!tag) {
        res.status(404).json({ error: 'QR tag not found.' });
        return;
      }
      if (!vehicle) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }

      const userIsAdmin = await isUserAdmin(user, idToken);
      const tagOwnerId = String(tag.ownerId || user.uid);
      if ((tag.ownerId !== user.uid && !userIsAdmin) || vehicle.ownerId !== tagOwnerId) {
        res.status(403).json({ error: 'The selected vehicle must belong to this QR tag owner.' });
        return;
      }
      if (tag.status === 'revoked') {
        res.status(400).json({ error: 'Revoked tags cannot be assigned to a vehicle.' });
        return;
      }
      let hasUsedPhysicalPin = false;
      if (tag.tagType !== 'digital') {
        const adminDb = getAdminDb();
        if (adminDb) {
          const credentialSnap = await adminDb.doc(`tagActivationCredentials/${tagId}`).get();
          const credential = credentialSnap.exists
            ? (credentialSnap.data() as Record<string, unknown>)
            : null;
          hasUsedPhysicalPin = Boolean(
            credential && credential.status === 'used' && credential.usedBy === tagOwnerId
          );
        }
        if (!hasUsedPhysicalPin) {
          res.status(409).json({
            error: 'Activate this physical sticker with its PIN before attaching or changing its vehicle.',
          });
          return;
        }
      }

      const ownerId = String(tag.ownerId || user.uid);
      const state = await loadUserDigitalState(ownerId, idToken);
      if (tag.tagType === 'digital') {
        const duplicate = state.nonRevokedDigital.find(
          (t) => String(t.vehicleId || '') === vehicleId && String(t.tagId) !== tagId
        );
        if (duplicate) {
          res.status(409).json({
            error: `Selected vehicle already has Digital QR tag (${String(duplicate.tagId)}). Only one digital QR tag is allowed per vehicle.`,
          });
          return;
        }
      }

      const isPaid = tag.tagType === 'digital' ? state.isTagPaid(tag) : hasUsedPhysicalPin;
      const nextStatus = isPaid ? 'active' : 'temporarily_disabled';
      const publicTokenHash = String(tag.publicTokenHash || '');
      const pubSettings = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};
      const auditId = generateId('aud');

      const writes: CommitWrite[] = [
        {
          docPath: `qrTags/${tagId}`,
          data: {
            vehicleId,
            status: nextStatus,
            ...(isPaid ? { paymentStatus: 'paid', activatedAt: SERVER_TIMESTAMP_SENTINEL } : {}),
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: isPaid
            ? ['vehicleId', 'status', 'paymentStatus', 'activatedAt', 'updatedAt']
            : ['vehicleId', 'status', 'updatedAt'],
        },
        {
          docPath: `tagRouting/${tagId}`,
          data: {
            tagId,
            ownerId,
            vehicleId,
            ...(vehicle.organizationId
              ? { organizationId: String(vehicle.organizationId) }
              : {}),
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            action: 'TAG_VEHICLE_ATTACHED',
            entityType: 'qrTag',
            entityId: tagId,
            details: { vehicleId, status: nextStatus, paymentStatus: isPaid ? 'paid' : 'pending' },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ];

      if (publicTokenHash) {
        writes.push({
          docPath: `publicTagIndex/${publicTokenHash}`,
          data: {
            publicTokenHash,
            tagId,
            vehicleId,
            ...(vehicle.organizationId
              ? { organizationId: String(vehicle.organizationId) }
              : {}),
            vehicleType: String(vehicle.vehicleType || 'car'),
            brand: String(vehicle.brand || ''),
            model: String(vehicle.model || ''),
            colour: String(vehicle.colour || ''),
            publicDescription: String(vehicle.description || ''),
            status: nextStatus,
            allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
            allowMaskedCalls: pubSettings.allowMaskedCalls === true,
            allowEmergency: pubSettings.allowEmergency !== false,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        });
      }

      await commitWrites(writes, idToken);

      res.json({
        success: true,
        tagId,
        vehicleId,
        status: nextStatus,
        paymentStatus: isPaid ? 'paid' : 'pending',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to attach vehicle to QR tag',
      });
    }
  });

  // Physical Sticker Activation via Separate 12-Character Single-Use PIN
  router.post('/tags/activate', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({
        error: 'Email verification is required before activating a physical sticker.',
      });
      return;
    }

    const flags = await readFlags(res, idToken);
    if (!flags) return;
    if (!flags.physicalStickerActivation) {
      res.status(403).json({
        error: 'Physical sticker PIN activation is currently disabled by the administrator.',
      });
      return;
    }
    if (!getAdminDb()) {
      res.status(503).json({
        error: 'Secure physical sticker activation requires the CarPing API with Firebase Admin SDK configured.',
      });
      return;
    }

    const tagOrTokenInput = sanitizeText(req.body?.tagInput, 160);
    const pinInput = sanitizeText(req.body?.activationPin, 40);
    const vehicleId = sanitizeText(req.body?.vehicleId, 128);

    if (!tagOrTokenInput || !pinInput || !vehicleId) {
      res.status(400).json({
        error: 'Tag ID (or scanned QR URL), Activation PIN, and Target Vehicle are required.',
      });
      return;
    }

    const rate = checkRateLimit(`pin_activate:${user.uid}`, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many activation attempts. Try again in ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    try {
      // Allow pasting full scan URL, publicToken, or tagId
      let tagId = tagOrTokenInput;
      if (tagOrTokenInput.includes('/scan/')) {
        const extractedToken = tagOrTokenInput.split('/scan/')[1].split(/[?#]/)[0];
        const pub = await getDocByPath(`publicTagIndex/${sha256Hex(extractedToken)}`, idToken);
        if (pub?.tagId) tagId = String(pub.tagId);
      } else if (!tagOrTokenInput.startsWith('tag_')) {
        const pub = await getDocByPath(`publicTagIndex/${sha256Hex(tagOrTokenInput)}`, idToken);
        if (pub?.tagId) tagId = String(pub.tagId);
      }

      const normalized = normalizePin(pinInput);
      if (normalized.length !== 12) {
        res.status(400).json({ error: 'Please enter the full 12-character activation PIN.' });
        return;
      }
      const auditId = generateId('aud');
      const isAdmin = await isUserAdmin(user, idToken);
      const adminDb = getAdminDb()!;
      const activationResult = await adminDb.runTransaction(async (transaction) => {
        const tagRef = adminDb.doc(`qrTags/${tagId}`);
        const credentialRef = adminDb.doc(`tagActivationCredentials/${tagId}`);
        const vehicleRef = adminDb.doc(`vehicles/${vehicleId}`);
        const routingRef = adminDb.doc(`tagRouting/${tagId}`);
        const inventoryQuery = adminDb.collection('tagInventory').where('tagId', '==', tagId).limit(1);
        const [tagSnap, credentialSnap, vehicleSnap, routingSnap, inventorySnap] = await Promise.all([
          transaction.get(tagRef),
          transaction.get(credentialRef),
          transaction.get(vehicleRef),
          transaction.get(routingRef),
          transaction.get(inventoryQuery),
        ]);
        if (!tagSnap.exists || !credentialSnap.exists) return { kind: 'not_found' as const };
        if (!vehicleSnap.exists) return { kind: 'vehicle_forbidden' as const };

        const tag = tagSnap.data() as Record<string, unknown>;
        const credential = credentialSnap.data() as Record<string, unknown>;
        const vehicle = vehicleSnap.data() as Record<string, unknown>;
        if (vehicle.ownerId !== user.uid && !isAdmin) {
          return { kind: 'vehicle_forbidden' as const };
        }
        if (tag.status !== 'pending_activation') {
          return { kind: 'tag_not_pending' as const, status: String(tag.status || 'unknown') };
        }
        if (tag.ownerId && tag.ownerId !== user.uid && !isAdmin) {
          return { kind: 'owner_conflict' as const };
        }
        if (routingSnap.exists) {
          const routing = routingSnap.data() as Record<string, unknown>;
          if (routing.status === 'active' && routing.ownerId !== user.uid && !isAdmin) {
            return { kind: 'owner_conflict' as const };
          }
        }
        if (!isActivationCredentialPending(credential.status)) {
          return { kind: 'credential_not_pending' as const, status: String(credential.status || 'unknown') };
        }
        const publicTokenHash = sanitizeText(tag.publicTokenHash, 128);
        if (!/^[a-f\d]{64}$/i.test(publicTokenHash)) {
          return { kind: 'invalid_public_index' as const };
        }

        const attempts = Number(credential.failedAttempts || 0);
        if (!hasActivationPinAttemptsRemaining(attempts)) {
          return { kind: 'locked' as const };
        }
        const pinHashVersion = credential.pinHashVersion === undefined
          ? 1
          : credential.pinHashVersion;
        if (pinHashVersion !== 1 && pinHashVersion !== 2) {
          return { kind: 'unsupported_hash_version' as const };
        }
        const pinMatches = verifyActivationPinHash(
          normalized,
          String(credential.pinSalt || ''),
          String(credential.activationPinHash || ''),
          pinHashVersion
        );
        if (!pinMatches) {
          const nextAttempts = attempts + 1;
          transaction.set(credentialRef, {
            failedAttempts: nextAttempts,
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
          return { kind: 'incorrect_pin' as const, nextAttempts };
        }

        const vehicleSettings = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};
        const organizationId = vehicle.organizationId ? String(vehicle.organizationId) : undefined;
        const publicIndexRef = adminDb.doc(`publicTagIndex/${publicTokenHash}`);
        transaction.set(credentialRef, {
          status: 'used',
          usedBy: user.uid,
          usedAt: new Date().toISOString(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        transaction.set(tagRef, {
          status: 'active',
          ownerId: user.uid,
          vehicleId,
          activatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        transaction.set(publicIndexRef, {
          publicTokenHash,
          tagId,
          vehicleId,
          ...(organizationId ? { organizationId } : {}),
          vehicleType: String(vehicle.vehicleType || 'car'),
          brand: String(vehicle.brand || ''),
          model: String(vehicle.model || ''),
          colour: String(vehicle.colour || ''),
          publicDescription: String(vehicle.description || ''),
          status: 'active',
          allowAnonymousMessages: vehicleSettings.allowAnonymousMessages !== false,
          allowMaskedCalls: vehicleSettings.allowMaskedCalls === true,
          allowEmergency: vehicleSettings.allowEmergency !== false,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        transaction.set(routingRef, {
          tagId,
          ownerId: user.uid,
          vehicleId,
          ...(organizationId ? { organizationId } : {}),
          status: 'active',
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        if (!inventorySnap.empty) {
          transaction.set(inventorySnap.docs[0].ref, {
            fulfilmentStatus: 'delivered',
            assignmentStatus: 'activated',
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
        const orderId = sanitizeText(tag.orderId, 128);
        if (orderId) {
          transaction.set(adminDb.doc(`orders/${orderId}`), {
            fulfilmentStatus: 'delivered',
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
        transaction.set(adminDb.doc(`auditLogs/${auditId}`), {
          auditId,
          actorId: user.uid,
          action: 'PHYSICAL_TAG_ACTIVATED',
          entityType: 'qrTag',
          entityId: tagId,
          details: { vehicleId },
          timestamp: FieldValue.serverTimestamp(),
        });
        return { kind: 'activated' as const };
      });

      if (activationResult.kind === 'not_found') {
        res.status(404).json({ error: 'Physical sticker record or activation credential not found.' });
        return;
      }
      if (activationResult.kind === 'vehicle_forbidden') {
        res.status(403).json({ error: 'Selected vehicle does not belong to your account.' });
        return;
      }
      if (activationResult.kind === 'tag_not_pending') {
        res.status(400).json({
          error: activationResult.status === 'active'
            ? 'This sticker has already been activated and cannot be claimed again.'
            : `This sticker cannot be activated (current status: ${activationResult.status}).`,
        });
        return;
      }
      if (activationResult.kind === 'owner_conflict') {
        res.status(403).json({ error: 'This sticker is already assigned to another owner.' });
        return;
      }
      if (activationResult.kind === 'credential_not_pending') {
        res.status(400).json({ error: `Activation PIN is ${activationResult.status} and cannot be reused.` });
        return;
      }
      if (activationResult.kind === 'locked') {
        res.status(423).json({
          error: 'This sticker has been locked due to repeated invalid PIN attempts. Please request a replacement activation credential.',
        });
        return;
      }
      if (activationResult.kind === 'unsupported_hash_version') {
        res.status(500).json({ error: 'Activation credential has an unsupported PIN hash version.' });
        return;
      }
      if (activationResult.kind === 'invalid_public_index') {
        res.status(409).json({ error: 'This sticker has invalid public routing data and cannot be activated.' });
        return;
      }
      if (activationResult.kind === 'incorrect_pin') {
        res.status(400).json({
          error: `Incorrect activation PIN. ${Math.max(0, 5 - activationResult.nextAttempts)} attempt(s) remaining before lockout.`,
        });
        return;
      }

      res.json({
        success: true,
        tagId,
        vehicleId,
        message:
          'Your CarPing sticker is now active. Anyone scanning this sticker can contact you without seeing your mobile number.',
      });
    } catch (err) {
      if (err instanceof ActivationPinPepperConfigurationError) {
        res.status(503).json({
          error: 'Activation PIN verification is unavailable due to server pepper configuration.',
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Activation failed',
      });
    }
  });

  // Update QR Tag Lifecycle Status (Pause / Resume / Report Lost / Revoke / Cancel Revoke Restore)
  router.post('/tags/status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const tagId = sanitizeText(req.body?.tagId, 128);
    const nextStatus = sanitizeText(req.body?.status, 40);
    const allowedStatuses = ['active', 'temporarily_disabled', 'lost', 'revoked', 'restore'];
    if (!tagId || !allowedStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Valid tagId and lifecycle status required.' });
      return;
    }

    try {
      const tag = await getDocByPath(`qrTags/${tagId}`, idToken);
      if (!tag) {
        res.status(404).json({ error: 'QR tag not found.' });
        return;
      }
      const isAdmin = await isUserAdmin(user, idToken);
      if (tag.ownerId !== user.uid && !isAdmin) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }

      let hasUsedPhysicalPin = false;
      if (tag.tagType !== 'digital') {
        const adminDb = getAdminDb();
        if (adminDb) {
          const credentialSnap = await adminDb.doc(`tagActivationCredentials/${tagId}`).get();
          const credential = credentialSnap.exists
            ? (credentialSnap.data() as Record<string, unknown>)
            : null;
          hasUsedPhysicalPin = Boolean(
            credential &&
            credential.status === 'used' &&
            credential.usedBy === String(tag.ownerId || user.uid)
          );
        }
      }

      if (nextStatus === 'restore') {
        if (tag.status !== 'revoked') {
          res.status(400).json({ error: 'Only revoked tags can be restored.' });
          return;
        }

        const ownerId = String(tag.ownerId || user.uid);
        const state = await loadUserDigitalState(ownerId, idToken);
        const isPaid =
          tag.tagType === 'digital' ? state.isTagPaid(tag) : hasUsedPhysicalPin;

        let keepVehicle: Record<string, unknown> | null = null;
        let keepVehicleId = '';
        let detachedReason: 'deleted_vehicle' | 'duplicate_vehicle_tag' | null = null;
        const rawVehicleId = String(tag.vehicleId || '');

        if (rawVehicleId) {
          const vDoc = await getDocByPath(`vehicles/${rawVehicleId}`, idToken);
          if (!vDoc || vDoc.ownerId !== ownerId) {
            detachedReason = 'deleted_vehicle';
          } else if (
            tag.tagType === 'digital' &&
            state.nonRevokedDigital.some(
              (t) => String(t.vehicleId || '') === rawVehicleId && String(t.tagId) !== tagId
            )
          ) {
            detachedReason = 'duplicate_vehicle_tag';
          } else {
            keepVehicle = vDoc;
            keepVehicleId = rawVehicleId;
          }
        }

        let restoredStatus = 'temporarily_disabled';
        if (tag.tagType === 'digital') {
          if (!isPaid) {
            restoredStatus = 'temporarily_disabled';
          } else if (keepVehicleId) {
            restoredStatus = 'active';
          } else {
            restoredStatus = 'pending_activation';
          }
        } else {
          restoredStatus = isPaid && keepVehicleId ? 'active' : 'pending_activation';
        }

        const tagPatch: Record<string, unknown> = {
          status: restoredStatus,
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        };
        const tagMergeFields = ['status', 'updatedAt'];

        if (!keepVehicleId) {
          if ('vehicleId' in tag) {
            tagPatch.vehicleId = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('vehicleId');
          }
          if ('organizationId' in tag) {
            tagPatch.organizationId = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('organizationId');
          }
        }
        if (tag.tagType === 'digital' && !isPaid) {
          if ('activatedAt' in tag) {
            tagPatch.activatedAt = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('activatedAt');
          }
        } else if (restoredStatus === 'active' && !tag.activatedAt) {
          tagPatch.activatedAt = SERVER_TIMESTAMP_SENTINEL;
          tagMergeFields.push('activatedAt');
        }
        if (tag.tagType === 'digital' && isPaid && tag.paymentStatus !== 'paid') {
          tagPatch.paymentStatus = 'paid';
          tagMergeFields.push('paymentStatus');
        }

        const publicTokenHash = String(tag.publicTokenHash || '');
        const auditId = generateId('aud');
        const restoreWrites: CommitWrite[] = [
          {
            docPath: `qrTags/${tagId}`,
            data: tagPatch,
            mergeFields: tagMergeFields,
          },
          {
            docPath: `tagRouting/${tagId}`,
            data: {
              tagId,
              ownerId,
              ...(keepVehicleId ? { vehicleId: keepVehicleId } : {}),
              ...(keepVehicle?.organizationId
                ? { organizationId: String(keepVehicle.organizationId) }
                : {}),
              status: restoredStatus,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: user.uid,
              action: 'TAG_REVOKE_CANCELLED',
              entityType: 'qrTag',
              entityId: tagId,
              details: {
                restoredStatus,
                vehicleId: keepVehicleId || null,
                detachedReason,
              },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ];

        if (publicTokenHash) {
          const pubSettings =
            (keepVehicle?.publicDisplaySettings as Record<string, unknown> | undefined) || {};
          restoreWrites.push({
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: keepVehicle
              ? {
                  publicTokenHash,
                  tagId,
                  vehicleId: keepVehicleId,
                  ...(keepVehicle.organizationId
                    ? { organizationId: String(keepVehicle.organizationId) }
                    : {}),
                  vehicleType: String(keepVehicle.vehicleType || 'car'),
                  brand: String(keepVehicle.brand || ''),
                  model: String(keepVehicle.model || ''),
                  colour: String(keepVehicle.colour || ''),
                  publicDescription: String(keepVehicle.description || ''),
                  status: restoredStatus,
                  allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
                  allowMaskedCalls: pubSettings.allowMaskedCalls === true,
                  allowEmergency: pubSettings.allowEmergency !== false,
                  updatedAt: SERVER_TIMESTAMP_SENTINEL,
                }
              : {
                  publicTokenHash,
                  tagId,
                  vehicleType: 'car',
                  brand: '',
                  model: '',
                  colour: '',
                  publicDescription: '',
                  status: restoredStatus,
                  allowAnonymousMessages: true,
                  allowMaskedCalls: false,
                  allowEmergency: true,
                  updatedAt: SERVER_TIMESTAMP_SENTINEL,
                },
          });
        }

        await commitWrites(restoreWrites, idToken);
        res.json({
          success: true,
          tagId,
          status: restoredStatus,
          vehicleId: keepVehicleId || null,
          isPaid,
          detachedReason,
        });
        return;
      }

      if (tag.status === 'revoked' && !isAdmin) {
        res.status(400).json({ error: 'Use Cancel Revoke (restore) to reactivate a revoked tag.' });
        return;
      }

      if (tag.tagType === 'digital' && nextStatus === 'active') {
        let isPaid = tag.paymentStatus === 'paid';
        if (!isPaid && typeof tag.orderId === 'string' && tag.orderId) {
          const linkedOrder = await getDocByPath(`orders/${tag.orderId}`, idToken);
          isPaid = Boolean(linkedOrder && linkedOrder.paymentStatus === 'paid');
        }
        if (!isPaid) {
          res.status(402).json({
            error: 'Payment must be completed before activating this Digital QR tag.',
          });
          return;
        }
        if (!tag.vehicleId) {
          res.status(400).json({
            error: 'Please attach a vehicle to this Digital QR tag before activating it.',
          });
          return;
        }
      }

      if (nextStatus === 'active') {
        if (tag.tagType !== 'digital' && !hasUsedPhysicalPin) {
          res.status(409).json({
            error: 'Physical stickers can only be activated after their PIN has been successfully consumed.',
          });
          return;
        }
        const ownerId = String(tag.ownerId || user.uid);
        const linkedVehicle = tag.vehicleId
          ? await getDocByPath(`vehicles/${String(tag.vehicleId)}`, idToken)
          : null;
        if (!linkedVehicle || linkedVehicle.ownerId !== ownerId) {
          res.status(403).json({
            error: 'The linked vehicle must exist and belong to the QR tag owner before activation.',
          });
          return;
        }
      }

      const publicTokenHash = String(tag.publicTokenHash);
      const existingPub = await getDocByPath(`publicTagIndex/${publicTokenHash}`, idToken);
      const auditId = generateId('aud');

      const writes: CommitWrite[] = [
        {
          docPath: `qrTags/${tagId}`,
          data: {
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'updatedAt'],
        },
        {
          docPath: `tagRouting/${tagId}`,
          data: {
            tagId,
            ownerId: String(tag.ownerId || user.uid),
            ...(tag.vehicleId ? { vehicleId: String(tag.vehicleId) } : {}),
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            action: `TAG_STATUS_${nextStatus.toUpperCase()}`,
            entityType: 'qrTag',
            entityId: tagId,
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ];

      if (existingPub) {
        writes.push({
          docPath: `publicTagIndex/${publicTokenHash}`,
          data: {
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'updatedAt'],
        });
      }

      await commitWrites(writes, idToken);
      res.json({ success: true, tagId, status: nextStatus });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update tag status',
      });
    }
  });

  // Delete a Revoked QR Tag permanently (Owner or Admin)
  router.delete('/tags/:tagId', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const tagId = sanitizeText(req.params.tagId, 128);
    if (!tagId) {
      res.status(400).json({ error: 'Valid tagId is required.' });
      return;
    }

    try {
      const tag = await getDocByPath(`qrTags/${tagId}`, idToken);
      if (!tag) {
        res.status(404).json({ error: 'QR tag not found.' });
        return;
      }
      const userIsAdmin = await isUserAdmin(user, idToken);
      if (tag.ownerId !== user.uid && !userIsAdmin) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      if (tag.status !== 'revoked' && !userIsAdmin) {
        res.status(400).json({
          error: 'Only revoked QR tags can be deleted. Please revoke this tag first.',
        });
        return;
      }

      const publicTokenHash = String(tag.publicTokenHash || '');
      const deletes: Array<Promise<void>> = [
        deleteDocByPath(`qrTags/${tagId}`, idToken),
        deleteDocByPath(`tagRouting/${tagId}`, idToken).catch(() => {}),
      ];
      if (publicTokenHash) {
        deletes.push(deleteDocByPath(`publicTagIndex/${publicTokenHash}`, idToken).catch(() => {}));
      }
      if (getAdminDb()) {
        deletes.push(deleteDocByPath(`tagActivationCredentials/${tagId}`).catch(() => {}));
      }
      await Promise.all(deletes);

      const auditId = generateId('aud');
      await commitWrites(
        [
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: user.uid,
              action: 'REVOKED_TAG_DELETED',
              entityType: 'qrTag',
              entityId: tagId,
              details: { tagType: String(tag.tagType || ''), vehicleId: tag.vehicleId || null },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.json({ success: true, tagId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete QR tag',
      });
    }
  });

  // Delete a Vehicle and clean up / revoke linked QR tags & documents
  router.delete('/vehicles/:vehicleId', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const vehicleId = sanitizeText(req.params.vehicleId, 128);
    if (!vehicleId) {
      res.status(400).json({ error: 'Valid vehicleId is required.' });
      return;
    }

    try {
      const vehicle = await getDocByPath(`vehicles/${vehicleId}`, idToken);
      if (!vehicle) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }
      const userIsAdmin = await isUserAdmin(user, idToken);
      if (vehicle.ownerId !== user.uid && !userIsAdmin) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }

      const adminDb = getAdminDb();
      let linkedTags: Array<Record<string, unknown>> = [];
      let linkedDocs: Array<Record<string, unknown>> = [];

      if (adminDb) {
        const [tagsSnap, docsSnap] = await Promise.all([
          adminDb.collection('qrTags').where('vehicleId', '==', vehicleId).get(),
          adminDb.collection('vehicleDocuments').where('vehicleId', '==', vehicleId).get(),
        ]);
        linkedTags = tagsSnap.docs.map((d) => d.data() as Record<string, unknown>);
        linkedDocs = docsSnap.docs.map((d) => d.data() as Record<string, unknown>);
      } else {
        const ownerUid = String(vehicle.ownerId || user.uid);
        const [allTags, allDocs] = await Promise.all([
          queryCollectionEqual('qrTags', 'ownerId', ownerUid, idToken),
          queryCollectionEqual('vehicleDocuments', 'ownerId', ownerUid, idToken),
        ]);
        linkedTags = allTags.filter((t) => String(t.vehicleId || '') === vehicleId);
        linkedDocs = allDocs.filter((d) => String(d.vehicleId || '') === vehicleId);
      }

      let deletedTags = 0;
      let revokedTags = 0;
      const writes: CommitWrite[] = [];
      const deletes: Array<Promise<void>> = [deleteDocByPath(`vehicles/${vehicleId}`, idToken)];

      for (const docRec of linkedDocs) {
        const docId = String(docRec.documentId || '');
        if (docId) {
          deletes.push(deleteDocByPath(`vehicleDocuments/${docId}`, idToken).catch(() => {}));
        }
      }

      for (const tag of linkedTags) {
        const tId = String(tag.tagId || '');
        const pHash = String(tag.publicTokenHash || '');
        if (!tId) continue;
        if (tag.status === 'revoked') {
          deletes.push(deleteDocByPath(`qrTags/${tId}`, idToken).catch(() => {}));
          deletes.push(deleteDocByPath(`tagRouting/${tId}`, idToken).catch(() => {}));
          if (pHash) deletes.push(deleteDocByPath(`publicTagIndex/${pHash}`, idToken).catch(() => {}));
          deletedTags++;
        } else {
          writes.push(
            {
              docPath: `qrTags/${tId}`,
              data: {
                status: 'revoked',
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
              mergeFields: ['status', 'updatedAt'],
            },
            {
              docPath: `tagRouting/${tId}`,
              data: {
                tagId: tId,
                ownerId: String(tag.ownerId || user.uid),
                vehicleId,
                status: 'revoked',
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            }
          );
          if (pHash) {
            const existingPub = await getDocByPath(`publicTagIndex/${pHash}`, idToken);
            if (existingPub) {
              writes.push({
                docPath: `publicTagIndex/${pHash}`,
                data: {
                  status: 'revoked',
                  updatedAt: SERVER_TIMESTAMP_SENTINEL,
                },
                mergeFields: ['status', 'updatedAt'],
              });
            }
          }
          revokedTags++;
        }
      }

      const auditId = generateId('aud');
      writes.push({
        docPath: `auditLogs/${auditId}`,
        data: {
          auditId,
          actorId: user.uid,
          action: 'VEHICLE_DELETED',
          entityType: 'vehicle',
          entityId: vehicleId,
          details: { deletedTags, revokedTags, deletedDocuments: linkedDocs.length },
          timestamp: SERVER_TIMESTAMP_SENTINEL,
        },
      });

      await Promise.all(deletes);
      if (writes.length > 0) {
        await commitWrites(writes, idToken);
      }

      res.json({
        success: true,
        vehicleId,
        deletedTags,
        revokedTags,
        deletedDocuments: linkedDocs.length,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete vehicle',
      });
    }
  });

  // Super Admin Bulk Physical Sticker + Activation Card Generation
  router.post(
    '/admin/tags/bulk-generate',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      const idToken = req.idToken!;
      if (!getAdminDb()) {
        res.status(503).json({ error: 'Physical sticker inventory and peppered PIN generation require Firebase Admin SDK.' });
        return;
      }
      const count = Math.min(Math.max(Number(req.body?.count || 1), 1), 50);
      const tagType = ['physical_car', 'physical_bike', 'society', 'fleet'].includes(
        String(req.body?.tagType)
      )
        ? String(req.body?.tagType)
        : 'physical_car';
      const organizationId = sanitizeText(req.body?.organizationId, 128);
      const orderId = sanitizeText(req.body?.orderId, 128);

      try {
        const writes: CommitWrite[] = [];
        const generatedCards: Array<{
          tagId: string;
          publicToken: string;
          activationPinFormatted: string;
          tagType: string;
        }> = [];

        for (let i = 0; i < count; i++) {
          const tagId = generateId('tag');
          const invId = generateId('inv');
          const publicToken = generateSecureToken(24);
          const publicTokenHash = sha256Hex(publicToken);
          const { rawPin, formattedPin } = generateActivationPin();
          const pinSalt = generateSecureToken(12);
          const { activationPinHash, pinHashVersion } =
            createActivationPinCredentialHash(rawPin, pinSalt);

          writes.push(
            {
              docPath: `qrTags/${tagId}`,
              data: {
                tagId,
                publicToken,
                publicTokenHash,
                ...(organizationId ? { organizationId } : {}),
                ...(orderId ? { orderId } : {}),
                tagType,
                status: 'pending_activation',
                scanCount: 0,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `publicTagIndex/${publicTokenHash}`,
              data: {
                publicTokenHash,
                tagId,
                ...(organizationId ? { organizationId } : {}),
                status: 'pending_activation',
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                allowEmergency: true,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `tagActivationCredentials/${tagId}`,
              data: {
                tagId,
                ...(orderId ? { orderId } : {}),
                pinSalt,
                activationPinHash,
                pinHashVersion,
                status: 'pending',
                failedAttempts: 0,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `tagInventory/${invId}`,
              data: {
                inventoryId: invId,
                tagId,
                ...(organizationId ? { organizationId } : {}),
                ...(orderId ? { orderId } : {}),
                tagType,
                fulfilmentStatus: 'printed',
                assignmentStatus: 'unassigned',
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            }
          );

          generatedCards.push({
            tagId,
            publicToken,
            activationPinFormatted: formattedPin,
            tagType,
          });
        }

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            action: 'ADMIN_BULK_PHYSICAL_TAGS_GENERATED',
            entityType: 'qrTagBatch',
            entityId: generatedCards[0].tagId,
            details: { count, tagType, organizationId: organizationId || null },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);

        res.status(201).json({
          success: true,
          count: generatedCards.length,
          note: 'Activation PINs are returned once for secure packaging printing and are NOT stored in plaintext.',
          cards: generatedCards,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Bulk generation failed',
        });
      }
    }
  );

  // Super Admin User Management: List all users
  router.get(
    '/admin/users',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const idToken = req.idToken!;
      try {
        const [usersList, profilesList, adminsList] = await Promise.all([
          listCollectionByPath('users', idToken),
          listCollectionByPath('privateProfiles', idToken),
          listCollectionByPath('admins', idToken),
        ]);

        const profileMap = new Map<string, Record<string, unknown>>();
        for (const p of profilesList) {
          if (typeof p.userId === 'string') profileMap.set(p.userId, p);
        }
        const adminMap = new Map<string, Record<string, unknown>>();
        for (const a of adminsList) {
          if (typeof a.userId === 'string') adminMap.set(a.userId, a);
        }

        const combined = usersList.map((u) => {
          const uid = String(u.userId || '');
          const priv = profileMap.get(uid);
          const adm = adminMap.get(uid);
          const email = String(priv?.email || adm?.email || '');
          const rawAdminRole = String(adm?.role || '');
          let effectiveRole = String(u.role || 'user');
          if (
            rawAdminRole === 'super_admin' ||
            rawAdminRole === 'superadmin' ||
            email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
          ) {
            effectiveRole = 'superadmin';
          } else if (rawAdminRole === 'admin') {
            effectiveRole = 'admin';
          } else if (effectiveRole === 'owner') {
            effectiveRole = 'user';
          }

          return {
            userId: uid,
            fullName: String(u.fullName || 'CarPing User'),
            email,
            phone: String(priv?.phone || ''),
            preferredLanguage: String(u.preferredLanguage || 'en'),
            role: effectiveRole,
            accountStatus: String(u.accountStatus || 'active'),
            createdAt: u.createdAt || null,
            updatedAt: u.updatedAt || null,
          };
        });

        res.json({ users: combined });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to fetch users',
        });
      }
    }
  );

  // Super Admin User Management: Add User (requires Firebase Admin SDK for password/Auth user)
  router.post(
    '/admin/users',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const adminAuth = getAdminAuth();
      if (!adminAuth) {
        res.status(503).json({
          error:
            'Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is required on the server to create new login accounts with passwords. Configure FIREBASE_SERVICE_ACCOUNT_KEY in Secrets and restart.',
        });
        return;
      }

      const fullName = sanitizeText(req.body?.fullName, 120);
      const email = sanitizeText(req.body?.email, 200).toLowerCase();
      const phone = sanitizeText(req.body?.phone, 30);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = ['user', 'admin', 'superadmin'].includes(String(req.body?.role))
        ? String(req.body.role)
        : 'user';
      const preferredLanguage = ['en', 'hi', 'mr'].includes(
        String(req.body?.preferredLanguage)
      )
        ? String(req.body.preferredLanguage)
        : 'en';
      const accountStatus = req.body?.accountStatus === 'suspended' ? 'suspended' : 'active';

      if (!fullName || !email || !email.includes('@')) {
        res.status(400).json({ error: 'Valid full name and email address are required.' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: 'Initial password must be at least 6 characters.' });
        return;
      }

      try {
        const createdAuthUser = await adminAuth.createUser({
          email,
          password,
          displayName: fullName,
          emailVerified: true,
          disabled: accountStatus === 'suspended',
        });
        const newUid = createdAuthUser.uid;
        const auditId = generateId('aud');

        const writes: CommitWrite[] = [
          {
            docPath: `users/${newUid}`,
            data: {
              userId: newUid,
              fullName,
              preferredLanguage,
              role,
              accountStatus,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `privateProfiles/${newUid}`,
            data: {
              userId: newUid,
              email,
              phone,
              alternatePhone: '',
              whatsappNumber: phone,
              preferences: {
                inAppAlerts: true,
                emailAlerts: true,
                smsAlerts: false,
                whatsappAlerts: false,
              },
              privacySettings: {
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                enableEmergencyNotifications: true,
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: actor.uid,
              action: 'SUPERADMIN_USER_CREATED',
              entityType: 'user',
              entityId: newUid,
              details: { email, role, accountStatus },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ];

        if (role === 'admin' || role === 'superadmin') {
          writes.push({
            docPath: `admins/${newUid}`,
            data: {
              userId: newUid,
              email,
              role: role === 'superadmin' ? 'super_admin' : 'admin',
              createdAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        await commitWrites(writes, idToken);

        res.status(201).json({
          success: true,
          user: {
            userId: newUid,
            fullName,
            email,
            phone,
            preferredLanguage,
            role,
            accountStatus,
          },
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to create user account',
        });
      }
    }
  );

  // Super Admin User Management: Edit User / Role / Password
  router.patch(
    '/admin/users/:userId',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const targetUserId = sanitizeText(req.params.userId, 128);
      if (!targetUserId) {
        res.status(400).json({ error: 'Valid userId is required.' });
        return;
      }

      const fullName =
        req.body?.fullName !== undefined ? sanitizeText(req.body.fullName, 120) : undefined;
      const email =
        req.body?.email !== undefined
          ? sanitizeText(req.body.email, 200).toLowerCase()
          : undefined;
      const phone =
        req.body?.phone !== undefined ? sanitizeText(req.body.phone, 30) : undefined;
      const role = ['user', 'admin', 'superadmin'].includes(String(req.body?.role))
        ? String(req.body.role)
        : undefined;
      const accountStatus =
        req.body?.accountStatus === 'suspended' || req.body?.accountStatus === 'active'
          ? String(req.body.accountStatus)
          : undefined;
      const preferredLanguage = ['en', 'hi', 'mr'].includes(
        String(req.body?.preferredLanguage)
      )
        ? String(req.body.preferredLanguage)
        : undefined;
      const newPassword =
        typeof req.body?.newPassword === 'string' && req.body.newPassword.length > 0
          ? req.body.newPassword
          : undefined;

      if (newPassword && newPassword.length < 6) {
        res.status(400).json({ error: 'New password must be at least 6 characters.' });
        return;
      }

      const adminAuth = getAdminAuth();
      if (newPassword && !adminAuth) {
        res.status(503).json({
          error:
            'Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is required to directly overwrite a user password. Add FIREBASE_SERVICE_ACCOUNT_KEY in Secrets or use "Send Password Reset Email".',
        });
        return;
      }

      try {
        const [existingUser, existingPriv, existingAdmin] = await Promise.all([
          getDocByPath(`users/${targetUserId}`, idToken),
          getDocByPath(`privateProfiles/${targetUserId}`, idToken),
          getDocByPath(`admins/${targetUserId}`, idToken),
        ]);

        if (!existingUser) {
          res.status(404).json({ error: 'User profile not found.' });
          return;
        }

        const effectiveEmail = email || String(existingPriv?.email || existingAdmin?.email || '');
        const effectiveName = fullName || String(existingUser.fullName || 'CarPing User');

        if (adminAuth) {
          const authUpdates: {
            email?: string;
            displayName?: string;
            password?: string;
            disabled?: boolean;
          } = {};
          if (email) authUpdates.email = email;
          if (fullName) authUpdates.displayName = fullName;
          if (newPassword) authUpdates.password = newPassword;
          if (accountStatus) authUpdates.disabled = accountStatus === 'suspended';
          if (Object.keys(authUpdates).length > 0) {
            await adminAuth.updateUser(targetUserId, authUpdates);
          }
        }

        const writes: CommitWrite[] = [];
        const userPatch: Record<string, unknown> = {
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        };
        const userMergeFields = ['updatedAt'];

        if (fullName) {
          userPatch.fullName = fullName;
          userMergeFields.push('fullName');
        }
        if (preferredLanguage) {
          userPatch.preferredLanguage = preferredLanguage;
          userMergeFields.push('preferredLanguage');
        }
        if (role) {
          userPatch.role = role;
          userMergeFields.push('role');
        }
        if (accountStatus) {
          userPatch.accountStatus = accountStatus;
          userMergeFields.push('accountStatus');
        }

        writes.push({
          docPath: `users/${targetUserId}`,
          data: userPatch,
          mergeFields: userMergeFields,
        });

        if (existingPriv) {
          const privPatch: Record<string, unknown> = {
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          };
          const privMergeFields = ['updatedAt'];
          if (email) {
            privPatch.email = email;
            privMergeFields.push('email');
          }
          if (phone !== undefined) {
            privPatch.phone = phone;
            privMergeFields.push('phone');
          }
          writes.push({
            docPath: `privateProfiles/${targetUserId}`,
            data: privPatch,
            mergeFields: privMergeFields,
          });
        } else if (effectiveEmail) {
          writes.push({
            docPath: `privateProfiles/${targetUserId}`,
            data: {
              userId: targetUserId,
              email: effectiveEmail,
              phone: phone || '',
              alternatePhone: '',
              whatsappNumber: phone || '',
              preferences: {
                inAppAlerts: true,
                emailAlerts: true,
                smsAlerts: false,
                whatsappAlerts: false,
              },
              privacySettings: {
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                enableEmergencyNotifications: true,
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        if (role === 'admin' || role === 'superadmin') {
          const adminRoleValue = role === 'superadmin' ? 'super_admin' : 'admin';
          if (existingAdmin) {
            writes.push({
              docPath: `admins/${targetUserId}`,
              data: {
                userId: targetUserId,
                email: effectiveEmail || String(existingAdmin.email || ''),
                role: adminRoleValue,
              },
              mergeFields: ['email', 'role'],
            });
          } else {
            writes.push({
              docPath: `admins/${targetUserId}`,
              data: {
                userId: targetUserId,
                email: effectiveEmail || `${targetUserId}@carping.local`,
                role: adminRoleValue,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
              },
            });
          }
        }

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: actor.uid,
            action: newPassword ? 'SUPERADMIN_USER_PASSWORD_AND_PROFILE_UPDATED' : 'SUPERADMIN_USER_UPDATED',
            entityType: 'user',
            entityId: targetUserId,
            details: {
              role: role || String(existingUser.role),
              accountStatus: accountStatus || String(existingUser.accountStatus),
              passwordChanged: Boolean(newPassword),
            },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);

        if (role === 'user' && existingAdmin) {
          await deleteDocByPath(`admins/${targetUserId}`, idToken);
        }

        res.json({
          success: true,
          userId: targetUserId,
          fullName: effectiveName,
          email: effectiveEmail,
          role: role || String(existingUser.role),
          passwordChanged: Boolean(newPassword),
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update user',
        });
      }
    }
  );

  // Super Admin User Management: Delete User
  router.delete(
    '/admin/users/:userId',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const targetUserId = sanitizeText(req.params.userId, 128);

      if (!targetUserId) {
        res.status(400).json({ error: 'Valid userId is required.' });
        return;
      }
      if (targetUserId === actor.uid) {
        res.status(400).json({ error: 'You cannot delete your own active Super Admin account.' });
        return;
      }

      try {
        const adminAuth = getAdminAuth();
        if (adminAuth) {
          try {
            await adminAuth.deleteUser(targetUserId);
          } catch (authErr: unknown) {
            const msg = authErr instanceof Error ? authErr.message : String(authErr);
            if (!msg.includes('user-not-found') && !msg.includes('no user record')) {
              throw authErr;
            }
          }
        }

        await Promise.all([
          deleteDocByPath(`users/${targetUserId}`, idToken),
          deleteDocByPath(`privateProfiles/${targetUserId}`, idToken),
          deleteDocByPath(`admins/${targetUserId}`, idToken),
        ]);

        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: actor.uid,
                action: 'SUPERADMIN_USER_DELETED',
                entityType: 'user',
                entityId: targetUserId,
                details: { authDeleted: Boolean(adminAuth) },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        );

        res.json({
          success: true,
          userId: targetUserId,
          authAccountDeleted: Boolean(adminAuth),
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to delete user',
        });
      }
    }
  );

  async function fulfillPaidOrderLegacy(params: {
    order: Record<string, unknown>;
    orderId: string;
    provider: 'razorpay' | 'cashfree' | 'easebuzz' | 'google_upi' | 'dev_test';
    providerOrderId: string;
    providerPaymentId: string;
    mode: 'production' | 'test';
    idToken?: string;
    allowPhysicalProvisioning: boolean;
  }) {
    const {
      order,
      orderId,
      provider,
      providerOrderId,
      providerPaymentId,
      mode,
      idToken,
      allowPhysicalProvisioning,
    } = params;

    const prefixMap: Record<typeof provider, string> = {
      razorpay: 'rp',
      cashfree: 'cf',
      easebuzz: 'eb',
      google_upi: 'upi',
      dev_test: 'tst',
    };
    const sanitizedProviderPayId = providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_');

    if (order.paymentStatus === 'paid') {
      return {
        alreadyPaid: true,
        paymentId: `${prefixMap[provider]}_${sanitizedProviderPayId || orderId}`,
        provisionedTags: [],
      };
    }

    const paymentId =
      provider !== 'dev_test' && sanitizedProviderPayId
        ? `${prefixMap[provider]}_${sanitizedProviderPayId}`.slice(0, 120)
        : generateId('pay');

    const existingPayment = await getDocByPath(`payments/${paymentId}`, idToken);
    if (existingPayment && existingPayment.status === 'captured') {
      return {
        alreadyPaid: true,
        paymentId,
        provisionedTags: [],
      };
    }

    const items = (order.items as Array<Record<string, unknown>>) || [];
    const firstItem = items[0] || {};
    const tagType = String(firstItem.tagType || 'digital');
    const totalTags = Math.min(
      Number(firstItem.tagCount || 1) * Number(firstItem.quantity || 1),
      10
    );
    const ownerUserId = String(order.userId);

    const writes: CommitWrite[] = [
      {
        docPath: `orders/${orderId}`,
        data: {
          paymentStatus: 'paid',
          fulfilmentStatus: tagType === 'digital' ? 'delivered' : 'processing',
          verifiedProvider: params.provider,
          verifiedProviderOrderId: params.providerOrderId,
          verifiedProviderPaymentId: params.providerPaymentId,
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        },
        mergeFields: ['paymentStatus', 'fulfilmentStatus', 'updatedAt'],
      },
      {
        docPath: `payments/${paymentId}`,
        data: {
          paymentId,
          orderId,
          userId: ownerUserId,
          provider,
          providerOrderId: providerOrderId || orderId,
          providerPaymentId: providerPaymentId || `test_${paymentId}`,
          amount: Number(order.totalAmount || 0),
          currency: 'INR',
          status: 'captured',
          mode,
          verifiedAt: SERVER_TIMESTAMP_SENTINEL,
          createdAt: SERVER_TIMESTAMP_SENTINEL,
        },
      },
    ];

    const provisionedTags: Array<{
      tagId: string;
      tagType: string;
      publicToken: string;
      activationPinFormatted?: string;
    }> = [];

    const orderShipping = (order.shippingDetails as Record<string, unknown> | undefined) || {};
    const targetTagId = sanitizeText(orderShipping.targetTagId, 128);
    let remainingToCreate = totalTags;

    if (tagType === 'digital' && targetTagId && remainingToCreate > 0) {
      const existingTag = await getDocByPath(`qrTags/${targetTagId}`, idToken);
      if (
        existingTag &&
        existingTag.ownerId === ownerUserId &&
        existingTag.tagType === 'digital'
      ) {
        const rawVehicleId = String(existingTag.vehicleId || '');
        const linkedVehicle = rawVehicleId
          ? await getDocByPath(`vehicles/${rawVehicleId}`, idToken)
          : null;
        const validVehicle =
          linkedVehicle && linkedVehicle.ownerId === ownerUserId ? linkedVehicle : null;
        const hasValidVehicle = Boolean(validVehicle && rawVehicleId);
        const activatedStatus = hasValidVehicle ? 'active' : 'pending_activation';
        const pHash = String(existingTag.publicTokenHash || '');
        const pToken = String(existingTag.publicToken || '');

        const tagPatch: Record<string, unknown> = {
          orderId,
          paymentStatus: 'paid',
          status: activatedStatus,
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        };
        const tagMergeFields = ['orderId', 'paymentStatus', 'status', 'updatedAt'];

        if (hasValidVehicle) {
          tagPatch.activatedAt = SERVER_TIMESTAMP_SENTINEL;
          tagMergeFields.push('activatedAt');
        } else {
          if ('vehicleId' in existingTag) {
            tagPatch.vehicleId = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('vehicleId');
          }
          if ('organizationId' in existingTag) {
            tagPatch.organizationId = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('organizationId');
          }
          if ('activatedAt' in existingTag) {
            tagPatch.activatedAt = DELETE_FIELD_SENTINEL;
            tagMergeFields.push('activatedAt');
          }
        }

        writes.push(
          {
            docPath: `qrTags/${targetTagId}`,
            data: tagPatch,
            mergeFields: tagMergeFields,
          },
          {
            docPath: `tagRouting/${targetTagId}`,
            data: {
              tagId: targetTagId,
              ownerId: ownerUserId,
              ...(hasValidVehicle ? { vehicleId: rawVehicleId } : {}),
              ...(hasValidVehicle && validVehicle?.organizationId
                ? { organizationId: String(validVehicle.organizationId) }
                : {}),
              status: activatedStatus,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          }
        );

        if (pHash) {
          const pubSettings =
            (validVehicle?.publicDisplaySettings as Record<string, unknown> | undefined) || {};
          writes.push({
            docPath: `publicTagIndex/${pHash}`,
            data: hasValidVehicle && validVehicle
              ? {
                  publicTokenHash: pHash,
                  tagId: targetTagId,
                  vehicleId: rawVehicleId,
                  ...(validVehicle.organizationId
                    ? { organizationId: String(validVehicle.organizationId) }
                    : {}),
                  vehicleType: String(validVehicle.vehicleType || 'car'),
                  brand: String(validVehicle.brand || ''),
                  model: String(validVehicle.model || ''),
                  colour: String(validVehicle.colour || ''),
                  publicDescription: String(validVehicle.description || ''),
                  status: activatedStatus,
                  allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
                  allowMaskedCalls: pubSettings.allowMaskedCalls === true,
                  allowEmergency: pubSettings.allowEmergency !== false,
                  updatedAt: SERVER_TIMESTAMP_SENTINEL,
                }
              : {
                  publicTokenHash: pHash,
                  tagId: targetTagId,
                  vehicleType: 'car',
                  brand: '',
                  model: '',
                  colour: '',
                  publicDescription: '',
                  status: activatedStatus,
                  allowAnonymousMessages: true,
                  allowMaskedCalls: false,
                  allowEmergency: true,
                  updatedAt: SERVER_TIMESTAMP_SENTINEL,
                },
          });
        }

        provisionedTags.push({
          tagId: targetTagId,
          tagType: 'digital',
          publicToken: pToken,
        });
        remainingToCreate = 0;
      }
    }

    for (let i = 0; i < remainingToCreate; i++) {
      const tagId = generateId('tag');
      const publicToken = generateSecureToken(24);
      const publicTokenHash = sha256Hex(publicToken);

      if (tagType === 'digital') {
        writes.push(
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              ownerId: ownerUserId,
              orderId,
              paymentStatus: 'paid',
              tagType: 'digital',
              status: 'pending_activation',
              scanCount: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              status: 'pending_activation',
              allowAnonymousMessages: true,
              allowMaskedCalls: false,
              allowEmergency: true,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagRouting/${tagId}`,
            data: {
              tagId,
              ownerId: ownerUserId,
              status: 'pending_activation',
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          }
        );
        provisionedTags.push({ tagId, tagType: 'digital', publicToken });
      } else if (allowPhysicalProvisioning) {
        const { rawPin, formattedPin } = generateActivationPin();
        const pinSalt = generateSecureToken(12);
        const { activationPinHash, pinHashVersion } =
          createActivationPinCredentialHash(rawPin, pinSalt);
        const invId = generateId('inv');

        writes.push(
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              orderId,
              tagType,
              status: 'pending_activation',
              scanCount: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              status: 'pending_activation',
              allowAnonymousMessages: true,
              allowMaskedCalls: false,
              allowEmergency: true,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagActivationCredentials/${tagId}`,
            data: {
              tagId,
              orderId,
              pinSalt,
              activationPinHash,
              pinHashVersion,
              status: 'pending',
              failedAttempts: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagInventory/${invId}`,
            data: {
              inventoryId: invId,
              tagId,
              orderId,
              tagType,
              fulfilmentStatus: 'packaged',
              assignmentStatus: 'assigned',
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          }
        );
        provisionedTags.push({
          tagId,
          tagType,
          publicToken,
          activationPinFormatted: formattedPin,
        });
      }
    }

    await commitWrites(writes, idToken);
    return {
      alreadyPaid: false,
      paymentId,
      provisionedTags,
    };
  }

  async function fulfillPaidOrder(params: {
    order: Record<string, unknown>;
    orderId: string;
    provider: 'razorpay' | 'cashfree' | 'easebuzz' | 'google_upi' | 'dev_test';
    providerOrderId: string;
    providerPaymentId: string;
    mode: 'production' | 'test';
    idToken?: string;
    allowPhysicalProvisioning: boolean;
    webhookEvent?: { documentIds: string[]; eventType: string };
  }) {
    const adminDb = getAdminDb();
    if (!adminDb) {
      throw new Error(
        'Atomic payment fulfilment is unavailable because the Firebase Admin SDK is not configured.'
      );
    }
    const prefixMap: Record<typeof params.provider, string> = {
      razorpay: 'rp',
      cashfree: 'cf',
      easebuzz: 'eb',
      google_upi: 'upi',
      dev_test: 'tst',
    };
    const providerPaymentKey = sanitizeText(
      params.providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_'),
      128
    );
    const paymentId =
      params.provider !== 'dev_test' && providerPaymentKey
        ? `${prefixMap[params.provider]}_${providerPaymentKey}`.slice(0, 120)
        : generateId('pay');
    const orderRef = adminDb.doc(`orders/${params.orderId}`);
    const paymentRef = adminDb.doc(`payments/${paymentId}`);
    const claimRef = adminDb.doc(`paymentFulfilmentClaims/${paymentId}`);
    const webhookEventRefs = params.webhookEvent?.documentIds.map((documentId) =>
      adminDb.doc(`paymentWebhookEvents/${documentId}`)
    ) || [];

    return adminDb.runTransaction(async (transaction) => {
      const [orderSnap, paymentSnap, claimSnap, webhookEventSnaps] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(paymentRef),
        transaction.get(claimRef),
        Promise.all(webhookEventRefs.map((ref) => transaction.get(ref))),
      ]);
      if (webhookEventSnaps.some((snap) => snap.exists)) {
        return { alreadyPaid: true, alreadyProcessed: true, paymentId, provisionedTags: [] };
      }
      if (!orderSnap.exists) {
        throw new Error('Order not found during atomic fulfilment.');
      }
      const order = orderSnap.data() as Record<string, unknown>;
      const savedGateway = String(order.paymentGatewayId || '');
      const selectedGateway = String(order.selectedGateway || '');
      const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
      const authenticPaymentId = sanitizeText(params.providerPaymentId, 128);
      const savedAmount = Number(order.totalAmount || 0);
      const savedMode =
        order.paymentGatewayMode === 'live'
          ? 'production'
          : order.paymentGatewayMode === 'sandbox'
            ? 'test'
            : null;
      if (params.provider !== 'dev_test' && (!savedMode || savedMode !== params.mode)) {
        throw new Error('Saved order payment mode is missing or does not match the verified payment mode.');
      }
      if (!savedGateway || savedGateway !== params.provider) {
        throw new Error('Saved order payment gateway does not match the verified provider.');
      }
      if (selectedGateway && selectedGateway !== savedGateway) {
        throw new Error('Saved order selected gateway conflicts with paymentGatewayId.');
      }
      if (!savedProviderOrderId || savedProviderOrderId !== params.providerOrderId) {
        throw new Error('Saved provider order ID does not match fulfilment context.');
      }
      if (!authenticPaymentId) {
        throw new Error('A non-empty provider payment ID is required.');
      }
      if (!Number.isFinite(savedAmount) || savedAmount <= 0) {
        throw new Error('Saved order amount is invalid.');
      }
      const previouslyVerifiedPaymentId = sanitizeText(
        order.verifiedProviderPaymentId,
        128
      );
      if (
        previouslyVerifiedPaymentId &&
        previouslyVerifiedPaymentId !== authenticPaymentId
      ) {
        throw new Error('Order is already associated with another provider payment ID.');
      }
      if (order.verifiedProvider && order.verifiedProvider !== params.provider) {
        throw new Error('Order is already associated with another payment provider.');
      }
      if (
        order.verifiedProviderOrderId &&
        order.verifiedProviderOrderId !== params.providerOrderId
      ) {
        throw new Error('Order is already associated with another provider order ID.');
      }
      if (order.verifiedPaymentMode && order.verifiedPaymentMode !== params.mode) {
        throw new Error('Order is already associated with another payment mode.');
      }
      if (String(order.userId || '') !== String(params.order.userId || order.userId || '')) {
        throw new Error('Payment order user mismatch.');
      }

      const existingPayment =
        paymentSnap.exists ? (paymentSnap.data() as Record<string, unknown>) : null;
      if (
        existingPayment &&
        (
          existingPayment.orderId !== params.orderId ||
          existingPayment.provider !== params.provider ||
          existingPayment.providerOrderId !== params.providerOrderId ||
          existingPayment.providerPaymentId !== params.providerPaymentId ||
          existingPayment.mode !== params.mode
        )
      ) {
        throw new Error('Provider payment ID is already associated with another order or provider.');
      }

      const existingClaim =
        claimSnap.exists ? (claimSnap.data() as Record<string, unknown>) : null;
      if (
        existingClaim &&
        (
          existingClaim.orderId !== params.orderId ||
          existingClaim.provider !== params.provider ||
          existingClaim.providerOrderId !== params.providerOrderId ||
          existingClaim.providerPaymentId !== params.providerPaymentId
        )
      ) {
        throw new Error('Fulfilment claim conflicts with another order or provider payment.');
      }

      let targetTagSnap: DocumentSnapshot | null = null;
      let targetVehicleSnap: DocumentSnapshot | null = null;
      const orderShipping =
        (order.shippingDetails as Record<string, unknown> | undefined) || {};
      const targetTagId = sanitizeText(orderShipping.targetTagId, 128);
      const itemsForTarget = (order.items as Array<Record<string, unknown>>) || [];
      const targetTagType = String(itemsForTarget[0]?.tagType || 'digital');
      if (targetTagType === 'digital' && targetTagId) {
        targetTagSnap = await transaction.get(adminDb.doc(`qrTags/${targetTagId}`));
        if (targetTagSnap.exists) {
          const targetTagData = targetTagSnap.data() as Record<string, unknown>;
          const targetVehicleId = sanitizeText(targetTagData.vehicleId, 128);
          if (targetVehicleId) {
            targetVehicleSnap = await transaction.get(adminDb.doc(`vehicles/${targetVehicleId}`));
          }
        }
      }

      if (order.paymentStatus === 'paid') {
        const storedIdentityMatches =
          order.verifiedProvider === params.provider &&
          order.verifiedProviderOrderId === params.providerOrderId &&
          previouslyVerifiedPaymentId === authenticPaymentId &&
          order.verifiedPaymentMode === params.mode;
        const paymentRecordMatches = Boolean(
          existingPayment &&
          existingPayment.status === 'captured' &&
          existingPayment.orderId === params.orderId &&
          existingPayment.provider === params.provider &&
          existingPayment.providerOrderId === params.providerOrderId &&
          existingPayment.providerPaymentId === authenticPaymentId &&
          existingPayment.mode === params.mode
        );
        if (!storedIdentityMatches && !paymentRecordMatches) {
          throw new Error('Order is already marked paid but the incoming payment identity does not match its verified payment record. Manual review is required.');
        }
        if (params.webhookEvent) {
          for (const webhookEventRef of webhookEventRefs) transaction.create(webhookEventRef, {
            provider: params.provider,
            eventType: params.webhookEvent.eventType,
            orderId: params.orderId,
            providerOrderId: params.providerOrderId,
            providerPaymentId: authenticPaymentId,
            processedAt: FieldValue.serverTimestamp(),
          });
        }
        return {
          alreadyPaid: true,
          alreadyProcessed: false,
          paymentId,
          provisionedTags: [] as Array<{
            tagId: string;
            tagType: string;
            publicToken: string;
            activationPinFormatted?: string;
          }>,
        };
      }
      if (existingPayment || existingClaim) {
        throw new Error('Payment fulfilment records already exist while the order is not marked paid. Manual recovery is required.');
      }

      const items = (order.items as Array<Record<string, unknown>>) || [];
      const firstItem = items[0] || {};
      const tagType = String(firstItem.tagType || 'digital');
      const totalTags = Math.min(
        Number(firstItem.tagCount || 1) * Number(firstItem.quantity || 1),
        10
      );
      const ownerUserId = String(order.userId);
      const provisionedTags: Array<{
        tagId: string;
        tagType: string;
        publicToken: string;
        activationPinFormatted?: string;
      }> = [];

      transaction.set(
        orderRef,
        {
          paymentStatus: 'paid',
          fulfilmentStatus: tagType === 'digital' ? 'delivered' : 'processing',
          verifiedProvider: params.provider,
          verifiedProviderOrderId: params.providerOrderId,
          verifiedProviderPaymentId: authenticPaymentId,
          verifiedPaymentMode: params.mode,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      transaction.set(paymentRef, {
        paymentId,
        orderId: params.orderId,
        userId: ownerUserId,
        provider: params.provider,
        providerOrderId: params.providerOrderId || params.orderId,
        providerPaymentId: params.providerPaymentId,
        amount: Number(order.totalAmount || 0),
        currency: 'INR',
        status: 'captured',
        mode: params.mode,
        verifiedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.set(claimRef, {
        paymentId,
        orderId: params.orderId,
        provider: params.provider,
        providerOrderId: params.providerOrderId,
        providerPaymentId: params.providerPaymentId,
        status: 'reserved',
        createdAt: FieldValue.serverTimestamp(),
      });
      if (params.webhookEvent) {
        for (const webhookEventRef of webhookEventRefs) transaction.create(webhookEventRef, {
          provider: params.provider,
          eventType: params.webhookEvent.eventType,
          orderId: params.orderId,
          providerOrderId: params.providerOrderId,
          providerPaymentId: authenticPaymentId,
          processedAt: FieldValue.serverTimestamp(),
        });
      }

      let remainingToCreate = totalTags;
      if (tagType === 'digital' && targetTagId) {
        const tagRef = adminDb.doc(`qrTags/${targetTagId}`);
        if (targetTagSnap?.exists) {
          const existingTag = targetTagSnap.data() as Record<string, unknown>;
          if (
            existingTag.ownerId === ownerUserId &&
            existingTag.tagType === 'digital'
          ) {
            const publicToken = String(existingTag.publicToken || '');
            const publicTokenHash = sanitizeText(existingTag.publicTokenHash, 128);
            const existingVehicleId = sanitizeText(existingTag.vehicleId, 128);
            const targetVehicle = targetVehicleSnap?.exists
              ? (targetVehicleSnap.data() as Record<string, unknown>)
              : null;
            const vehicleIsOwned = Boolean(
              existingVehicleId && targetVehicle && targetVehicle.ownerId === ownerUserId
            );
            const canActivate = vehicleIsOwned && Boolean(publicTokenHash);
            const nextStatus = canActivate ? 'active' : 'pending_activation';
            const tagPatch: Record<string, unknown> = {
              orderId: params.orderId,
              paymentStatus: 'paid',
              status: nextStatus,
              updatedAt: FieldValue.serverTimestamp(),
            };
            if (canActivate) {
              tagPatch.activatedAt = FieldValue.serverTimestamp();
            } else if (existingVehicleId && !vehicleIsOwned) {
              tagPatch.vehicleId = FieldValue.delete();
            }
            transaction.set(tagRef, tagPatch, { merge: true });

            if (publicTokenHash) {
              const publicRef = adminDb.doc(`publicTagIndex/${publicTokenHash}`);
              const routingRef = adminDb.doc(`tagRouting/${targetTagId}`);
              if (canActivate && targetVehicle) {
                const pubSettings = (targetVehicle.publicDisplaySettings as Record<string, unknown>) || {};
                const vehicleId = existingVehicleId;
                const organizationId = sanitizeText(targetVehicle.organizationId, 128);
                transaction.set(publicRef, {
                  publicTokenHash,
                  tagId: targetTagId,
                  vehicleId,
                  ...(organizationId ? { organizationId } : {}),
                  vehicleType: String(targetVehicle.vehicleType || 'car'),
                  brand: String(targetVehicle.brand || ''),
                  model: String(targetVehicle.model || ''),
                  colour: String(targetVehicle.colour || ''),
                  publicDescription: String(targetVehicle.description || ''),
                  status: 'active',
                  allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
                  allowMaskedCalls: pubSettings.allowMaskedCalls === true,
                  allowEmergency: pubSettings.allowEmergency !== false,
                  updatedAt: FieldValue.serverTimestamp(),
                });
                transaction.set(routingRef, {
                  tagId: targetTagId,
                  ownerId: ownerUserId,
                  vehicleId,
                  ...(organizationId ? { organizationId } : {}),
                  status: 'active',
                  updatedAt: FieldValue.serverTimestamp(),
                });
              } else {
                // A paid but unassigned QR remains inactive until its owner attaches a vehicle.
                transaction.set(publicRef, {
                  publicTokenHash,
                  tagId: targetTagId,
                  status: 'pending_activation',
                  allowAnonymousMessages: true,
                  allowMaskedCalls: false,
                  allowEmergency: true,
                  updatedAt: FieldValue.serverTimestamp(),
                });
                transaction.set(routingRef, {
                  tagId: targetTagId,
                  ownerId: ownerUserId,
                  status: 'pending_activation',
                  updatedAt: FieldValue.serverTimestamp(),
                });
              }
            }

            provisionedTags.push({
              tagId: targetTagId,
              tagType: 'digital',
              publicToken,
            });
            remainingToCreate = 0;
          }
        }
      }

      for (let i = 0; i < remainingToCreate; i++) {
        const tagId = generateId('tag');
        const publicToken = generateSecureToken(24);
        const publicTokenHash = sha256Hex(publicToken);
        const tagRef = adminDb.doc(`qrTags/${tagId}`);
        const publicRef = adminDb.doc(`publicTagIndex/${publicTokenHash}`);
        const routingRef = adminDb.doc(`tagRouting/${tagId}`);
        transaction.set(tagRef, {
          tagId,
          publicToken,
          publicTokenHash,
          ownerId: ownerUserId,
          orderId: params.orderId,
          paymentStatus: 'paid',
          tagType,
          status: 'pending_activation',
          scanCount: 0,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.set(publicRef, {
          publicTokenHash,
          tagId,
          status: 'pending_activation',
          allowAnonymousMessages: true,
          allowMaskedCalls: false,
          allowEmergency: true,
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.set(routingRef, {
          tagId,
          ownerId: ownerUserId,
          status: 'pending_activation',
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (tagType !== 'digital' && params.allowPhysicalProvisioning) {
          const { rawPin, formattedPin } = generateActivationPin();
          const pinSalt = generateSecureToken(12);
          const { activationPinHash, pinHashVersion } =
            createActivationPinCredentialHash(rawPin, pinSalt);
          const inventoryId = generateId('inv');
          transaction.set(adminDb.doc(`tagActivationCredentials/${tagId}`), {
            tagId,
            orderId: params.orderId,
            pinSalt,
            activationPinHash,
            pinHashVersion,
            status: 'pending',
            failedAttempts: 0,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          transaction.set(adminDb.doc(`tagInventory/${inventoryId}`), {
            inventoryId,
            tagId,
            orderId: params.orderId,
            tagType,
            fulfilmentStatus: 'packaged',
            assignmentStatus: 'assigned',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          provisionedTags.push({
            tagId,
            tagType,
            publicToken,
            activationPinFormatted: formattedPin,
          });
        } else {
          provisionedTags.push({ tagId, tagType, publicToken });
        }
      }

      return {
        alreadyPaid: false,
        alreadyProcessed: false,
        paymentId,
        provisionedTags,
      };
    });
  }

  // Create Checkout Order (INR) supporting Razorpay, Cashfree, Easebuzz, and Google UPI
  router.post('/orders/checkout', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Please verify your email before placing an order.' });
      return;
    }
    if (!getAdminDb()) {
      res.status(503).json({ error: 'Secure checkout requires the CarPing API with Firebase Admin SDK configured.' });
      return;
    }

    const shippingDetails = req.body?.shippingDetails || {};
    const targetTagId = sanitizeText(req.body?.tagId || shippingDetails?.targetTagId, 128);

    const flags = await readFlags(res, idToken);
    if (!flags) return;
    const runtimeGateways = await getRuntimePaymentGateways(idToken);

    if (!flags.storeOrders && !(targetTagId && flags.digitalQrGeneration)) {
      res.status(403).json({
        error: 'Online QR Store orders are currently disabled by the platform administrator.',
      });
      return;
    }

    const productId = sanitizeText(req.body?.productId, 80);
    const quantity = Math.min(Math.max(Number(req.body?.quantity || 1), 1), 20);
    const product = DEFAULT_PRODUCTS.find((p) => p.id === productId);
    if (!product) {
      res.status(400).json({ error: 'Invalid product selected.' });
      return;
    }

    const activeResolution = await resolveRuntimeActiveGateway(idToken);
    if (activeResolution.status === 'none') {
      res.status(503).json({
        error: 'No active payment gateway is configured. Contact the administrator.',
      });
      return;
    }
    if (activeResolution.status === 'ambiguous') {
      res.status(503).json({
        error: 'Payment gateway selection is ambiguous. A Super Admin must select one active gateway.',
      });
      return;
    }
    const selectedGateway = activeResolution.gatewayId;

    if (targetTagId) {
      const targetTag = await getDocByPath(`qrTags/${targetTagId}`, idToken);
      if (!targetTag || targetTag.ownerId !== user.uid) {
        res.status(404).json({ error: 'Target QR tag not found for your account.' });
        return;
      }
      if (targetTag.tagType !== 'digital') {
        res.status(400).json({ error: 'Only Digital QR tags can be paid directly from tag details.' });
        return;
      }
      if (targetTag.status === 'revoked') {
        res.status(400).json({ error: 'This tag is currently revoked. Cancel revoke first before paying.' });
        return;
      }
      if (targetTag.paymentStatus === 'paid') {
        res.status(400).json({ error: 'This Digital QR tag is already paid.' });
        return;
      }
    }

    if (
      product.requiresShipping &&
      (!sanitizeText(shippingDetails.fullName, 100) ||
        !sanitizeText(shippingDetails.addressLine, 200) ||
        !sanitizeText(shippingDetails.pincode, 10))
    ) {
      res.status(400).json({
        error: 'Full name, street address, and PIN code are required for physical stickers.',
      });
      return;
    }

    const subtotal = product.priceInr * quantity;
    const shippingFee = product.requiresShipping ? product.shippingFeeInr : 0;
    const totalAmount = subtotal + shippingFee;
    const orderId = generateId('ord');
    const invoiceNumber = `CP-${new Date().getFullYear()}-${orderId.slice(-6).toUpperCase()}`;
    const gwConfig = runtimeGateways[selectedGateway];
    const gatewayConfigured = isGatewayConfigured(gwConfig);

    if (
      !IS_STAGING_ENVIRONMENT &&
      process.env.NODE_ENV === 'production' &&
      gwConfig.mode !== 'live'
    ) {
      res.status(400).json({
        error: 'Sandbox payment gateways cannot be used for checkout in production.',
      });
      return;
    }

    if (gwConfig.mode === 'live' && !gatewayConfigured) {
      res.status(400).json({
        error: `${PAYMENT_GATEWAY_META[selectedGateway].name} is in Live mode without merchant credentials configured. Configure credentials or switch to Sandbox mode in Admin → Payment Gateways.`,
      });
      return;
    }

    let checkoutCredentialVersionId: string;
    try {
      checkoutCredentialVersionId = await ensureCredentialVersionPersisted({
        gatewayId: selectedGateway,
        entry: gwConfig,
        idToken,
      });
    } catch (err) {
      res.status(503).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to persist the selected gateway credential version.',
      });
      return;
    }

    try {
      let razorpayOrderId: string | null = null;
      let cashfreeOrderId: string | null = null;
      let cashfreePaymentSessionId: string | null = null;
      let easebuzzAccessKey: string | null = null;
      let easebuzzPaymentUrl: string | null = null;
      let easebuzzTxnId: string | null = null;
      let googleUpiUri: string | null = null;

      if (selectedGateway === 'razorpay' && gatewayConfigured) {
        const auth = Buffer.from(`${gwConfig.primaryId}:${gwConfig.secretKey}`).toString('base64');
        const rpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${auth}`,
          },
          body: JSON.stringify({
            amount: Math.round(totalAmount * 100),
            currency: 'INR',
            receipt: orderId,
            notes: {
              carpingOrderId: orderId,
              userId: user.uid,
              productId: product.id,
              ...(targetTagId ? { targetTagId } : {}),
            },
          }),
        });
        const rpParsed = await safeReadExternalJson<{
          id?: string;
          error?: { description?: string; reason?: string };
        }>(rpRes, 'Razorpay');
        const rpJson = rpParsed.data;
        if (!rpParsed.ok || !rpJson?.id) {
          res.status(502).json({
            error:
              rpJson?.error?.description ||
              rpParsed.parseError ||
              'Failed to initialize Razorpay payment order. Please check Razorpay credentials.',
          });
          return;
        }
        razorpayOrderId = rpJson.id;
      } else if (selectedGateway === 'cashfree' && gatewayConfigured) {
        const cfBaseUrl =
          gwConfig.mode === 'live'
            ? 'https://api.cashfree.com/pg'
            : 'https://sandbox.cashfree.com/pg';
        const customerPhoneRaw = sanitizeText(shippingDetails.phone, 20).replace(/\D/g, '');
        const customerPhone =
          customerPhoneRaw.length >= 10 ? customerPhoneRaw.slice(-10) : '9999999999';
        const cfRes = await fetch(`${cfBaseUrl}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-client-id': gwConfig.primaryId,
            'x-client-secret': gwConfig.secretKey,
            'x-api-version': '2023-08-01',
          },
          body: JSON.stringify({
            order_id: orderId,
            order_amount: Number(totalAmount.toFixed(2)),
            order_currency: 'INR',
            customer_details: {
              customer_id: user.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'carping_user',
              customer_name: sanitizeText(shippingDetails.fullName, 80) || user.name || 'CarPing User',
              customer_email: user.email || 'user@carping.in',
              customer_phone: customerPhone,
            },
            order_note: `CarPing Order ${invoiceNumber}`,
          }),
        });
        const cfParsed = await safeReadExternalJson<{
          cf_order_id?: string;
          order_id?: string;
          payment_session_id?: string;
          message?: string;
        }>(cfRes, 'Cashfree');
        const cfJson = cfParsed.data;
        if (!cfParsed.ok || !cfJson?.payment_session_id) {
          res.status(502).json({
            error:
              cfJson?.message ||
              cfParsed.parseError ||
              'Failed to initialize Cashfree payment session. Verify Cashfree App ID & Secret Key.',
          });
          return;
        }
        cashfreeOrderId = cfJson.order_id || orderId;
        cashfreePaymentSessionId = cfJson.payment_session_id;
      } else if (selectedGateway === 'easebuzz' && gatewayConfigured) {
        const ebInitUrl =
          gwConfig.mode === 'live'
            ? 'https://pay.easebuzz.in/payment/initiateLink'
            : 'https://testpay.easebuzz.in/payment/initiateLink';
        const ebPayBase =
          gwConfig.mode === 'live'
            ? 'https://pay.easebuzz.in/pay'
            : 'https://testpay.easebuzz.in/pay';
        const amountStr = totalAmount.toFixed(2);
        const productInfo = sanitizeText(product.name, 80) || 'CarPing QR Tag';
        const firstName =
          sanitizeText(shippingDetails.fullName, 60) || user.name || 'CarPing User';
        const email = user.email || 'user@carping.in';
        const phone =
          sanitizeText(shippingDetails.phone, 20).replace(/\D/g, '').slice(-10) || '9999999999';
        const hashString = `${gwConfig.primaryId}|${orderId}|${amountStr}|${productInfo}|${firstName}|${email}|||||||||||${gwConfig.secretKey}`;
        const hash = crypto.createHash('sha512').update(hashString).digest('hex');
        const origin =
          (typeof req.headers.origin === 'string' && req.headers.origin) ||
          (process.env.APP_URL || '').replace(/\/+$/, '') ||
          'https://carping.learncraft.in';
        const bodyParams = new URLSearchParams({
          key: gwConfig.primaryId,
          txnid: orderId,
          amount: amountStr,
          productinfo: productInfo,
          firstname: firstName,
          phone,
          email,
          surl: `${origin}/dashboard/orders?order=${orderId}&gw=easebuzz`,
          furl: `${origin}/order?failed=${orderId}`,
          hash,
        });
        const ebRes = await fetch(ebInitUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: bodyParams.toString(),
        });
        const ebParsed = await safeReadExternalJson<{
          status?: number;
          data?: string;
          error_desc?: string;
        }>(ebRes, 'Easebuzz');
        const ebJson = ebParsed.data;
        if (!ebParsed.ok || ebJson?.status !== 1 || !ebJson?.data) {
          res.status(502).json({
            error:
              ebJson?.error_desc ||
              ebParsed.parseError ||
              'Failed to initialize Easebuzz payment link. Verify Merchant Key & Salt.',
          });
          return;
        }
        easebuzzAccessKey = ebJson.data;
        easebuzzPaymentUrl = `${ebPayBase}/${ebJson.data}`;
        easebuzzTxnId = orderId;
      } else if (selectedGateway === 'google_upi') {
        const vpa = gwConfig.primaryId || 'carping@okaxis';
        const merchantName = gwConfig.secondaryName || 'CarPing India';
        const merchantCode = gwConfig.merchantCode || '5999';
        googleUpiUri =
          `upi://pay?pa=${encodeURIComponent(vpa)}` +
          `&pn=${encodeURIComponent(merchantName)}` +
          `&tr=${encodeURIComponent(orderId)}` +
          `&tn=${encodeURIComponent(`CarPing ${invoiceNumber}`)}` +
          `&am=${totalAmount.toFixed(2)}` +
          `&cu=INR` +
          `&mc=${encodeURIComponent(merchantCode)}`;
      }

      await commitWrites(
        [
          {
            docPath: `orders/${orderId}`,
            data: {
              orderId,
              userId: user.uid,
              items: [
                {
                  productId: product.id,
                  name: product.name,
                  tagType: product.tagType,
                  tagCount: product.tagCount,
                  quantity,
                  unitPriceInr: product.priceInr,
                },
              ],
              subtotal,
              shippingFee,
              discountAmount: 0,
              totalAmount,
              currency: 'INR',
              selectedGateway,
              paymentGatewayId: selectedGateway,
              paymentGatewayMode: gwConfig.mode,
              providerOrderId:
                selectedGateway === 'easebuzz'
                  ? easebuzzTxnId || orderId
                  : razorpayOrderId ||
                    cashfreeOrderId ||
                    orderId,
              providerSessionId:
                cashfreePaymentSessionId ||
                easebuzzPaymentUrl ||
                googleUpiUri ||
                null,
              credentialVersionId: checkoutCredentialVersionId,
              credentialVersion: checkoutCredentialVersionId,
              paymentStatus: 'pending',
              fulfilmentStatus: 'pending',
              shippingDetails: {
                fullName: sanitizeText(shippingDetails.fullName, 100),
                phone: sanitizeText(shippingDetails.phone, 20),
                addressLine: sanitizeText(shippingDetails.addressLine, 200),
                city: sanitizeText(shippingDetails.city, 80),
                state: sanitizeText(shippingDetails.state, 80),
                pincode: sanitizeText(shippingDetails.pincode, 12),
                ...(targetTagId ? { targetTagId } : {}),
              },
              invoiceNumber,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.status(201).json({
        success: true,
        orderId,
        invoiceNumber,
        totalAmount,
        currency: 'INR',
        gateway: selectedGateway,
        gatewayConfigured,
        gatewayMode: gwConfig.mode,
        razorpayConfigured: selectedGateway === 'razorpay' && gatewayConfigured,
        razorpayKeyId:
          selectedGateway === 'razorpay' && gatewayConfigured ? gwConfig.primaryId : null,
        razorpayOrderId,
        razorpay:
          selectedGateway === 'razorpay'
            ? {
                configured: gatewayConfigured,
                keyId: gatewayConfigured ? gwConfig.primaryId : null,
                orderId: razorpayOrderId,
              }
            : null,
        cashfree:
          selectedGateway === 'cashfree'
            ? {
                configured: gatewayConfigured,
                mode: gwConfig.mode === 'live' ? 'production' : 'sandbox',
                orderId: cashfreeOrderId || orderId,
                paymentSessionId: cashfreePaymentSessionId,
              }
            : null,
        easebuzz:
          selectedGateway === 'easebuzz'
            ? {
                configured: gatewayConfigured,
                mode: gwConfig.mode,
                accessKey: easebuzzAccessKey,
                paymentUrl: easebuzzPaymentUrl,
                  txnId: easebuzzTxnId,
              }
            : null,
        googleUpi:
          selectedGateway === 'google_upi'
            ? {
                configured: gatewayConfigured,
                upiId: gwConfig.primaryId || 'carping@okaxis',
                merchantName: gwConfig.secondaryName || 'CarPing India',
                merchantCode: gwConfig.merchantCode || '5999',
                upiUri: googleUpiUri,
              }
            : null,
        devTestCheckoutAvailable: false,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Order creation failed',
      });
    }
  });

  // Super Admin-only manual UPI settlement reconciliation
  router.post(
    '/admin/payments/reconcile',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      const idToken = req.idToken!;
      const orderId = sanitizeText(req.body?.orderId, 128);
      const outcome = req.body?.outcome === 'paid'
        ? 'paid'
        : req.body?.outcome === 'failed'
          ? 'failed'
          : '';
      const note = sanitizeText(req.body?.note, 500);
      const reference = sanitizeText(req.body?.reference, 128);
      if (!orderId || !outcome || note.length < 3 || !reference) {
        res.status(400).json({
          error: 'orderId, outcome, meaningful note, and settlement reference are required.',
        });
        return;
      }
      const order = await getDocByPath(`orders/${orderId}`, idToken);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      const savedGateway = String(order.paymentGatewayId || order.selectedGateway || '');
      if (savedGateway !== 'google_upi') {
        res.status(400).json({ error: 'Manual reconciliation is only supported for Direct UPI orders.' });
        return;
      }
      if (order.paymentStatus === 'paid') {
        res.json({ success: true, alreadyPaid: true, orderId });
        return;
      }
      if (outcome === 'failed') {
        await commitWrites([
          {
            docPath: `orders/${orderId}`,
            data: {
              paymentStatus: 'failed',
              reconciliation: {
                outcome: 'failed',
                reference,
                note,
                reconciledByUid: user.uid,
                reconciledAt: SERVER_TIMESTAMP_SENTINEL,
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['paymentStatus', 'reconciliation', 'updatedAt'],
          },
        ], idToken);
      } else {
        const fulfilment = await fulfillPaidOrder({
          order,
          orderId,
          provider: 'google_upi',
          providerOrderId: orderId,
          providerPaymentId: reference,
          mode: order.paymentGatewayMode === 'live' ? 'production' : 'test',
          idToken,
          allowPhysicalProvisioning: true,
        });
        if (!fulfilment.alreadyPaid) {
          await commitWrites([
            {
              docPath: `orders/${orderId}`,
              data: {
                reconciliation: {
                  outcome: 'paid',
                  reference,
                  note,
                  reconciledByUid: user.uid,
                  reconciledAt: SERVER_TIMESTAMP_SENTINEL,
                },
              },
              mergeFields: ['reconciliation'],
            },
          ], idToken);
        }
      }

      const auditId = generateId('aud');
      await commitWrites([
        {
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            actorRole: 'super_admin',
            action: 'PAYMENT_RECONCILIATION',
            entityType: 'order',
            entityId: orderId,
            gatewayId: 'google_upi',
            details: { outcome, reference, note },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ], idToken);
      res.json({ success: true, alreadyPaid: outcome === 'paid' && order.paymentStatus === 'paid', orderId });
    }
  );

  // Server-Side Payment Verification & Tag/PIN Fulfilment
  router.post('/payments/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const orderId = sanitizeText(req.body?.orderId, 128);

    if (!orderId) {
      res.status(400).json({ error: 'orderId is required' });
      return;
    }

    try {
      const [order, runtimeGateways] = await Promise.all([
        getDocByPath(`orders/${orderId}`, idToken),
        getRuntimePaymentGateways(idToken),
      ]);
      if (!order || order.userId !== user.uid) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (order.paymentStatus === 'paid') {
        res.json({ success: true, alreadyPaid: true, orderId, provisionedTags: [] });
        return;
      }
      const savedGateway = String(
        order.paymentGatewayId || order.selectedGateway || ''
      ) as PaymentGatewayId;
      if (
        savedGateway !== 'razorpay' &&
        savedGateway !== 'cashfree' &&
        savedGateway !== 'easebuzz' &&
        savedGateway !== 'google_upi'
      ) {
        res.status(409).json({
          error: 'This legacy order has no safe saved payment gateway context and cannot be automatically verified.',
        });
        return;
      }
      const savedGatewayMode = order.paymentGatewayMode;
      if (savedGatewayMode !== 'live' && savedGatewayMode !== 'sandbox') {
        res.status(409).json({
          error: 'This order has no valid saved payment mode and cannot be automatically verified. Preserve it for authorized manual review.',
        });
        return;
      }
      const credentialVersionId = String(
        order.credentialVersionId || order.credentialVersion || ''
      );
      const historicalGateway = await getCredentialsForOrder(
        savedGateway,
        credentialVersionId || undefined,
        idToken
      );
      if (credentialVersionId && !historicalGateway) {
        res.status(409).json({
          error: 'The credential version saved on this order is unavailable. The order cannot be safely verified.',
        });
        return;
      }
      if (historicalGateway && historicalGateway.mode !== savedGatewayMode) {
        res.status(409).json({
          error: 'The saved payment mode does not match the historical credential version. The order cannot be safely verified.',
        });
        return;
      }
      if (!credentialVersionId && savedGateway !== 'google_upi') {
        res.status(409).json({
          error: 'This legacy order has no credential version and cannot be automatically verified. Preserve it for authorized manual review.',
        });
        return;
      }
      const mode = savedGateway;

      let providerOrderId = orderId;
      let providerPaymentId = '';
      let paymentEnvMode: 'production' | 'test' = 'test';

      if (mode === 'razorpay') {
        const gw = historicalGateway;
        if (!gw) { res.status(409).json({ error:'Razorpay historical credentials are unavailable.' }); return; }
        const razorpayOrderId = sanitizeText(req.body?.razorpay_order_id, 128);
        const razorpayPaymentId = sanitizeText(req.body?.razorpay_payment_id, 128);
        const razorpaySignature = sanitizeText(req.body?.razorpay_signature, 256);
        const keyId = gw.primaryId;
        const secret = gw.secretKey;
        const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
        if (!savedProviderOrderId) {
          res.status(409).json({ error: 'Razorpay provider order ID is missing from the saved order.' });
          return;
        }
        if (!keyId || !secret || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
          res.status(400).json({ error: 'Incomplete Razorpay signature payload.' });
          return;
        }
        if (razorpayOrderId !== savedProviderOrderId) {
          res.status(400).json({ error: 'Razorpay order ID does not match the saved provider order.' });
          return;
        }
        const expectedSig = crypto
          .createHmac('sha256', secret)
          .update(`${razorpayOrderId}|${razorpayPaymentId}`)
          .digest('hex');
        if (!timingSafeEqualHex(expectedSig, razorpaySignature)) {
          res.status(400).json({ error: 'Razorpay payment signature verification failed.' });
          return;
        }

        const auth = Buffer.from(`${keyId}:${secret}`).toString('base64');
        const rpOrderRes = await fetch(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        const rpOrderParsed = await safeReadExternalJson<{
          id?: string;
          receipt?: string;
          amount?: number;
          notes?: { carpingOrderId?: string };
        }>(rpOrderRes, 'Razorpay');
        if (!rpOrderParsed.ok || !rpOrderParsed.data) {
          res.status(502).json({
            error: rpOrderParsed.parseError || 'Unable to verify Razorpay order record.',
          });
          return;
        }
        const rpOrder = rpOrderParsed.data;
        const linkedOrderId = rpOrder.receipt || rpOrder.notes?.carpingOrderId;
        const expectedPaise = Math.round(Number(order.totalAmount || 0) * 100);
        if (
          rpOrder.id !== savedProviderOrderId ||
          linkedOrderId !== orderId ||
          Number(rpOrder.amount || 0) !== expectedPaise
        ) {
          res.status(400).json({ error: 'Razorpay order ID, amount or receipt mismatch.' });
          return;
        }

        const rpPaymentRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        const rpPaymentParsed = await safeReadExternalJson<{
          id?: string;
          order_id?: string;
          status?: string;
          amount?: number;
          currency?: string;
        }>(rpPaymentRes, 'Razorpay');
        const rpPayment = rpPaymentParsed.data;
        if (
          !rpPaymentParsed.ok ||
          rpPayment?.id !== razorpayPaymentId ||
          rpPayment.order_id !== savedProviderOrderId ||
          rpPayment.status !== 'captured' ||
          rpPayment.currency !== 'INR' ||
          Number(rpPayment.amount || 0) !== expectedPaise
        ) {
          res.status(400).json({
            error: 'Razorpay payment is not captured for the saved order, amount and currency.',
          });
          return;
        }

        providerOrderId = razorpayOrderId;
        providerPaymentId = razorpayPaymentId;
        paymentEnvMode = savedGatewayMode === 'live' ? 'production' : 'test';
      } else if (mode === 'cashfree') {
        const gw = historicalGateway;
        if (!gw) { res.status(409).json({ error:'Cashfree historical credentials are unavailable.' }); return; }
        if (isGatewayConfigured(gw)) {
          const cfBaseUrl =
            savedGatewayMode === 'live'
              ? 'https://api.cashfree.com/pg'
              : 'https://sandbox.cashfree.com/pg';
          const cfOrderId = sanitizeText(order.providerOrderId, 128);
          if (!cfOrderId) {
            res.status(409).json({ error: 'Cashfree provider order ID is missing from the saved order.' });
            return;
          }
          const cfRes = await fetch(
            `${cfBaseUrl}/orders/${encodeURIComponent(cfOrderId)}`,
            {
              headers: {
                'x-client-id': gw.primaryId,
                'x-client-secret': gw.secretKey,
                'x-api-version': '2023-08-01',
              },
            }
          );
          const cfParsed = await safeReadExternalJson<{
            order_id?: string;
            cf_order_id?: string;
            order_status?: string;
            order_amount?: number;
            order_currency?: string;
          }>(cfRes, 'Cashfree');
          if (!cfParsed.ok || !cfParsed.data) {
            res.status(502).json({
              error: cfParsed.parseError || 'Unable to verify Cashfree order status.',
            });
            return;
          }
          const cfData = cfParsed.data;
          if (cfData.order_id !== cfOrderId) {
            res.status(400).json({ error: 'Cashfree returned order ID does not match the saved provider order.' });
            return;
          }
          if (cfData.order_status !== 'PAID') {
            res.status(400).json({
              error: `Cashfree order is not paid yet (status: ${cfData.order_status || 'PENDING'}).`,
            });
            return;
          }
          if (Number(cfData.order_amount || 0) !== Number(order.totalAmount || 0)) {
            res.status(400).json({ error: 'Cashfree paid amount does not match order total.' });
            return;
          }
          if (cfData.order_currency !== 'INR') {
            res.status(400).json({ error: 'Cashfree order currency mismatch.' });
            return;
          }
          const cfPaymentsRes = await fetch(
            `${cfBaseUrl}/orders/${encodeURIComponent(cfOrderId)}/payments`,
            {
              headers: {
                'x-client-id': gw.primaryId,
                'x-client-secret': gw.secretKey,
                'x-api-version': '2023-08-01',
              },
            }
          );
          const cfPaymentsParsed = await safeReadExternalJson<
            Array<{
              cf_payment_id?: string;
              payment_status?: string;
              payment_amount?: number;
              payment_currency?: string;
            }>
          >(cfPaymentsRes, 'Cashfree');
          const successfulPayment = cfPaymentsParsed.data?.find(
            (payment) =>
              payment.payment_status === 'SUCCESS' &&
              Number(payment.payment_amount || 0) === Number(order.totalAmount || 0) &&
              payment.payment_currency === 'INR'
          );
          if (!cfPaymentsParsed.ok || !successfulPayment?.cf_payment_id) {
            res.status(400).json({
              error: 'Cashfree has no successful provider payment record for the saved order.',
            });
            return;
          }
          providerOrderId = cfOrderId;
          providerPaymentId = successfulPayment.cf_payment_id;
          paymentEnvMode = savedGatewayMode === 'live' ? 'production' : 'test';
        } else {
          res.status(503).json({ error: 'Cashfree historical credentials are not configured.' });
          return;
        }
      } else if (mode === 'easebuzz') {
        const gw = historicalGateway;
        if (!gw) { res.status(409).json({ error:'Easebuzz historical credentials are unavailable.' }); return; }
        const txnid = sanitizeText(req.body?.txnid || orderId, 128);
        const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
        if (!savedProviderOrderId) {
          res.status(409).json({ error: 'Easebuzz transaction ID is missing from the saved order.' });
          return;
        }
        if (txnid !== savedProviderOrderId) {
          res.status(400).json({ error: 'Easebuzz transaction ID does not match the saved order.' });
          return;
        }
        const easepayid = sanitizeText(req.body?.easepayid, 128);
        const reverseHash = sanitizeText(req.body?.hash, 256);

        if (isGatewayConfigured(gw) && reverseHash) {
          if (!easepayid) {
            res.status(400).json({ error: 'Easebuzz callback has no genuine easepayid.' });
            return;
          }
          const ebStatus = sanitizeText(req.body?.status, 40) || 'success';
          const ebEmail = sanitizeText(req.body?.email, 160) || user.email || '';
          const ebFirst = sanitizeText(req.body?.firstname, 80) || user.name || '';
          const ebProd = sanitizeText(req.body?.productinfo, 80) || '';
          const ebAmt = sanitizeText(req.body?.amount, 40) || Number(order.totalAmount || 0).toFixed(2);
          const expectedRev = crypto
            .createHash('sha512')
            .update(
              `${gw.secretKey}|${ebStatus}|||||||||||${ebEmail}|${ebFirst}|${ebProd}|${ebAmt}|${txnid}|${gw.primaryId}`
            )
            .digest('hex');
          if (!timingSafeEqualHex(expectedRev, reverseHash) || ebStatus.toLowerCase() !== 'success') {
            res.status(400).json({ error: 'Easebuzz payment signature verification failed.' });
            return;
          }
          if (Number(ebAmt) !== Number(order.totalAmount || 0)) {
            res.status(400).json({ error: 'Easebuzz payment amount mismatch.' });
            return;
          }
          providerOrderId = txnid;
          providerPaymentId = easepayid;
          paymentEnvMode = savedGatewayMode === 'live' ? 'production' : 'test';
        } else if (isGatewayConfigured(gw)) {
          // Retrieve status directly from Easebuzz Transaction API
          const retrieveUrl =
            savedGatewayMode === 'live'
              ? 'https://dashboard.easebuzz.in/transaction/v2/retrieve'
              : 'https://testdashboard.easebuzz.in/transaction/v2/retrieve';
          const amountStr = Number(order.totalAmount || 0).toFixed(2);
          const email = user.email || 'user@carping.in';
          const phone =
            sanitizeText(
              (order.shippingDetails as Record<string, unknown> | undefined)?.phone,
              20
            )
              .replace(/\D/g, '')
              .slice(-10) || '9999999999';
          const hash = crypto
            .createHash('sha512')
            .update(`${gw.primaryId}|${savedProviderOrderId}|${amountStr}|${email}|${phone}|${gw.secretKey}`)
            .digest('hex');
          const ebRes = await fetch(retrieveUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              txnid: savedProviderOrderId,
              key: gw.primaryId,
              amount: amountStr,
              email,
              phone,
              hash,
            }).toString(),
          });
          const ebParsed = await safeReadExternalJson<{
            status?: boolean;
            msg?: { status?: string; easepayid?: string; amount?: string; txnid?: string };
          }>(ebRes, 'Easebuzz');
          const ebJson = ebParsed.data;
          if (
            !ebParsed.ok ||
            !ebJson?.status ||
            ebJson.msg?.status?.toLowerCase() !== 'success' ||
            (ebJson.msg?.txnid && ebJson.msg.txnid !== savedProviderOrderId) ||
            Number(ebJson.msg?.amount || 0) !== Number(order.totalAmount || 0)
          ) {
            res.status(400).json({
              error:
                ebParsed.parseError ||
                'Easebuzz transaction is not completed yet. Complete payment in Easebuzz first.',
            });
            return;
          }
          if (!sanitizeText(ebJson.msg?.easepayid, 128)) {
            res.status(400).json({ error: 'Easebuzz transaction retrieval has no genuine easepayid.' });
            return;
          }
          providerOrderId = savedProviderOrderId;
          providerPaymentId = sanitizeText(ebJson.msg?.easepayid, 128);
          paymentEnvMode = savedGatewayMode === 'live' ? 'production' : 'test';
        } else {
          res.status(503).json({ error: 'Easebuzz credentials are not configured.' });
          return;
        }
      } else if (mode === 'google_upi') {
        const gw = historicalGateway || runtimeGateways.google_upi;
        if (savedGatewayMode === 'live' && !isGatewayConfigured(gw)) {
          res.status(503).json({ error: 'Google UPI merchant VPA is not configured.' });
          return;
        }
        const utrRaw = sanitizeText(req.body?.utrNumber, 64).replace(/\s+/g, '');
        if (!utrRaw || !/^[a-zA-Z0-9]{8,36}$/.test(utrRaw)) {
          res.status(400).json({
            error: 'Enter a valid 8–36 character UPI UTR / Google Pay Transaction Reference ID.',
          });
          return;
        }
        await commitWrites([
          {
            docPath: `orders/${orderId}`,
            data: {
              unverifiedUpiClaim: {
                utrNumber: utrRaw,
                submittedAt: SERVER_TIMESTAMP_SENTINEL,
                status: 'pending_reconciliation',
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['unverifiedUpiClaim', 'updatedAt'],
          },
        ], idToken);
        res.json({
          success: false,
          pendingReconciliation: true,
          orderId,
          provider: 'google_upi',
          error: 'UPI payment is pending verification. A Super Admin must reconcile the settlement.',
        });
        return;
      }

      const userIsAdmin = await isUserAdmin(user, idToken);
      const fulfilment = await fulfillPaidOrder({
        order,
        orderId,
        provider: mode,
        providerOrderId,
        providerPaymentId,
        mode: paymentEnvMode,
        idToken,
        allowPhysicalProvisioning: Boolean(getAdminDb() || userIsAdmin),
      });

      res.json({
        success: true,
        alreadyPaid: fulfilment.alreadyPaid,
        orderId,
        paymentId: fulfilment.paymentId,
        provider: mode,
        provisionedTags: fulfilment.provisionedTags,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Payment verification failed',
      });
    }
  });

  // Razorpay Webhook Handler with Raw-Body HMAC Verification & Idempotent Reconciliation
  router.get('/webhooks/notifications/meta', (req: Request, res: Response) => {
    const verifyToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN || '';
    if (
      !verifyToken ||
      req.query['hub.mode'] !== 'subscribe' ||
      !verifyCallbackToken(req.query['hub.verify_token'], verifyToken)
    ) {
      res.sendStatus(403);
      return;
    }
    const challenge = req.query['hub.challenge'];
    if (typeof challenge !== 'string' || challenge.length === 0) {
      res.status(400).send('Invalid webhook challenge.');
      return;
    }
    res.type('text/plain').send(challenge);
  });

  router.post('/webhooks/notifications/meta', async (req: RawBodyRequest, res: Response) => {
    const appSecret = process.env.META_WHATSAPP_APP_SECRET || '';
    if (!req.rawBody || !verifyMetaWebhookSignature(req.rawBody, req.headers['x-hub-signature-256'], appSecret)) {
      res.status(401).json({ error: 'Invalid notification callback authentication.' });
      return;
    }
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.entry)) {
        res.status(400).json({ error: 'Malformed Meta callback payload.' });
        return;
      }
      const entries = payload.entry as Array<Record<string, unknown>>;
      if (entries.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.changes))) {
        res.status(400).json({ error: 'Malformed Meta callback entry.' });
        return;
      }
      const outcomes: string[] = [];
      for (const entry of entries) {
        const changes = entry.changes as unknown[];
        if (changes.some((change) => !change || typeof change !== 'object' || Array.isArray(change))) {
          res.status(400).json({ error: 'Malformed Meta callback change.' });
          return;
        }
        for (const change of changes) {
          const value = (change as Record<string, unknown>).value;
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            res.status(400).json({ error: 'Malformed Meta callback change value.' });
            return;
          }
          const rawStatuses = (value as Record<string, unknown>).statuses;
          if (rawStatuses === undefined) continue;
          if (!Array.isArray(rawStatuses) || rawStatuses.some((status) => !status || typeof status !== 'object' || Array.isArray(status))) {
            res.status(400).json({ error: 'Malformed Meta callback statuses.' });
            return;
          }
          const statuses = rawStatuses as Array<Record<string, unknown>>;
          for (const status of statuses) {
            const providerId = sanitizeText(status?.id, 200);
            const state = normalizeMetaStatus(status?.status);
            const timestamp = sanitizeText(status?.timestamp, 32);
            if (!providerId || !timestamp || state === 'unknown') continue;
            outcomes.push(await applyProviderStatus({
              provider: 'meta',
              providerId,
              eventIdentity: `${providerId}:${state}:${timestamp}`,
              status: state,
              safeRawStatus: state,
            }));
          }
        }
      }
      res.json({ received: true, processed: outcomes.length });
    } catch {
      res.status(500).json({ error: 'Notification callback processing failed.' });
    }
  });

  router.post('/webhooks/notifications/msg91', async (req: Request, res: Response) => {
    const allowedIps = (process.env.MSG91_CALLBACK_ALLOWED_IPS || '').split(',').map((ip) => ip.trim()).filter(Boolean);
    const callbackPeer = req.socket.remoteAddress || '';
    if (
      !verifyCallbackAuthorization(req.headers.authorization, process.env.MSG91_CALLBACK_TOKEN || '') ||
      allowedIps.length === 0 ||
      !isAllowedProviderCallbackIp(callbackPeer, allowedIps, process.env.CARPING_CALLBACK_IP_MODE || '')
    ) {
      res.status(401).json({ error: 'Invalid notification callback authentication.' });
      return;
    }
    try {
      let reports: Array<Record<string, unknown>> = [];
      let body: unknown = req.body;
      if (body && typeof body === 'object' && !Array.isArray(body) &&
        typeof (body as Record<string, unknown>).data === 'string') {
        try {
          const parsed = JSON.parse((body as Record<string, string>).data) as unknown;
          body = parsed;
        } catch {
          res.status(400).json({ error: 'Malformed MSG91 callback payload.' });
          return;
        }
      }
      if (Array.isArray(body)) {
        if (!body.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
          res.status(400).json({ error: 'Unsupported MSG91 callback payload.' });
          return;
        }
        reports = body.flatMap((item) => {
          const record = item as Record<string, unknown>;
          if (Array.isArray(record.report)) {
            return record.report.map((report) => ({
              ...(report && typeof report === 'object' ? report as Record<string, unknown> : {}),
              requestId: (report as Record<string, unknown> | null)?.requestId || record.requestId,
            }));
          }
          if (Array.isArray(record.data)) return record.data as Array<Record<string, unknown>>;
          return [record];
        });
      } else if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        if (Array.isArray(record.data)) reports = record.data as Array<Record<string, unknown>>;
        else if (typeof record.data === 'string') {
          res.status(400).json({ error: 'Unsupported MSG91 callback payload.' });
          return;
        } else reports = [record];
      } else {
        res.status(400).json({ error: 'Unsupported MSG91 callback payload.' });
        return;
      }
      if (reports.length === 0 || reports.some((report) => !report || typeof report !== 'object' || Array.isArray(report))) {
        res.status(400).json({ error: 'Unsupported MSG91 callback payload.' });
        return;
      }
      if (reports.some((report) => {
        const id = report.requestId || report.message_uuid;
        const status = report.status ?? report.description ?? report.desc ?? report.event;
        return typeof id !== 'string' || !id || id.length > 200 ||
          !(typeof status === 'string' || typeof status === 'number');
      })) {
        res.status(400).json({ error: 'Malformed MSG91 callback report.' });
        return;
      }
      const outcomes: string[] = [];
      for (const report of reports) {
        const providerId = sanitizeText(report.requestId || report.message_uuid, 200);
        const rawStatus = report.status ?? report.description ?? report.desc ?? report.event;
        const state = normalizeMsg91Status(report.status ?? report.event, report.description ?? report.desc);
        const eventIdentity = sanitizeText(report.eventId || report.event_id, 160) || `${providerId}:${String(rawStatus)}:${String(report.date || report.ts || '')}`;
        if (!providerId || state === 'unknown') continue;
        outcomes.push(await applyProviderStatus({
          provider: 'msg91', providerId, eventIdentity, status: state,
          safeRawStatus: String(rawStatus || state),
        }));
      }
      res.json({ received: true, processed: outcomes.length });
    } catch {
      res.status(500).json({ error: 'Notification callback processing failed.' });
    }
  });

  router.post('/webhooks/notifications/exotel', async (req: Request, res: Response) => {
    const allowedIps = (process.env.EXOTEL_CALLBACK_ALLOWED_IPS || '').split(',').map((ip) => ip.trim()).filter(Boolean);
    // Use the socket peer only; never trust client-provided forwarded-IP headers.
    const remoteAddress = req.socket.remoteAddress || '';
    if (
      !verifyCallbackAuthorization(req.headers.authorization, process.env.EXOTEL_CALLBACK_TOKEN || '') ||
      allowedIps.length === 0 ||
      !isAllowedProviderCallbackIp(remoteAddress, allowedIps, process.env.CARPING_CALLBACK_IP_MODE || '')
    ) {
      res.status(401).json({ error: 'Invalid notification callback authentication.' });
      return;
    }
    const providerId = sanitizeText(req.body?.CallSid || req.body?.call_sid, 200);
    const rawState = req.body?.Status || req.body?.status || req.body?.call_state;
    const state = normalizeExotelCallStatus(rawState);
    if (!providerId || state === 'unknown') {
      res.status(400).json({ error: 'Malformed call status callback.' });
      return;
    }
    const timestamp = sanitizeText(req.body?.DateUpdated || req.body?.date_updated, 80);
    // Exotel payloads handled here provide CallSid, Status, and optionally DateUpdated;
    // no stable provider event ID is supplied by this callback shape.
    const eventIdentity = exotelCallbackEventIdentity(providerId, state, timestamp);
    try {
      const result = await applyProviderStatus({
        provider: 'exotel', providerId, eventIdentity, status: state,
        safeRawStatus: String(rawState || state),
      });
      res.json({ received: true, result });
    } catch {
      res.status(500).json({ error: 'Notification callback processing failed.' });
    }
  });

  router.post('/webhooks/razorpay', async (req: RawBodyRequest, res: Response) => {
    const signature = String(req.headers['x-razorpay-signature'] || '');
    if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0) {
      res.status(400).json({ error: 'Raw webhook body is unavailable; signature verification cannot proceed.' });
      return;
    }

    if (!getAdminDb()) {
      res.status(503).json({
        error: 'Firebase Admin SDK service account not configured for webhook reconciliation.',
      });
      return;
    }

    try {
      const event = String(req.body?.event || '');
      const paymentEntity = req.body?.payload?.payment?.entity as
        | {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
            notes?: { carpingOrderId?: string };
          }
        | undefined;
      const orderEntity = req.body?.payload?.order?.entity as
        | {
            id?: string;
            receipt?: string;
            amount?: number;
            amount_paid?: number;
            notes?: { carpingOrderId?: string };
          }
        | undefined;

      const carpingOrderId = sanitizeText(
        orderEntity?.receipt ||
          orderEntity?.notes?.carpingOrderId ||
          paymentEntity?.notes?.carpingOrderId,
        128
      );
      const providerPaymentId = sanitizeText(paymentEntity?.id, 128);
      const providerOrderId = sanitizeText(paymentEntity?.order_id, 128);
      if (!carpingOrderId) {
        res.status(400).json({ error: 'Razorpay webhook has no linked CarPing order.' });
        return;
      }

      const order = await getDocByPath(`orders/${carpingOrderId}`);
      if (!order) {
        res.status(404).json({ error: 'CarPing order was not found for this Razorpay webhook.' });
        return;
      }
      if (String(order.paymentGatewayId || order.selectedGateway || '') !== 'razorpay') {
        res.status(400).json({ error: 'Webhook provider does not match the order payment gateway.' });
        return;
      }

      const credentialVersionId = String(
        order.credentialVersionId || order.credentialVersion || ''
      );
      const historical = await getCredentialsForOrder(
        'razorpay',
        credentialVersionId || undefined
      );
      if (credentialVersionId && !historical) {
        res.status(409).json({ error: 'Razorpay historical webhook credentials are unavailable.' });
        return;
      }
      const runtimeGateways = await getRuntimePaymentGateways();
      const secret = historical
        ? historical.webhookSecret
        : (!credentialVersionId
            ? (runtimeGateways.razorpay.webhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET || '')
            : '');
      if (!secret) {
        res.status(503).json({ error: 'Razorpay webhook secret not configured.' });
        return;
      }
      const expected = crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
      if (!timingSafeEqualHex(expected, signature)) {
        res.status(400).json({ error: 'Invalid webhook signature.' });
        return;
      }

      const razorpayEventId = sanitizeText(req.headers['x-razorpay-event-id'], 160);
      const signedEventIdentity = `${event}:${carpingOrderId}:${providerOrderId}:${providerPaymentId}:${String(req.body?.created_at || '')}`;
      const webhookEventDocumentIds = [
        paymentWebhookEventDocumentId('razorpay', signedEventIdentity),
        ...(razorpayEventId
          ? [paymentWebhookEventDocumentId('razorpay-event-id', razorpayEventId)]
          : []),
      ];

      if (event === 'order.paid' || event === 'payment.captured') {
        if (!providerPaymentId) {
          res.status(400).json({ error: 'Razorpay webhook has no provider payment ID.' });
          return;
        }
        const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
        if (!savedProviderOrderId || !providerOrderId) {
          res.status(400).json({ error: 'Razorpay provider order ID is missing.' });
          return;
        }
        if (savedProviderOrderId !== providerOrderId) {
          res.status(400).json({ error: 'Razorpay webhook order ID mismatch.' });
          return;
        }
        if (orderEntity?.id && orderEntity.id !== providerOrderId) {
          res.status(400).json({ error: 'Razorpay payment and order entities reference different provider orders.' });
          return;
        }
        if (!paymentEntity || paymentEntity.status !== 'captured') {
          res.status(400).json({ error: 'Razorpay webhook must contain a captured payment entity.' });
          return;
        }
        if (paymentEntity.currency !== 'INR') {
          res.status(400).json({ error: 'Razorpay currency is missing or does not match INR.' });
          return;
        }
        const paidPaise = Number(paymentEntity.amount);
        const expectedPaise = Math.round(Number(order.totalAmount || 0) * 100);
        if (!Number.isSafeInteger(paidPaise) || paidPaise <= 0 || paidPaise !== expectedPaise) {
          res.status(400).json({ error: 'Razorpay captured amount does not match order total.' });
          return;
        }

        const result = await fulfillPaidOrder({
          order,
          orderId: carpingOrderId,
          provider: 'razorpay',
          providerOrderId: providerOrderId || carpingOrderId,
          providerPaymentId,
          mode: order.paymentGatewayMode === 'live' ? 'production' : 'test',
          allowPhysicalProvisioning: true,
          webhookEvent: { documentIds: webhookEventDocumentIds, eventType: event },
        });

        res.json({
          received: true,
          event,
          orderId: carpingOrderId,
          alreadyPaid: result.alreadyPaid,
          alreadyProcessed: result.alreadyProcessed,
          paymentId: result.paymentId,
        });
        return;
      }

      if (event === 'payment.failed') {
        if (!paymentEntity || paymentEntity.status !== 'failed') {
          res.status(400).json({ error: 'Razorpay failed webhook must contain a failed payment entity.' });
          return;
        }
        if (!providerPaymentId) {
          res.status(400).json({ error: 'Razorpay failed webhook has no provider payment ID.' });
          return;
        }
        const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
        if (!savedProviderOrderId || !providerOrderId || savedProviderOrderId !== providerOrderId) {
          res.status(400).json({ error: 'Razorpay failed webhook order ID does not match the saved provider order.' });
          return;
        }
        if (orderEntity?.id && orderEntity.id !== providerOrderId) {
          res.status(400).json({ error: 'Razorpay payment and order entities reference different provider orders.' });
          return;
        }

        const paymentId = `rp_fail_${providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(
          0,
          120
        );
        const recorded = await recordWebhookEvent({
          provider: 'razorpay',
          documentIds: webhookEventDocumentIds,
          eventType: event,
          orderId: carpingOrderId,
          providerOrderId,
          providerPaymentId,
          paymentRecord: {
            documentId: paymentId,
            data: {
              paymentId,
              orderId: carpingOrderId,
              userId: String(order.userId),
              provider: 'razorpay',
              providerOrderId,
              providerPaymentId,
              amount: Number(order.totalAmount || 0),
              currency: 'INR',
              status: 'failed',
              mode: order.paymentGatewayMode === 'live' ? 'production' : 'test',
              createdAt: FieldValue.serverTimestamp(),
            },
          },
        });
        res.json({ received: true, event, alreadyProcessed: !recorded });
        return;
      }

      const recorded = await recordWebhookEvent({
        provider: 'razorpay',
        documentIds: webhookEventDocumentIds,
        eventType: event || 'unknown',
        orderId: carpingOrderId,
        providerOrderId,
        providerPaymentId,
      });
      res.json({ received: true, event, alreadyProcessed: !recorded });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Webhook processing failed',
      });
    }
  });

  // Easebuzz callback verification
  router.post('/webhooks/easebuzz', async (req: Request, res: Response) => {
    try {
      if (!getAdminDb()) {
        res.status(503).json({ error: 'Firebase Admin SDK is required for webhook reconciliation.' });
        return;
      }
      const body = req.body || {};
      const txnid = sanitizeText(body.txnid, 128);
      if (!txnid) {
        res.status(400).json({ error: 'Easebuzz callback has no transaction ID.' });
        return;
      }
      const order = await getDocByPath(`orders/${txnid}`);
      if (!order) {
        res.json({ received: true, ignored: true, reason: 'order_not_found' });
        return;
      }
      if (String(order.paymentGatewayId || order.selectedGateway || '') !== 'easebuzz') {
        res.status(400).json({ error: 'Callback provider does not match the order payment gateway.' });
        return;
      }
      const savedProviderOrderId = sanitizeText(order.providerOrderId, 128);
      if (!savedProviderOrderId || txnid !== savedProviderOrderId) {
        res.status(400).json({ error: 'Easebuzz transaction ID does not match the saved provider order.' });
        return;
      }
      const easepayid = sanitizeText(body.easepayid, 128);
      if (!easepayid) {
        res.status(400).json({ error: 'Easebuzz callback has no genuine easepayid.' });
        return;
      }
      const credentialVersionId = String(
        order.credentialVersionId || order.credentialVersion || ''
      );
      const historical = await getCredentialsForOrder(
        'easebuzz',
        credentialVersionId || undefined
      );
      if (credentialVersionId && !historical) {
        res.status(409).json({ error: 'Easebuzz historical credentials are unavailable.' });
        return;
      }
      const runtimeGateways = await getRuntimePaymentGateways();
      const gateway = historical || (!credentialVersionId ? runtimeGateways.easebuzz : null);
      if (!gateway || !isGatewayConfigured(gateway)) {
        res.status(503).json({ error: 'Easebuzz credentials are not configured.' });
        return;
      }
      const status = sanitizeText(body.status, 40);
      const email = sanitizeText(body.email, 160);
      const firstname = sanitizeText(body.firstname, 80);
      const productinfo = sanitizeText(body.productinfo, 80);
      const amount = sanitizeText(body.amount, 40);
      const suppliedHash = sanitizeText(body.hash, 256);
      const expectedHash = crypto
        .createHash('sha512')
        .update(
          `${gateway.secretKey}|${status}|||||||||||${email}|${firstname}|${productinfo}|${amount}|${txnid}|${gateway.primaryId}`
        )
        .digest('hex');
      if (!timingSafeEqualHex(expectedHash, suppliedHash) || status.toLowerCase() !== 'success') {
        res.status(400).json({ error: 'Invalid Easebuzz callback signature or unsuccessful status.' });
        return;
      }
      if (Number(amount) !== Number(order.totalAmount || 0) || Number(amount) <= 0) {
        res.status(400).json({ error: 'Easebuzz payment amount mismatch.' });
        return;
      }
      const result = await fulfillPaidOrder({
        order,
        orderId: txnid,
        provider: 'easebuzz',
        providerOrderId: savedProviderOrderId,
        providerPaymentId: easepayid,
        mode: order.paymentGatewayMode === 'live' ? 'production' : 'test',
        allowPhysicalProvisioning: true,
        webhookEvent: {
          documentIds: [paymentWebhookEventDocumentId(
            'easebuzz',
            `success:${txnid}:${easepayid}`
          )],
          eventType: 'payment.success',
        },
      });
      res.json({
        received: true,
        orderId: txnid,
        alreadyPaid: result.alreadyPaid,
        alreadyProcessed: result.alreadyProcessed,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Easebuzz callback processing failed',
      });
    }
  });

  // Cashfree Webhook Handler with HMAC Signature Verification
  router.post('/webhooks/cashfree', async (req: RawBodyRequest, res: Response) => {
    const timestamp = String(req.headers['x-webhook-timestamp'] || '');
    const signature = String(req.headers['x-webhook-signature'] || '');
    if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0) {
      res.status(400).json({ error: 'Raw webhook body is unavailable; signature verification cannot proceed.' });
      return;
    }
    if (!timestamp || !signature) {
      res.status(400).json({ error: 'Cashfree webhook secret or signature headers missing.' });
      return;
    }

    if (!getAdminDb()) {
      res.status(503).json({
        error: 'Firebase Admin SDK service account not configured for webhook reconciliation.',
      });
      return;
    }

    try {
      const dataObj = (req.body?.data || {}) as Record<string, Record<string, unknown>>;
      const cfOrder = dataObj.order || {};
      const cfPayment = dataObj.payment || {};
      const carpingOrderId = sanitizeText(cfOrder.order_id, 128);
      const cfPayId = sanitizeText(cfPayment.cf_payment_id, 128);
      const paymentStatus = String(cfPayment.payment_status || '');
      if (!carpingOrderId) {
        res.status(400).json({ error: 'Cashfree webhook has no linked CarPing order.' });
        return;
      }
      if (!cfPayId) {
        res.status(400).json({ error: 'Cashfree webhook has no cf_payment_id.' });
        return;
      }
      const orderForSecret = await getDocByPath(`orders/${carpingOrderId}`);
      if (!orderForSecret) {
        res.json({ received: true, ignored: true, reason: 'order_not_found' });
        return;
      }
      if (String(orderForSecret.paymentGatewayId || orderForSecret.selectedGateway || '') !== 'cashfree') {
        res.status(400).json({ error: 'Webhook provider does not match the order payment gateway.' });
        return;
      }
      const savedProviderOrderId = sanitizeText(orderForSecret.providerOrderId, 128);
      if (!savedProviderOrderId || carpingOrderId !== savedProviderOrderId) {
        res.status(400).json({ error: 'Cashfree webhook order ID does not match the saved provider order.' });
        return;
      }
      const credentialVersionId = String(
        orderForSecret.credentialVersionId || orderForSecret.credentialVersion || ''
      );
      const historical = await getCredentialsForOrder(
        'cashfree',
        credentialVersionId || undefined
      );
      if (credentialVersionId && !historical) {
        res.status(409).json({ error: 'Cashfree historical webhook credentials are unavailable.' });
        return;
      }
      const runtimeGateways = await getRuntimePaymentGateways();
      const secret =
        historical
          ? (historical.webhookSecret || historical.secretKey)
          : (!credentialVersionId
              ? (
                  runtimeGateways.cashfree.webhookSecret ||
                  runtimeGateways.cashfree.secretKey ||
                  process.env.CASHFREE_WEBHOOK_SECRET ||
                  ''
                )
              : '');
      if (!secret) {
        res.status(400).json({ error: 'Cashfree webhook secret is unavailable.' });
        return;
      }
      const rawBody = req.rawBody.toString('utf8');
      const expectedBase64 = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}${rawBody}`)
        .digest('base64');
      const aBuf = Buffer.from(expectedBase64, 'utf8');
      const bBuf = Buffer.from(signature.trim(), 'utf8');
      if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
        res.status(400).json({ error: 'Invalid Cashfree webhook signature.' });
        return;
      }

      if (!isFreshCashfreeWebhookTimestamp(timestamp)) {
        res.status(400).json({ error: 'Cashfree webhook timestamp is invalid or outside the five-minute acceptance window.' });
        return;
      }

      const eventType = sanitizeText(req.body?.type, 120) || `payment.${paymentStatus.toLowerCase()}`;
      const cashfreeEventId = sanitizeText(req.body?.event_id || req.body?.eventId, 160);
      const cashfreeIdentity = `${eventType}:${carpingOrderId}:${cfPayId}:${paymentStatus}`;
      const webhookEventDocumentIds = [
        paymentWebhookEventDocumentId('cashfree', cashfreeIdentity),
        ...(cashfreeEventId
          ? [paymentWebhookEventDocumentId('cashfree-event-id', cashfreeEventId)]
          : []),
      ];

      if (paymentStatus === 'SUCCESS' && carpingOrderId) {
        const order = orderForSecret;
        if (String(cfPayment.payment_currency || '') !== 'INR') {
          res.status(400).json({ error: 'Cashfree payment currency mismatch.' });
          return;
        }
        if (cfOrder.order_currency !== 'INR') {
          res.status(400).json({ error: 'Cashfree order currency mismatch.' });
          return;
        }
        const paidAmt = Number(cfPayment.payment_amount);
        if (!Number.isFinite(paidAmt) || paidAmt <= 0) {
          res.status(400).json({ error: 'Cashfree webhook has no valid payment amount.' });
          return;
        }
        if (paidAmt !== Number(order.totalAmount || 0)) {
          res.status(400).json({ error: 'Cashfree payment amount mismatch.' });
          return;
        }
        const result = await fulfillPaidOrder({
          order,
          orderId: carpingOrderId,
          provider: 'cashfree',
          providerOrderId: savedProviderOrderId,
          providerPaymentId: cfPayId,
          mode: order.paymentGatewayMode === 'live' ? 'production' : 'test',
          allowPhysicalProvisioning: true,
          webhookEvent: { documentIds: webhookEventDocumentIds, eventType },
        });
        res.json({
          received: true,
          orderId: carpingOrderId,
          alreadyPaid: result.alreadyPaid,
          alreadyProcessed: result.alreadyProcessed,
        });
        return;
      }

      const recorded = await recordWebhookEvent({
        provider: 'cashfree',
        documentIds: webhookEventDocumentIds,
        eventType,
        orderId: carpingOrderId,
        providerOrderId: savedProviderOrderId,
        providerPaymentId: cfPayId,
      });
      res.json({ received: true, status: paymentStatus, alreadyProcessed: !recorded });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Cashfree webhook processing failed',
      });
    }
  });

  // Support / Contact Form Submission
  router.post('/contact', async (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 120);
    const email = sanitizeText(req.body?.email, 200);
    const subject = sanitizeText(req.body?.subject, 160);
    const message = sanitizeText(req.body?.message, 2000);
    const userId = sanitizeText(req.body?.userId, 128);

    if (!email || !subject || !message) {
      res.status(400).json({ error: 'Email, subject, and message are required.' });
      return;
    }

    const ticketId = generateId('tkt');
    try {
      await commitWrites([
        {
          docPath: `supportTickets/${ticketId}`,
          data: {
            ticketId,
            ...(userId ? { userId } : {}),
            ...(name ? { name } : {}),
            email,
            subject,
            message,
            status: 'open',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ]);
      res.status(201).json({ success: true, ticketId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit support ticket',
      });
    }
  });

  // Send Family / Organization Invitation Email
  router.post('/invitations/send-email', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const rate = checkRateLimit(`invite_email:${user.uid}`, 15, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many invitation emails sent. Wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const recipientEmail = sanitizeText(req.body?.recipientEmail, 200).toLowerCase();
    const inviteType = req.body?.inviteType === 'organization' ? 'organization' : 'household';
    const entityName = sanitizeText(req.body?.entityName, 160) || 'CarPing Shared Vehicles';
    const roleLabel = sanitizeText(req.body?.roleLabel, 80) || 'Member';
    const membershipId = sanitizeText(req.body?.membershipId, 160);

    if (!recipientEmail || !recipientEmail.includes('@')) {
      res.status(400).json({ error: 'Valid recipient email address is required.' });
      return;
    }

    const acceptUrlPath =
      inviteType === 'organization' ? '/organization/dashboard' : '/dashboard/family';

    try {
      const result = await EmailNotificationProvider.sendInvitation({
        recipientEmail,
        inviterName: user.name || user.email || 'A CarPing Owner',
        inviterEmail: user.email,
        inviteType,
        entityName,
        roleLabel,
        acceptUrlPath,
      });

      if (result.status === 'failed') {
        res.status(502).json({
          success: false,
          emailResult: result,
          error: result.detail,
        });
        return;
      }

      if (membershipId) {
        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: user.uid,
                action: 'INVITATION_EMAIL_DISPATCHED',
                entityType: inviteType,
                entityId: membershipId,
                details: {
                  recipientEmail,
                  status: result.status,
                  mode: result.mode,
                },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        ).catch(() => {});
      }

      res.json({
        success: result.status === 'delivered' || result.status === 'simulated',
        emailResult: result,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to send invitation email',
      });
    }
  });

  // ── Societies Directory Search, Bulk Import & Unlisted Society Requests ──

  const SOCIETIES_CACHE_TTL_MS = 120 * 1000;
  let cachedSocieties: Array<Record<string, unknown>> = [];
  let cachedSocietiesAt = 0;

  function invalidateSocietiesCache() {
    cachedSocieties = [];
    cachedSocietiesAt = 0;
  }

  async function loadAllSocietiesCached(idToken?: string): Promise<Array<Record<string, unknown>>> {
    const now = Date.now();
    if (cachedSocieties.length > 0 && now - cachedSocietiesAt < SOCIETIES_CACHE_TTL_MS) {
      return cachedSocieties;
    }
    const docs = await listCollectionByPath('societies', getAdminDb() ? undefined : idToken);
    cachedSocieties = docs;
    cachedSocietiesAt = now;
    return docs;
  }

  function makeServerSocietyId(name: string, pincode: string, area: string): string {
    const base = `${name}_${area}_${pincode}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
    const hash = crypto
      .createHash('sha1')
      .update(`${name.trim().toLowerCase()}|${area.trim().toLowerCase()}|${pincode.trim()}`)
      .digest('hex')
      .slice(0, 8);
    return `soc_${base || 'entry'}_${hash}`.slice(0, 120);
  }

  function buildServerSocietyWrite(
    seed: MasterSocietySeed,
    actorUid: string,
    source: 'import' | 'admin' | 'request_approved' = 'import'
  ): { societyId: string; data: Record<string, unknown> } {
    const name = sanitizeText(seed.name, 180);
    const area = sanitizeText(seed.area, 120);
    const city = sanitizeText(seed.city, 100) || 'Pune';
    const state = sanitizeText(seed.state, 80) || 'Maharashtra';
    const pincode = sanitizeText(seed.pincode, 16);
    const address =
      sanitizeText(seed.address, 320) ||
      [area, city, state, pincode].filter(Boolean).join(', ');
    const registrationNo = sanitizeText(seed.registrationNo, 80);
    const blocks = Array.isArray(seed.blocks)
      ? seed.blocks.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
      : [];
    const parkingZones = Array.isArray(seed.parkingZones)
      ? seed.parkingZones.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
      : [];
    const societyId = makeServerSocietyId(name, pincode, area);
    const searchText = [name, area, city, state, pincode, address, registrationNo]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .slice(0, 500);

    return {
      societyId,
      data: {
        societyId,
        name,
        area,
        city,
        state,
        pincode,
        address,
        type: seed.type || 'housing_society',
        registrationNo,
        blocks,
        parkingZones,
        status: 'active',
        source,
        searchText,
        createdBy: actorUid,
        createdAt: SERVER_TIMESTAMP_SENTINEL,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      },
    };
  }

  async function seedPuneMasterSocieties(params: {
    actorUid: string;
    idToken?: string;
    overwrite?: boolean;
  }): Promise<{ insertedCount: number; skippedExistingCount: number; totalDirectoryCount: number }> {
    const existing = await listCollectionByPath('societies', getAdminDb() ? undefined : params.idToken);
    const existingIds = new Set(existing.map((d) => String(d.societyId || '')));
    const writes: CommitWrite[] = [];

    for (const seed of PUNE_MASTER_SOCIETIES) {
      const built = buildServerSocietyWrite(seed, params.actorUid, 'import');
      if (!params.overwrite && existingIds.has(built.societyId)) {
        continue;
      }
      writes.push({
        docPath: `societies/${built.societyId}`,
        data: built.data,
      });
    }

    if (writes.length > 0) {
      await commitWrites(writes, params.idToken);
      invalidateSocietiesCache();
    }

    return {
      insertedCount: writes.length,
      skippedExistingCount: PUNE_MASTER_SOCIETIES.length - writes.length,
      totalDirectoryCount: existingIds.size + writes.length,
    };
  }

  let autoSeedAttempted = false;
  if (getAdminDb()) {
    autoSeedAttempted = true;
    void (async () => {
      try {
        const existing = await listCollectionByPath('societies');
        if (existing.length < 30) {
          const result = await seedPuneMasterSocieties({
            actorUid: 'system_pune_master_seed',
            overwrite: false,
          });
          console.log(
            `[CarPing] Seeded ${result.insertedCount} Pune master societies (total=${result.totalDirectoryCount}).`
          );
        }
      } catch (err) {
        console.warn(
          '[CarPing] Auto-seed Pune societies skipped:',
          err instanceof Error ? err.message : String(err)
        );
      }
    })();
  }
  void autoSeedAttempted;

  // Search societies across Name, Area, City, and Pincode
  router.get('/societies/search', requireAuth, async (req: AuthedRequest, res: Response) => {
    const idToken = req.idToken;
    const qName = sanitizeText(req.query.name, 120).toLowerCase();
    const qArea = sanitizeText(req.query.area, 120).toLowerCase();
    const qCity = sanitizeText(req.query.city, 100).toLowerCase();
    const qPin = sanitizeText(req.query.pincode, 20).toLowerCase();
    const qAll = sanitizeText(req.query.q, 140).toLowerCase();
    const limitParam = Math.min(Math.max(Number(req.query.limit || 20), 1), 50);

    try {
      const all = await loadAllSocietiesCached(idToken);
      const activeOnly = all.filter((s) => String(s.status || 'active') === 'active');

      if (!qName && !qArea && !qCity && !qPin && !qAll) {
        res.json({
          societies: activeOnly.slice(0, limitParam),
          totalCount: activeOnly.length,
        });
        return;
      }

      const scored: Array<{ doc: Record<string, unknown>; score: number }> = [];
      for (const s of activeOnly) {
        const name = String(s.name || '').toLowerCase();
        const area = String(s.area || '').toLowerCase();
        const city = String(s.city || '').toLowerCase();
        const pincode = String(s.pincode || '').toLowerCase();
        const address = String(s.address || '').toLowerCase();
        const searchText = String(s.searchText || `${name} ${area} ${city} ${pincode} ${address}`).toLowerCase();

        let matches = true;
        let score = 0;

        if (qName) {
          if (name.includes(qName) || searchText.includes(qName)) {
            score += name.startsWith(qName) ? 50 : name.includes(qName) ? 30 : 10;
          } else {
            matches = false;
          }
        }
        if (matches && qArea) {
          if (area.includes(qArea) || address.includes(qArea) || searchText.includes(qArea)) {
            score += area.startsWith(qArea) ? 35 : 20;
          } else {
            matches = false;
          }
        }
        if (matches && qCity) {
          if (city.includes(qCity) || searchText.includes(qCity)) {
            score += city.startsWith(qCity) ? 25 : 15;
          } else {
            matches = false;
          }
        }
        if (matches && qPin) {
          if (pincode.includes(qPin) || address.includes(qPin)) {
            score += pincode.startsWith(qPin) ? 45 : 20;
          } else {
            matches = false;
          }
        }
        if (matches && qAll) {
          if (searchText.includes(qAll)) {
            score += name.startsWith(qAll) ? 40 : 15;
          } else {
            matches = false;
          }
        }

        if (matches) {
          scored.push({ doc: s, score });
        }
      }

      scored.sort(
        (a, b) =>
          b.score - a.score ||
          String(a.doc.name || '').localeCompare(String(b.doc.name || ''))
      );

      res.json({
        societies: scored.slice(0, limitParam).map((x) => x.doc),
        totalCount: activeOnly.length,
        matchCount: scored.length,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to search societies directory',
      });
    }
  });

  // Admin: List all societies in directory
  router.get(
    '/admin/societies',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      try {
        const docs = await loadAllSocietiesCached(req.idToken);
        res.json({ societies: docs, totalCount: docs.length });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load societies directory',
        });
      }
    }
  );

  // Admin: Add single society manually
  router.post(
    '/admin/societies',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const name = sanitizeText(req.body?.name, 180);
      const area = sanitizeText(req.body?.area, 120);
      const city = sanitizeText(req.body?.city, 100) || 'Pune';
      const state = sanitizeText(req.body?.state, 80) || 'Maharashtra';
      const pincode = sanitizeText(req.body?.pincode, 16);
      const address = sanitizeText(req.body?.address, 320);
      const registrationNo = sanitizeText(req.body?.registrationNo, 80);
      const type = [
        'housing_society',
        'apartment_complex',
        'office',
        'parking_operator',
        'fleet_company',
      ].includes(String(req.body?.type))
        ? String(req.body?.type)
        : 'housing_society';
      const blocks = Array.isArray(req.body?.blocks)
        ? req.body.blocks.map((b: unknown) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
        : [];
      const parkingZones = Array.isArray(req.body?.parkingZones)
        ? req.body.parkingZones.map((b: unknown) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
        : [];

      if (!name || name.length < 2) {
        res.status(400).json({ error: 'Society name (min 2 chars) is required.' });
        return;
      }

      try {
        const societyId = makeServerSocietyId(name, pincode, area);
        const searchText = [name, area, city, state, pincode, address, registrationNo]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .slice(0, 500);
        const auditId = generateId('aud');

        const docData = {
          societyId,
          name,
          area,
          city,
          state,
          pincode,
          address: address || [area, city, state, pincode].filter(Boolean).join(', '),
          type,
          registrationNo,
          blocks,
          parkingZones,
          status: 'active',
          source: 'admin',
          searchText,
          createdBy: actor.uid,
          createdAt: SERVER_TIMESTAMP_SENTINEL,
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        };

        await commitWrites(
          [
            { docPath: `societies/${societyId}`, data: docData },
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: actor.uid,
                action: 'ADMIN_SOCIETY_ADDED',
                entityType: 'society',
                entityId: societyId,
                details: { name, area, city, pincode },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        );

        invalidateSocietiesCache();
        res.status(201).json({ success: true, societyId, society: docData });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to add society',
        });
      }
    }
  );

  // Admin: Bulk import parsed spreadsheet rows (.xls / .xlsx / .csv)
  router.post(
    '/admin/societies/bulk-import',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rawRows.length === 0) {
        res.status(400).json({ error: 'No society rows provided for import.' });
        return;
      }
      if (rawRows.length > 2500) {
        res.status(400).json({ error: 'Upload chunks cannot exceed 2500 rows per request.' });
        return;
      }

      try {
        const writes: CommitWrite[] = [];
        const seenIds = new Set<string>();
        const allowedTypes = new Set([
          'housing_society',
          'apartment_complex',
          'office',
          'parking_operator',
          'fleet_company',
        ]);

        for (const r of rawRows) {
          if (!r || typeof r !== 'object') continue;
          const row = r as Record<string, unknown>;
          const name = sanitizeText(row.name, 180);
          if (!name || name.length < 2) continue;

          const area = sanitizeText(row.area, 120);
          const city = sanitizeText(row.city, 100) || 'Pune';
          const state = sanitizeText(row.state, 80) || 'Maharashtra';
          const pincode = sanitizeText(row.pincode, 16);
          const address =
            sanitizeText(row.address, 320) ||
            [area, city, state, pincode].filter(Boolean).join(', ');
          const registrationNo = sanitizeText(row.registrationNo, 80);
          const rawType = String(row.type || 'housing_society');
          const type = allowedTypes.has(rawType) ? rawType : 'housing_society';
          const blocks = Array.isArray(row.blocks)
            ? row.blocks.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
            : [];
          const parkingZones = Array.isArray(row.parkingZones)
            ? row.parkingZones.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
            : [];

          const societyId = makeServerSocietyId(name, pincode, area);
          if (seenIds.has(societyId)) continue;
          seenIds.add(societyId);

          const searchText = [name, area, city, state, pincode, address, registrationNo]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .slice(0, 500);

          writes.push({
            docPath: `societies/${societyId}`,
            data: {
              societyId,
              name,
              area,
              city,
              state,
              pincode,
              address,
              type,
              registrationNo,
              blocks,
              parkingZones,
              status: 'active',
              source: 'import',
              searchText,
              createdBy: actor.uid,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        if (writes.length === 0) {
          res.status(400).json({ error: 'No valid society rows found in uploaded batch.' });
          return;
        }

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: actor.uid,
            action: 'ADMIN_SOCIETIES_BULK_IMPORTED',
            entityType: 'societyBatch',
            entityId: auditId,
            details: { importedCount: writes.length },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);
        invalidateSocietiesCache();

        res.status(201).json({
          success: true,
          importedCount: writes.length - 1,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Bulk society import failed',
        });
      }
    }
  );

  // Admin: Update / Edit an existing society master record
  const handleUpdateSociety = async (req: AuthedRequest, res: Response) => {
    const actor = req.user!;
    const idToken = req.idToken!;
    const societyId = sanitizeText(req.params.societyId, 128);
    if (!societyId) {
      res.status(400).json({ error: 'Valid societyId is required.' });
      return;
    }

    try {
      const existing = await getDocByPath(
        `societies/${societyId}`,
        getAdminDb() ? undefined : idToken
      );
      if (!existing) {
        res.status(404).json({ error: 'Society record not found in directory.' });
        return;
      }

      const name = sanitizeText(req.body?.name ?? existing.name, 180);
      if (!name || name.length < 2) {
        res.status(400).json({ error: 'Society name (min 2 chars) is required.' });
        return;
      }
      const area = sanitizeText(req.body?.area ?? existing.area, 120);
      const city = sanitizeText(req.body?.city ?? existing.city, 100) || 'Pune';
      const state = sanitizeText(req.body?.state ?? existing.state, 80) || 'Maharashtra';
      const pincode = sanitizeText(req.body?.pincode ?? existing.pincode, 16);
      const address =
        sanitizeText(req.body?.address ?? existing.address, 320) ||
        [area, city, state, pincode].filter(Boolean).join(', ');
      const registrationNo = sanitizeText(
        req.body?.registrationNo ?? existing.registrationNo,
        80
      );
      const allowedTypes = [
        'housing_society',
        'apartment_complex',
        'office',
        'parking_operator',
        'fleet_company',
      ];
      const rawType = String(req.body?.type ?? existing.type ?? 'housing_society');
      const type = allowedTypes.includes(rawType) ? rawType : 'housing_society';
      const blocks = Array.isArray(req.body?.blocks)
        ? req.body.blocks.map((b: unknown) => sanitizeText(b, 40)).filter(Boolean).slice(0, 50)
        : Array.isArray(existing.blocks)
          ? existing.blocks
          : [];
      const parkingZones = Array.isArray(req.body?.parkingZones)
        ? req.body.parkingZones
            .map((b: unknown) => sanitizeText(b, 40))
            .filter(Boolean)
            .slice(0, 50)
        : Array.isArray(existing.parkingZones)
          ? existing.parkingZones
          : [];
      const status =
        req.body?.status === 'inactive' || req.body?.status === 'active'
          ? req.body.status
          : String(existing.status || 'active') === 'inactive'
            ? 'inactive'
            : 'active';

      const searchText = [name, area, city, state, pincode, address, registrationNo]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .slice(0, 500);

      const updatePatch: Record<string, unknown> = {
        name,
        area,
        city,
        state,
        pincode,
        address,
        type,
        registrationNo,
        blocks,
        parkingZones,
        status,
        searchText,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      };
      const societyResponse: Record<string, unknown> = {
        ...existing,
        societyId: String(existing.societyId || societyId),
        ...updatePatch,
      };

      const auditId = generateId('aud');
      await commitWrites(
        [
          {
            docPath: `societies/${societyId}`,
            data: updatePatch,
            mergeFields: [
              'name',
              'area',
              'city',
              'state',
              'pincode',
              'address',
              'type',
              'registrationNo',
              'blocks',
              'parkingZones',
              'status',
              'searchText',
              'updatedAt',
            ],
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: actor.uid,
              action: 'ADMIN_SOCIETY_UPDATED',
              entityType: 'society',
              entityId: societyId,
              details: { name, area, city, pincode, status },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      invalidateSocietiesCache();
      res.json({ success: true, societyId, society: societyResponse });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update society',
      });
    }
  };

  router.patch('/admin/societies/:societyId', requireAuth, requireAdmin, handleUpdateSociety);
  router.put('/admin/societies/:societyId', requireAuth, requireAdmin, handleUpdateSociety);

  // Admin: Pune pincode catalog with live directory counts
  router.get(
    '/admin/societies/pincodes',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      try {
        const docs = await loadAllSocietiesCached(req.idToken);
        const countsByPin = new Map<string, number>();
        for (const d of docs) {
          const pin = String(d.pincode || '').trim();
          if (pin) {
            countsByPin.set(pin, (countsByPin.get(pin) || 0) + 1);
          }
        }
        const pincodes = PUNE_PINCODE_CATALOG.map((meta) => ({
          ...meta,
          directoryCount: countsByPin.get(meta.pincode) || 0,
        }));
        res.json({
          pincodes,
          totalDirectoryCount: docs.length,
          masterCatalogCount: PUNE_MASTER_SOCIETIES.length,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to load pincode catalog',
        });
      }
    }
  );

  // Admin: Seed / Sync Pune, Maharashtra Master Societies Dataset
  router.post(
    '/admin/societies/seed-pune',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const overwrite = req.body?.overwrite === true;
      try {
        const result = await seedPuneMasterSocieties({
          actorUid: actor.uid,
          idToken: req.idToken,
          overwrite,
        });
        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: actor.uid,
                action: 'ADMIN_PUNE_MASTER_SEEDED',
                entityType: 'societyBatch',
                entityId: auditId,
                details: result,
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          req.idToken
        );
        res.json({ success: true, ...result });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to seed Pune master societies',
        });
      }
    }
  );

  // Admin: Fetch & sync societies for specific Pune pincode(s) (with optional registry counts)
  router.post(
    '/admin/societies/fetch-pincode',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken;
      const save = req.body?.save !== false;
      const rawItems = Array.isArray(req.body?.pincodes)
        ? req.body.pincodes
        : req.body?.pincode
          ? [{ pincode: req.body.pincode, expectedCount: req.body.expectedCount }]
          : [];

      const requests: Array<{ pincode: string; expectedCount?: number }> = [];
      const seenPins = new Set<string>();
      for (const item of rawItems) {
        const rawPin =
          typeof item === 'string'
            ? item
            : typeof item === 'object' && item
              ? String((item as Record<string, unknown>).pincode || '')
              : '';
        const cleanPin = rawPin.replace(/\D/g, '').slice(0, 6);
        if (!cleanPin || cleanPin.length !== 6 || seenPins.has(cleanPin)) continue;
        seenPins.add(cleanPin);
        const expected =
          typeof item === 'object' && item && (item as Record<string, unknown>).expectedCount
            ? Number((item as Record<string, unknown>).expectedCount)
            : undefined;
        requests.push({
          pincode: cleanPin,
          expectedCount: Number.isFinite(expected) && expected! > 0 ? expected : undefined,
        });
      }

      if (requests.length === 0) {
        res.status(400).json({ error: 'Provide at least one valid 6-digit Pune pincode.' });
        return;
      }
      if (requests.length > 25) {
        res.status(400).json({ error: 'You can fetch up to 25 pincodes per batch.' });
        return;
      }

      try {
        const existingDocs = await loadAllSocietiesCached(idToken);
        const existingIds = new Set(existingDocs.map((d) => String(d.societyId || '')));
        const writes: CommitWrite[] = [];
        const summaries: Array<{
          pincode: string;
          localities: string[];
          city: string;
          expectedCount?: number;
          approxRegisteredCount?: number;
          directoryCount: number;
          newlyImportedCount: number;
          fetchedSampleNames: string[];
        }> = [];

        for (const reqItem of requests) {
          const postMeta = await lookupIndiaPostPincode(reqItem.pincode);
          const catalogMeta = PUNE_PINCODE_CATALOG.find((p) => p.pincode === reqItem.pincode);

          // Gather matching verified entries from local master catalog + live OSM Nominatim
          const masterMatches = PUNE_MASTER_SOCIETIES.filter((s) => s.pincode === reqItem.pincode);
          const osmMatches = await fetchNominatimSocietiesForPincode(
            reqItem.pincode,
            postMeta.localities,
            postMeta.city
          );

          const merged = new Map<string, MasterSocietySeed>();
          for (const m of [...masterMatches, ...osmMatches]) {
            const k = `${m.name.toLowerCase().trim()}|${m.pincode}`;
            if (!merged.has(k)) merged.set(k, m);
          }

          let newlyImportedCount = 0;
          for (const seed of merged.values()) {
            const built = buildServerSocietyWrite(seed, actor.uid, 'import');
            if (!existingIds.has(built.societyId)) {
              existingIds.add(built.societyId);
              if (save) {
                writes.push({ docPath: `societies/${built.societyId}`, data: built.data });
                newlyImportedCount++;
              }
            }
          }

          const existingForPin = existingDocs.filter(
            (d) => String(d.pincode || '').trim() === reqItem.pincode
          ).length;

          summaries.push({
            pincode: reqItem.pincode,
            localities: postMeta.localities,
            city: postMeta.city,
            expectedCount: reqItem.expectedCount,
            approxRegisteredCount: catalogMeta?.approxRegisteredCount,
            directoryCount: existingForPin + newlyImportedCount,
            newlyImportedCount,
            fetchedSampleNames: Array.from(merged.values())
              .slice(0, 8)
              .map((s) => s.name),
          });
        }

        if (save && writes.length > 0) {
          const auditId = generateId('aud');
          writes.push({
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: actor.uid,
              action: 'ADMIN_SOCIETIES_PINCODE_FETCH',
              entityType: 'societyBatch',
              entityId: auditId,
              details: {
                pincodes: requests.map((r) => r.pincode),
                newlyImportedCount: writes.length,
              },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          });
          await commitWrites(writes, idToken);
          invalidateSocietiesCache();
        }

        res.json({
          success: true,
          totalNewlyImported: writes.length > 0 ? writes.length - 1 : 0,
          summaries,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to fetch societies by pincode',
        });
      }
    }
  );

  // Admin: Delete a society entry
  router.delete(
    '/admin/societies/:societyId',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const societyId = sanitizeText(req.params.societyId, 128);
      if (!societyId) {
        res.status(400).json({ error: 'Valid societyId is required.' });
        return;
      }
      try {
        await deleteDocByPath(`societies/${societyId}`, req.idToken);
        invalidateSocietiesCache();
        res.json({ success: true, societyId });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to delete society',
        });
      }
    }
  );

  // Authenticated User: Submit unlisted society addition request to Administrator
  router.post('/societies/request', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Please verify your email before requesting a new society.' });
      return;
    }

    const flags = await readFlags(res, idToken);
    if (!flags) return;
    if (!flags.societyDirectoryAutocomplete) {
      res.status(403).json({
        error: 'Society directory requests are currently disabled by the administrator.',
      });
      return;
    }

    const rate = checkRateLimit(`society_req:${user.uid}`, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many requests submitted. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const societyName = sanitizeText(req.body?.societyName, 180);
    const area = sanitizeText(req.body?.area, 120);
    const city = sanitizeText(req.body?.city, 100) || 'Pune';
    const state = sanitizeText(req.body?.state, 80) || 'Maharashtra';
    const pincode = sanitizeText(req.body?.pincode, 16);
    const address = sanitizeText(req.body?.address, 320);
    const registrationNo = sanitizeText(req.body?.registrationNo, 80);
    const notes = sanitizeText(req.body?.notes, 600);
    const organizationType = [
      'housing_society',
      'apartment_complex',
      'office',
      'parking_operator',
      'fleet_company',
    ].includes(String(req.body?.organizationType))
      ? String(req.body?.organizationType)
      : 'housing_society';

    if (!societyName || societyName.length < 2) {
      res.status(400).json({ error: 'Society or organization name is required.' });
      return;
    }

    try {
      const requestId = generateId('socreq');
      const reqDoc = {
        requestId,
        requestedByUid: user.uid,
        requestedByEmail: user.email,
        requestedByName: user.name || '',
        societyName,
        area,
        city,
        state,
        pincode,
        address,
        organizationType,
        registrationNo,
        notes,
        status: 'pending',
        createdAt: SERVER_TIMESTAMP_SENTINEL,
        updatedAt: SERVER_TIMESTAMP_SENTINEL,
      };

      await commitWrites([{ docPath: `societyRequests/${requestId}`, data: reqDoc }], idToken);

      const emailResult = await EmailNotificationProvider.sendSocietyRequestNotification({
        adminEmail: BOOTSTRAPPED_ADMIN_EMAIL,
        requesterEmail: user.email,
        requesterName: user.name,
        societyName,
        area,
        city,
        state,
        pincode,
        address,
        organizationType,
        notes,
        requestId,
      });

      res.status(201).json({
        success: true,
        requestId,
        emailResult,
        message: 'Society addition request sent to Administrator for verification.',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit society addition request',
      });
    }
  });

  // Admin: Verify & Approve or Reject a Society Addition Request
  router.post(
    '/admin/society-requests/:requestId/review',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const requestId = sanitizeText(req.params.requestId, 128);
      const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
      const adminNotes = sanitizeText(req.body?.adminNotes, 500);

      if (!requestId) {
        res.status(400).json({ error: 'Valid requestId is required.' });
        return;
      }

      try {
        const existingReq = await getDocByPath(`societyRequests/${requestId}`, idToken);
        if (!existingReq) {
          res.status(404).json({ error: 'Society request not found.' });
          return;
        }

        const edited = (req.body?.editedSociety || {}) as Record<string, unknown>;
        const name = sanitizeText(edited.name ?? existingReq.societyName, 180);
        const area = sanitizeText(edited.area ?? existingReq.area, 120);
        const city = sanitizeText(edited.city ?? existingReq.city, 100) || 'Pune';
        const state = sanitizeText(edited.state ?? existingReq.state, 80) || 'Maharashtra';
        const pincode = sanitizeText(edited.pincode ?? existingReq.pincode, 16);
        const address =
          sanitizeText(edited.address ?? existingReq.address, 320) ||
          [area, city, state, pincode].filter(Boolean).join(', ');
        const registrationNo = sanitizeText(
          edited.registrationNo ?? existingReq.registrationNo,
          80
        );
        const type = [
          'housing_society',
          'apartment_complex',
          'office',
          'parking_operator',
          'fleet_company',
        ].includes(String(edited.type ?? existingReq.organizationType))
          ? String(edited.type ?? existingReq.organizationType)
          : 'housing_society';

        const writes: CommitWrite[] = [];
        let approvedSocietyId = '';

        if (decision === 'approved') {
          approvedSocietyId = makeServerSocietyId(name, pincode, area);
          const searchText = [name, area, city, state, pincode, address, registrationNo]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .slice(0, 500);

          writes.push({
            docPath: `societies/${approvedSocietyId}`,
            data: {
              societyId: approvedSocietyId,
              name,
              area,
              city,
              state,
              pincode,
              address,
              type,
              registrationNo,
              blocks: [],
              status: 'active',
              source: 'request_approved',
              searchText,
              createdBy: actor.uid,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        writes.push({
          docPath: `societyRequests/${requestId}`,
          data: {
            status: decision,
            adminNotes,
            reviewedBy: actor.uid,
            reviewedAt: SERVER_TIMESTAMP_SENTINEL,
            ...(approvedSocietyId ? { approvedSocietyId } : {}),
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: [
            'status',
            'adminNotes',
            'reviewedBy',
            'reviewedAt',
            ...(approvedSocietyId ? ['approvedSocietyId'] : []),
            'updatedAt',
          ],
        });

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: actor.uid,
            action:
              decision === 'approved' ? 'SOCIETY_REQUEST_APPROVED' : 'SOCIETY_REQUEST_REJECTED',
            entityType: 'societyRequest',
            entityId: requestId,
            details: {
              societyName: name,
              approvedSocietyId: approvedSocietyId || null,
            },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);
        if (decision === 'approved') {
          invalidateSocietiesCache();
        }

        res.json({
          success: true,
          requestId,
          decision,
          approvedSocietyId: approvedSocietyId || undefined,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to review society request',
        });
      }
    }
  );

  return router;
}
