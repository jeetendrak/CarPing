import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express, { type Request } from 'express';
import { after, before, test } from 'node:test';
import { createActivationPinCredentialHash, hashActivationPin } from '../services/securityService.ts';

const TEST_PROJECT_ID = 'demo-carping-phase2';
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMULATOR_HOST)) {
  throw new Error(
    'Firestore integration tests must be launched by Firebase Emulator with a local FIRESTORE_EMULATOR_HOST.'
  );
}
process.env.NODE_ENV = 'test';
process.env.GCLOUD_PROJECT = TEST_PROJECT_ID;

const { getAdminDb, getAdminAuth, firebaseConfig } = await import('../configuration/firebaseConfig.ts');
if (firebaseConfig.projectId !== TEST_PROJECT_ID) {
  throw new Error(`Unsafe test project ID: ${firebaseConfig.projectId}`);
}
const db = getAdminDb() as NonNullable<ReturnType<typeof getAdminDb>>;
const adminAuth = getAdminAuth();
if (!adminAuth) {
  throw new Error('Firebase Admin Auth did not connect to the Auth Emulator.');
}
// Keep the non-null type stable when this client is referenced inside async helpers.
const requiredAdminAuth = adminAuth as NonNullable<typeof adminAuth>;
if (!db) {
  throw new Error('Firebase Admin Firestore did not connect to the emulator. REST fallback is forbidden in this test.');
}
const { createApiRouter } = await import('./routes.ts');
const { sendMockMessage } = await import('../services/notificationService.ts');
const { attachProviderId } = await import('../repositories/notificationRepository.ts');
const {
  applyProviderStatus,
  notificationCallbackEventId,
  notificationIdFor,
  notificationProviderMapId,
} = await import('../repositories/notificationRepository.ts');
const { exotelCallbackEventIdentity, verifyMetaWebhookSignature } = await import('../providers/notificationAdapters.ts');
const {
  FeatureFlagsUnavailableError,
  invalidateFeatureFlagsCache,
} = await import('../services/platformConfig.ts');

const mockedExternalJson = new Map<string, unknown>();
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
  if (mockedExternalJson.has(url)) {
    return new Response(JSON.stringify(mockedExternalJson.get(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  if (baseUrl) {
    const localTestOrigin = new URL(baseUrl).origin;
    if (url.startsWith(`${localTestOrigin}/`)) {
      return originalFetch(input, init);
    }
  }

  throw new Error(
    `Blocked unexpected outbound fetch in Firestore integration test: ${url}`
  );
};

function createIdToken(uid: string): string {
  // Firebase Auth Emulator accepts emulator-only unsigned ID tokens.
  // The Admin SDK rejects fabricated RS256 tokens while emulator mode is enabled.
  const now = Math.floor(Date.now() / 1000);
  const email = `${uid}@carping-emulator.test`;
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    sub: uid,
    user_id: uid,
    iat: now,
    auth_time: now,
    exp: now + 3600,
    email,
    email_verified: true,
    firebase: { sign_in_provider: 'custom', identities: { email: [email] } },
  })).toString('base64url');
  return `${header}.${payload}.`;
}

async function ensureAuthEmulatorUser(uid: string, email: string): Promise<void> {
  try {
    await requiredAdminAuth.getUser(uid);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'auth/user-not-found') throw error;
    await requiredAdminAuth.createUser({ uid, email, emailVerified: true });
  }
}

const WEBHOOK_SECRET = 'local-emulator-only-razorpay-webhook-secret';
const CREDENTIAL_VERSION_ID = 'razorpay-emulator-version-v1';
const SECRET_KEY_SENTINEL = 'local-emulator-only-secret-must-not-leak';
const CASHFREE_WEBHOOK_SECRET = 'local-emulator-only-cashfree-webhook-secret';
const CASHFREE_CREDENTIAL_VERSION_ID = 'cashfree-emulator-version-v1';
const EASEBUZZ_KEY = 'local-emulator-easebuzz-key';
const EASEBUZZ_SALT = 'local-emulator-only-easebuzz-salt';
let server: Server | undefined;
let baseUrl = '';
let previousSmtpUrl: string | undefined;

before(async () => {
  // This integration suite must never use the host's configured SMTP transport.
  previousSmtpUrl = process.env.EMAIL_SMTP_URL;
  process.env.EMAIL_SMTP_URL = '';
  // Auth Emulator tokens are only valid for users that exist in the Auth Emulator.
  // Seed all API-test identities there before the first authenticated request.
  await Promise.all([
    ensureAuthEmulatorUser('emulator-customer', 'emulator-customer@carping-emulator.test'),
    ensureAuthEmulatorUser('emulator-ordinary-admin', 'emulator-ordinary-admin@carping-emulator.test'),
    ensureAuthEmulatorUser('emulator-super-admin', 'emulator-super-admin@carping-emulator.test'),
  ]);

  await db.doc('admins/emulator-ordinary-admin').set({
    userId: 'emulator-ordinary-admin', role: 'admin', email: 'ordinary@carping-emulator.test',
  });
  await db.doc('admins/emulator-super-admin').set({
    userId: 'emulator-super-admin', role: 'super_admin', email: 'super@carping-emulator.test',
  });

  await db.doc('serverSecrets/payment_gateways').set({
    activeGatewayId: 'razorpay',
    gateways: {
      razorpay: {
        gatewayId: 'razorpay', enabled: true, mode: 'sandbox',
        primaryId: 'rzp_test_emulator_key', secretKey: SECRET_KEY_SENTINEL,
        webhookSecret: WEBHOOK_SECRET, credentialOverride: 'configured',
        credentialVersionId: CREDENTIAL_VERSION_ID,
        secondaryName: 'CarPing Emulator', merchantCode: '5999',
      },
      cashfree: {
        gatewayId: 'cashfree', enabled: true, mode: 'sandbox',
        primaryId: 'cf_emulator_app', secretKey: CASHFREE_WEBHOOK_SECRET,
        webhookSecret: CASHFREE_WEBHOOK_SECRET, credentialOverride: 'configured',
        credentialVersionId: CASHFREE_CREDENTIAL_VERSION_ID,
        secondaryName: 'CarPing Emulator', merchantCode: '5999',
      },
      easebuzz: {
        gatewayId: 'easebuzz', enabled: true, mode: 'sandbox',
        primaryId: EASEBUZZ_KEY, secretKey: EASEBUZZ_SALT,
        credentialOverride: 'configured', secondaryName: 'CarPing Emulator',
      },
    },
    credentialVersions: {
      razorpay: {
        [CREDENTIAL_VERSION_ID]: {
          gatewayId: 'razorpay', enabled: true, mode: 'sandbox',
          primaryId: 'rzp_test_emulator_key', secretKey: SECRET_KEY_SENTINEL,
          webhookSecret: WEBHOOK_SECRET, secondaryName: 'CarPing Emulator',
          merchantCode: '5999',
        },
      },
      cashfree: {
        [CASHFREE_CREDENTIAL_VERSION_ID]: {
          gatewayId: 'cashfree', enabled: true, mode: 'sandbox',
          primaryId: 'cf_emulator_app', secretKey: CASHFREE_WEBHOOK_SECRET,
          webhookSecret: CASHFREE_WEBHOOK_SECRET, secondaryName: 'CarPing Emulator',
          merchantCode: '5999',
        },
      },
      easebuzz: {},
    },
  }, { merge: true });
  await db.doc('applicationSettings/payment_gateways').set({
    activeGatewayId: 'razorpay',
    gateways: {
      razorpay: { enabled: true, mode: 'sandbox', publicConfig: { keyId: 'rzp_test_emulator_key' } },
      cashfree: { enabled: true, mode: 'sandbox', publicConfig: { appId: 'cf_emulator_app' } },
      easebuzz: { enabled: true, mode: 'sandbox', publicConfig: { keyId: EASEBUZZ_KEY } },
    },
  }, { merge: true });

  const app = express();
  app.use(express.json({
    verify: (req, _res, buffer) => {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
  }));
  app.use((req, _res, next) => {
    if (req.headers['x-test-drop-raw-body'] === '1') {
      delete (req as Request & { rawBody?: Buffer }).rawBody;
    }
    next();
  });
  app.use('/api', createApiRouter());
  app.use('/api-feature-flags-unavailable', createApiRouter({
    featureFlagsReader: async () => { throw new FeatureFlagsUnavailableError(); },
  }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind integration test HTTP server.');
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
  }
  globalThis.fetch = originalFetch;
  if (previousSmtpUrl === undefined) delete process.env.EMAIL_SMTP_URL;
  else process.env.EMAIL_SMTP_URL = previousSmtpUrl;
});

test('Firestore integration harness blocks unexpected outbound fetch requests', async () => {
  await assert.rejects(
    () => fetch('https://blocked-egress.invalid/test'),
    /Blocked unexpected outbound fetch in Firestore integration test/
  );
});
test('HTTP public payment gateway discovery never advertises fake development checkout', async () => {
  const response = await fetch(`${baseUrl}/payments/gateways`);
  assert.equal(response.status, 200);
  const body = await response.json() as { devTestCheckoutAvailable?: boolean };
  assert.equal(body.devTestCheckoutAvailable, false);
});

test('HTTP health reports Firestore availability with a matching status code and body', async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  const body = await response.json() as {
    status?: string;
    firebase?: { firestoreConnected?: boolean };
  };
  assert.equal(body.status, 'ok');
  assert.equal(body.firebase?.firestoreConnected, true);
});

test('HTTP anonymous conversation endpoints enforce the server feature flag', async () => {
  const suffix = cryptoRandomSuffix();
  const secureToken = createHash('sha256').update(`visitor-chat:${suffix}:${cryptoRandomSuffix()}`).digest('hex').slice(0, 48);
  const tokenHash = createHash('sha256').update(secureToken).digest('hex');
  const messagesPath = `publicConversations/${tokenHash}/messages`;
  const conversationId = `conv_${suffix}`;
  const alertId = `alert_${suffix}`;
  const tagId = `tag_${suffix}`;
  const publicTokenHash = createHash('sha256').update(`public-${suffix}`).digest('hex');
  const settingsRef = db.doc('applicationSettings/feature_flags');

  await db.doc(`publicConversations/${tokenHash}`).set({
    conversationId,
    alertId,
    status: 'waiting_for_owner',
  });
  await db.doc(`conversations/${conversationId}`).set({
    conversationId,
    alertId,
    tagId,
    ownerId: 'emulator-customer',
    visitorTokenHash: tokenHash,
    status: 'waiting_for_owner',
    messageSequence: 1,
  });
  await db.doc(`alerts/${alertId}`).set({ alertId, tagId });
  await db.doc(`qrTags/${tagId}`).set({ tagId, publicTokenHash });
  await db.doc(`publicTagIndex/${publicTokenHash}`).set({
    tagId, publicTokenHash, allowAnonymousMessages: true,
  });
  await db.doc(`${messagesPath}/seeded`).set({
    messageId: 'seeded',
    conversationId,
    senderType: 'visitor',
    message: 'Existing message',
    createdAt: new Date(),
  });

  try {
    await settingsRef.set({ flags: { anonymousChat: false } });
    invalidateFeatureFlagsCache();

    const disabledRead = await fetch(`${baseUrl}/conversation/${secureToken}`);
    assert.equal(disabledRead.status, 403);
    assert.match(await disabledRead.text(), /Anonymous chat is disabled/);

    const disabledSend = await fetch(`${baseUrl}/conversation/${secureToken}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'This must not be saved.' }),
    });
    assert.equal(disabledSend.status, 403);
    assert.match(await disabledSend.text(), /Anonymous chat is disabled/);
    assert.equal((await db.collection(messagesPath).get()).size, 1);

    await settingsRef.set({ flags: { anonymousChat: true } });
    invalidateFeatureFlagsCache();

    const enabledRead = await fetch(`${baseUrl}/conversation/${secureToken}`);
    assert.equal(enabledRead.status, 200);
    const readBody = await enabledRead.json() as { messages?: unknown[] };
    assert.equal(readBody.messages?.length, 1);

    const enabledSend = await fetch(`${baseUrl}/conversation/${secureToken}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: 'This message is allowed.',
        idempotencyKey: createHash('sha256')
          .update(`visitor-send:${secureToken}:${cryptoRandomSuffix()}`)
          .digest('hex'),
      }),
    });
    assert.equal(enabledSend.status, 201);
    assert.equal((await db.collection(messagesPath).get()).size, 1);
    assert.equal((await db.collection(`conversations/${conversationId}/messages`).get()).size, 1);
    const updatedHistory = await fetch(`${baseUrl}/conversation/${secureToken}`);
    assert.equal(updatedHistory.status, 200);
    assert.ok((((await updatedHistory.json()) as { messages?: unknown[] }).messages?.length ?? 0) >= 1);

    await db.doc(`publicTagIndex/${publicTokenHash}`).set({ allowAnonymousMessages: false }, { merge: true });
    const tagDisabledRead = await fetch(`${baseUrl}/conversation/${secureToken}`);
    assert.equal(tagDisabledRead.status, 403);
    assert.match(await tagDisabledRead.text(), /Anonymous chat is disabled/);
    const tagDisabledSend = await fetch(`${baseUrl}/conversation/${secureToken}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Per-tag disabled messages must not be saved.' }),
    });
    assert.equal(tagDisabledSend.status, 403);
    assert.equal((await db.collection(messagesPath).get()).size, 1);
    assert.equal((await db.collection(`conversations/${conversationId}/messages`).get()).size, 1);
  } finally {
    await settingsRef.set({ flags: { anonymousChat: true } });
    invalidateFeatureFlagsCache();
  }
});

test('HTTP anonymous conversation endpoints fail closed when feature flags are unavailable', async () => {
  const isolatedBase = baseUrl.replace(/\/api$/, '/api-feature-flags-unavailable');
  const secureToken = `visitor-chat-unavailable-${cryptoRandomSuffix()}-${cryptoRandomSuffix()}`;
  const read = await fetch(`${isolatedBase}/conversation/${secureToken}`);
  assert.equal(read.status, 503, await read.text());

  const send = await fetch(`${isolatedBase}/conversation/${secureToken}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Must not be saved when config is unavailable.' }),
  });
  assert.equal(send.status, 503, await send.text());
});

async function createAlertSubmissionFixture(options: {
  anonymousChat: boolean;
  allowAnonymousMessages?: boolean;
  emergencyAlerts: boolean;
  ownerEmail?: string;
  whatsappAlerts?: boolean;
  smsAlerts?: boolean;
}) {
  const suffix = cryptoRandomSuffix();
  const tagId = `tag_alert_chat_${suffix}`;
  const publicToken = `public-alert-chat-${suffix}`;
  const publicTokenHash = createHash('sha256').update(publicToken).digest('hex');
  await Promise.all([
    db.doc(`qrTags/${tagId}`).set({ tagId, publicTokenHash, status: 'active' }),
    db.doc(`publicTagIndex/${publicTokenHash}`).set({
      tagId,
      publicTokenHash,
      status: 'active',
      allowAnonymousMessages: options.allowAnonymousMessages !== false,
      brand: 'Emulator',
      model: 'Alert Test',
    }),
    db.doc(`tagRouting/${tagId}`).set({
      tagId,
      ownerId: 'emulator-customer',
      vehicleId: `vehicle_alert_chat_${suffix}`,
      status: 'active',
    }),
    db.doc('applicationSettings/feature_flags').set({
      flags: {
        anonymousChat: options.anonymousChat,
        emergencyAlerts: options.emergencyAlerts,
      },
    }, { merge: true }),
  ]);
  await db.doc('privateProfiles/emulator-customer').set({
    ...(options.ownerEmail ? { email: options.ownerEmail } : {}),
    phone: '+919123456789',
    whatsappNumber: '+919123456789',
    preferences: {
      whatsappAlerts: options.whatsappAlerts === true,
      smsAlerts: options.smsAlerts === true,
      emailAlerts: Boolean(options.ownerEmail),
    },
  }, { merge: true });
  invalidateFeatureFlagsCache();
  return { tagId, publicToken, publicTokenHash };
}

async function withMockNotificationConfig<T>(run: () => Promise<T>): Promise<T> {
  const names = [
    'CARPING_NOTIFICATION_MODE',
    'META_WHATSAPP_PHONE_NUMBER_ID',
    'META_WHATSAPP_API_VERSION',
    'META_WHATSAPP_ACCESS_TOKEN',
    'META_WHATSAPP_ALERT_TEMPLATE',
    'MSG91_AUTH_KEY',
    'MSG91_SENDER_ID',
    'MSG91_SMS_TEMPLATE_ID',
    'MSG91_DLT_TEMPLATE_ID',
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    CARPING_NOTIFICATION_MODE: 'mock',
    META_WHATSAPP_PHONE_NUMBER_ID: 'test_phone_number',
    META_WHATSAPP_API_VERSION: 'v22.0',
    META_WHATSAPP_ACCESS_TOKEN: '',
    META_WHATSAPP_ALERT_TEMPLATE: 'carping_alert_test',
    MSG91_AUTH_KEY: '',
    MSG91_SENDER_ID: 'CARPING',
    MSG91_SMS_TEMPLATE_ID: 'template_test_123',
    MSG91_DLT_TEMPLATE_ID: '123456789012',
  });
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function postPublicAlert(publicToken: string, urgency = 'medium') {
  return fetch(`${baseUrl}/scan/${encodeURIComponent(publicToken)}/alert`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      issueCategory: urgency === 'emergency' ? 'Emergency access blocked' : 'Vehicle issue',
      urgency,
      message: 'Alert integration test',
      idempotencyKey: createHash('sha256')
        .update(`alert-submit:${publicToken}:${cryptoRandomSuffix()}`)
        .digest('hex'),
    }),
  });
}

test('HTTP alert submission preserves emergency alerts when anonymous chat is disabled and creates no conversation', async () => {
  const fixture = await createAlertSubmissionFixture({ anonymousChat: false, emergencyAlerts: true });
  const response = await postPublicAlert(fixture.publicToken, 'emergency');
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as {
    alertId: string;
    urgency: string;
    conversationToken?: string;
    conversationError?: string;
  };
  assert.equal(body.urgency, 'emergency');
  assert.equal(body.conversationToken, undefined);
  assert.equal(body.conversationError, 'Anonymous chat is disabled.');
  const alert = (await db.doc(`alerts/${body.alertId}`).get()).data();
  assert.equal(alert?.urgency, 'emergency');
  assert.equal(alert?.conversationId, undefined);
  assert.equal((await db.collection('conversations').where('alertId', '==', body.alertId).get()).size, 0);
  assert.equal((await db.collection('publicConversations').where('alertId', '==', body.alertId).get()).size, 0);
  assert.equal((await db.collection('notifications').where('alertId', '==', body.alertId).get()).size, 0);
});

test('HTTP alert dispatch uses one preference-aware path and creates one notification per enabled channel', async () => {
  await withMockNotificationConfig(async () => {
    const fixture = await createAlertSubmissionFixture({
      anonymousChat: true,
      emergencyAlerts: true,
      whatsappAlerts: true,
      smsAlerts: true,
    });
    const response = await postPublicAlert(fixture.publicToken);
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json() as {
      alertId: string;
      notificationStatus: { whatsapp: { status: string }; sms: { status: string } };
    };
    assert.equal(body.notificationStatus.whatsapp.status, 'simulated');
    assert.equal(body.notificationStatus.sms.status, 'simulated');
    const notifications = await db.collection('notifications').where('alertId', '==', body.alertId).get();
    assert.equal(notifications.size, 2);
    assert.equal(notifications.docs.filter((doc) => doc.get('provider') === 'meta').length, 1);
    assert.equal(notifications.docs.filter((doc) => doc.get('provider') === 'msg91').length, 1);
  });
});

test('HTTP alert dispatch does not create a WhatsApp notification when that preference is disabled', async () => {
  await withMockNotificationConfig(async () => {
    const fixture = await createAlertSubmissionFixture({
      anonymousChat: true,
      emergencyAlerts: true,
      whatsappAlerts: false,
      smsAlerts: true,
    });
    const response = await postPublicAlert(fixture.publicToken);
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json() as { alertId: string };
    const notifications = await db.collection('notifications').where('alertId', '==', body.alertId).get();
    assert.equal(notifications.size, 1);
    assert.equal(notifications.docs[0].get('provider'), 'msg91');
  });
});

test('HTTP alert dispatch does not create an SMS notification when that preference is disabled', async () => {
  await withMockNotificationConfig(async () => {
    const fixture = await createAlertSubmissionFixture({
      anonymousChat: true,
      emergencyAlerts: true,
      whatsappAlerts: true,
      smsAlerts: false,
    });
    const response = await postPublicAlert(fixture.publicToken);
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json() as { alertId: string };
    const notifications = await db.collection('notifications').where('alertId', '==', body.alertId).get();
    assert.equal(notifications.size, 1);
    assert.equal(notifications.docs[0].get('provider'), 'meta');
  });
});

test('HTTP emergency alert creation succeeds while WhatsApp and SMS preferences are disabled', async () => {
  const fixture = await createAlertSubmissionFixture({
    anonymousChat: true,
    emergencyAlerts: true,
    whatsappAlerts: false,
    smsAlerts: false,
  });
  const response = await postPublicAlert(fixture.publicToken, 'emergency');
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as { alertId: string; urgency: string };
  assert.equal(body.urgency, 'emergency');
  assert.equal((await db.doc(`alerts/${body.alertId}`).get()).exists, true);
  assert.equal((await db.collection('notifications').where('alertId', '==', body.alertId).get()).size, 0);
});

test('HTTP alert submission creates an anonymous conversation when global and tag settings allow it', async () => {
  const fixture = await createAlertSubmissionFixture({ anonymousChat: true, emergencyAlerts: true });
  const response = await postPublicAlert(fixture.publicToken);
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as {
    alertId: string;
    conversationId: string;
    conversationToken: string;
  };
  assert.ok(body.conversationToken);
  assert.equal((await db.doc(`alerts/${body.alertId}`).get()).data()?.conversationId, body.conversationId);
  assert.equal((await db.doc(`conversations/${body.conversationId}`).get()).exists, true);
  const publicConversation = await db.collection('publicConversations')
    .where('alertId', '==', body.alertId).get();
  assert.equal(publicConversation.size, 1);
  assert.equal((await db.collection(`conversations/${body.conversationId}/messages`).get()).size, 1);
});

test('HTTP alert submission respects the per-tag anonymous messaging setting', async () => {
  const fixture = await createAlertSubmissionFixture({
    anonymousChat: true,
    allowAnonymousMessages: false,
    emergencyAlerts: true,
  });
  const response = await postPublicAlert(fixture.publicToken);
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as { alertId: string; conversationToken?: string; conversationError?: string };
  assert.equal(body.conversationToken, undefined);
  assert.equal(body.conversationError, 'Anonymous chat is disabled.');
  assert.equal((await db.doc(`alerts/${body.alertId}`).get()).exists, true);
  assert.equal((await db.collection('conversations').where('alertId', '==', body.alertId).get()).size, 0);
  assert.equal((await db.collection('publicConversations').where('alertId', '==', body.alertId).get()).size, 0);
});

test('HTTP alert submission keeps emergency alert demotion independent from anonymous chat', async () => {
  const fixture = await createAlertSubmissionFixture({ anonymousChat: true, emergencyAlerts: false });
  const response = await postPublicAlert(fixture.publicToken, 'emergency');
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as { alertId: string; urgency: string; conversationToken?: string };
  assert.equal(body.urgency, 'high');
  assert.ok(body.conversationToken);
  assert.equal((await db.doc(`alerts/${body.alertId}`).get()).data()?.urgency, 'high');
});

test('mock alert processing does not send SMTP even when the owner has an email address', async () => {
  const fixture = await createAlertSubmissionFixture({
    anonymousChat: true, emergencyAlerts: true, ownerEmail: 'owner@example.test',
  });
  assert.equal(process.env.EMAIL_SMTP_URL, '');
  const response = await postPublicAlert(fixture.publicToken);
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as { notificationStatus: { email: { status: string; mode: string } } };
  assert.equal(body.notificationStatus.email.status, 'simulated');
  assert.notEqual(body.notificationStatus.email.status, 'delivered');
});

test('HTTP generic vehicle attachment cannot activate a physical sticker without its PIN', async () => {
  const suffix = cryptoRandomSuffix();
  const tagId = `tag_emulator_pin_required_${suffix}`;
  const vehicleId = `veh_emulator_pin_required_${suffix}`;
  await db.doc(`vehicles/${vehicleId}`).set({
    vehicleId,
    ownerId: 'emulator-customer',
    vehicleType: 'car',
    brand: 'Emulator',
    model: 'PIN Test',
    registrationNumber: `MH12${suffix.slice(0, 4).toUpperCase()}`,
    status: 'active',
  });
  await db.doc(`qrTags/${tagId}`).set({
    tagId,
    publicToken: `pin-test-${suffix}`,
    publicTokenHash: 'c'.repeat(64),
    ownerId: 'emulator-customer',
    tagType: 'physical_car',
    status: 'pending_activation',
    paymentStatus: 'paid',
  });

  const response = await fetch(`${baseUrl}/tags/attach-vehicle`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${createIdToken('emulator-customer')}`,
    },
    body: JSON.stringify({ tagId, vehicleId }),
  });
  assert.equal(response.status, 409, await response.text());
  const savedTag = await db.doc(`qrTags/${tagId}`).get();
  assert.equal(savedTag.data()?.status, 'pending_activation');
});

test('HTTP physical sticker can be assigned a replacement vehicle after its PIN was consumed', async () => {
  const suffix = cryptoRandomSuffix();
  const tagId = `tag_emulator_pin_reassigned_${suffix}`;
  const vehicleId = `veh_emulator_pin_reassigned_${suffix}`;
  await db.doc(`vehicles/${vehicleId}`).set({
    vehicleId,
    ownerId: 'emulator-customer',
    vehicleType: 'car',
    brand: 'Emulator',
    model: 'Replacement Vehicle',
    registrationNumber: `MH12${suffix.slice(0, 4).toUpperCase()}`,
    status: 'active',
  });
  await db.doc(`qrTags/${tagId}`).set({
    tagId,
    publicToken: `pin-reassign-${suffix}`,
    publicTokenHash: 'e'.repeat(64),
    ownerId: 'emulator-customer',
    tagType: 'physical_car',
    status: 'pending_activation',
    paymentStatus: 'paid',
    activatedAt: new Date(),
  });
  await db.doc(`tagActivationCredentials/${tagId}`).set({
    tagId, status: 'used', usedBy: 'emulator-customer',
  });

  const response = await fetch(`${baseUrl}/tags/attach-vehicle`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${createIdToken('emulator-customer')}`,
    },
    body: JSON.stringify({ tagId, vehicleId }),
  });
  assert.equal(response.status, 200, await response.text());
  const savedTag = (await db.doc(`qrTags/${tagId}`).get()).data();
  assert.equal(savedTag?.status, 'active');
  assert.equal(savedTag?.vehicleId, vehicleId);
  assert.equal((await db.doc(`tagRouting/${tagId}`).get()).data()?.status, 'active');
});

test('HTTP tag status route cannot activate a physical sticker without a consumed PIN', async () => {
  const suffix = cryptoRandomSuffix();
  const tagId = `tag_emulator_status_pin_required_${suffix}`;
  await db.doc(`qrTags/${tagId}`).set({
    tagId,
    publicToken: `status-pin-test-${suffix}`,
    publicTokenHash: 'd'.repeat(64),
    ownerId: 'emulator-customer',
    tagType: 'physical_car',
    status: 'pending_activation',
    paymentStatus: 'paid',
  });
  await db.doc(`tagActivationCredentials/${tagId}`).set({
    tagId,
    status: 'pending',
    usedBy: null,
  });

  const response = await fetch(`${baseUrl}/tags/status`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${createIdToken('emulator-customer')}`,
    },
    body: JSON.stringify({ tagId, status: 'active' }),
  });
  assert.equal(response.status, 409, await response.text());
  assert.equal((await db.doc(`qrTags/${tagId}`).get()).data()?.status, 'pending_activation');
});

test('HTTP gateway admin routes reject unauthenticated and ordinary Admin users', async () => {
  const anonymous = await fetch(`${baseUrl}/admin/payment-gateways`);
  assert.equal(anonymous.status, 401);

  const ordinaryAdmin = await fetch(`${baseUrl}/admin/payment-gateways`, {
    headers: { authorization: `Bearer ${createIdToken('emulator-ordinary-admin')}` },
  });
  assert.equal(ordinaryAdmin.status, 403);
});

test('HTTP gateway admin route allows Super Admin and never returns raw secrets', async () => {
  const response = await fetch(`${baseUrl}/admin/payment-gateways`, {
    headers: { authorization: `Bearer ${createIdToken('emulator-super-admin')}` },
  });
  const responseText = await response.text();
  assert.equal(response.status, 200, responseText);
  const body = JSON.parse(responseText) as { success?: boolean; activeGatewayId?: string; gateways?: unknown[] };
  assert.equal(body.success, true);
  assert.equal(body.activeGatewayId, 'razorpay');
  assert.ok(Array.isArray(body.gateways));
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes(SECRET_KEY_SENTINEL), false);
  assert.equal(serialized.includes(WEBHOOK_SECRET), false);
  assert.equal(serialized.includes(CASHFREE_WEBHOOK_SECRET), false);
});

async function createPendingRazorpayOrder(orderId: string, providerOrderId: string): Promise<void> {
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'razorpay',
    selectedGateway: 'razorpay',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: CREDENTIAL_VERSION_ID,
    providerOrderId,
    shippingDetails: {},
  });
}

test('HTTP Razorpay verification route uses the saved provider order and historical credentials', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_verify_${suffix}`;
  const providerOrderId = `order_emulator_verify_${suffix}`;
  const providerPaymentId = `pay_emulator_verify_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const orderUrl = `https://api.razorpay.com/v1/orders/${encodeURIComponent(providerOrderId)}`;
  const paymentUrl = `https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}`;
  mockedExternalJson.set(orderUrl, {
    id: providerOrderId,
    receipt: orderId,
    amount: 14900,
    notes: { carpingOrderId: orderId },
  });
  mockedExternalJson.set(paymentUrl, {
    id: providerPaymentId,
    order_id: providerOrderId,
    status: 'captured',
    amount: 14900,
    currency: 'INR',
  });

  try {
    const signature = createHmac('sha256', SECRET_KEY_SENTINEL)
      .update(`${providerOrderId}|${providerPaymentId}`)
      .digest('hex');
    const response = await fetch(`${baseUrl}/payments/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${createIdToken('emulator-customer')}`,
      },
      body: JSON.stringify({
        orderId,
        razorpay_order_id: providerOrderId,
        razorpay_payment_id: providerPaymentId,
        razorpay_signature: signature,
      }),
    });
    const responseText = await response.text();
    assert.equal(response.status, 200, responseText);
    const result = JSON.parse(responseText) as { success?: boolean; orderId?: string };
    assert.equal(result.success, true);
    assert.equal(result.orderId, orderId);

    const savedOrder = await db.doc(`orders/${orderId}`).get();
    assert.equal(savedOrder.data()?.paymentStatus, 'paid');
    assert.equal(savedOrder.data()?.verifiedProviderPaymentId, providerPaymentId);
    const tags = await db.collection('qrTags').where('orderId', '==', orderId).get();
    assert.equal(tags.size, 1);
  } finally {
    mockedExternalJson.delete(orderUrl);
    mockedExternalJson.delete(paymentUrl);
  }
});

async function postRazorpayWebhook(
  payload: Record<string, unknown>,
  dropRawBody = false,
  signatureOverride?: string,
  eventIdOverride?: string
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const signature = signatureOverride ?? createHmac('sha256', WEBHOOK_SECRET)
    .update(Buffer.from(rawBody, 'utf8')).digest('hex');
  const payloadData = payload.payload as Record<string, unknown> | undefined;
  const paymentData = payloadData?.payment as Record<string, unknown> | undefined;
  const paymentEntity = paymentData?.entity as Record<string, unknown> | undefined;
  const eventId = eventIdOverride || `${String(payload.event || 'event')}:${String(paymentEntity?.id || 'unknown')}`;
  return fetch(`${baseUrl}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': eventId,
      ...(dropRawBody ? { 'x-test-drop-raw-body': '1' } : {}),
    },
    body: rawBody,
  });
}

function razorpayFailedPayload(orderId: string, providerOrderId: string, providerPaymentId: string, status = 'failed') {
  return {
    event: 'payment.failed',
    payload: {
      payment: { entity: {
        id: providerPaymentId,
        order_id: providerOrderId,
        amount: 14900,
        currency: 'INR',
        status,
        notes: { carpingOrderId: orderId },
      } },
      order: { entity: {
        id: providerOrderId,
        receipt: orderId,
        amount: 14900,
        notes: { carpingOrderId: orderId },
      } },
    },
  };
}

function razorpayCapturedPayload(orderId: string, providerOrderId: string, providerPaymentId: string, currency = 'INR') {
  return {
    event: 'payment.captured',
    payload: {
      payment: { entity: {
        id: providerPaymentId,
        order_id: providerOrderId,
        amount: 14900,
        currency,
        status: 'captured',
        notes: { carpingOrderId: orderId },
      } },
      order: { entity: {
        id: providerOrderId,
        receipt: orderId,
        amount: 14900,
        amount_paid: 14900,
        notes: { carpingOrderId: orderId },
      } },
    },
  };
}

test('HTTP Razorpay webhook rejects missing raw request bytes', async () => {
  const response = await postRazorpayWebhook({ event: 'payment.captured', payload: {} }, true);
  assert.equal(response.status, 400);
  const body = await response.json() as { error?: string };
  assert.match(body.error || '', /Raw webhook body is unavailable/);
});

test('HTTP Razorpay webhook rejects an invalid signature for a known order', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_bad_signature_${suffix}`;
  const providerOrderId = `order_emulator_bad_signature_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayCapturedPayload(orderId, providerOrderId, `pay_bad_signature_${suffix}`),
    false,
    'invalid-test-signature'
  );
  assert.equal(response.status, 400);
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
});

test('HTTP Razorpay webhook rejects an unknown CarPing order', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_missing_${suffix}`;
  const providerOrderId = `order_emulator_missing_${suffix}`;
  const response = await postRazorpayWebhook(
    razorpayCapturedPayload(orderId, providerOrderId, `pay_missing_${suffix}`)
  );
  assert.equal(response.status, 404);
  assert.equal((await db.doc(`orders/${orderId}`).get()).exists, false);
  assert.equal((await db.doc(`payments/rp_pay_missing_${suffix}`).get()).exists, false);
});

test('HTTP Razorpay failed webhook records only a matching failed payment without changing order status', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_failed_${suffix}`;
  const providerOrderId = `order_emulator_failed_${suffix}`;
  const providerPaymentId = `pay_emulator_failed_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayFailedPayload(orderId, providerOrderId, providerPaymentId)
  );
  assert.equal(response.status, 200, await response.text());
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
  const failedPayment = await db.doc(`payments/rp_fail_${providerPaymentId}`).get();
  assert.equal(failedPayment.exists, true);
  assert.equal(failedPayment.data()?.status, 'failed');
  assert.equal(failedPayment.data()?.providerOrderId, providerOrderId);
});

test('HTTP Razorpay failed webhook rejects a mismatched provider order ID', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_failed_mismatch_${suffix}`;
  const providerOrderId = `order_emulator_failed_mismatch_${suffix}`;
  const providerPaymentId = `pay_emulator_failed_mismatch_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayFailedPayload(orderId, `order_wrong_${suffix}`, providerPaymentId)
  );
  assert.equal(response.status, 400);
  assert.equal((await db.doc(`payments/rp_fail_${providerPaymentId}`).get()).exists, false);
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
});

test('HTTP Razorpay failed webhook rejects a payment entity with a non-failed status', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_failed_status_${suffix}`;
  const providerOrderId = `order_emulator_failed_status_${suffix}`;
  const providerPaymentId = `pay_emulator_failed_status_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayFailedPayload(orderId, providerOrderId, providerPaymentId, 'captured')
  );
  assert.equal(response.status, 400);
  assert.equal((await db.doc(`payments/rp_fail_${providerPaymentId}`).get()).exists, false);
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
});

test('HTTP Cashfree webhook rejects missing raw request bytes', async () => {
  const response = await fetch(`${baseUrl}/webhooks/cashfree`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': '1730000000000',
      'x-webhook-signature': 'not-a-valid-signature',
      'x-test-drop-raw-body': '1',
    },
    body: JSON.stringify({ data: {} }),
  });
  assert.equal(response.status, 400);
  const body = await response.json() as { error?: string };
  assert.match(body.error || '', /Raw webhook body is unavailable/);
});

async function createPendingCashfreeOrder(orderId: string): Promise<void> {
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'cashfree',
    selectedGateway: 'cashfree',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: CASHFREE_CREDENTIAL_VERSION_ID,
    providerOrderId: orderId,
    shippingDetails: {},
  });
}

function cashfreeSuccessPayload(orderId: string, suffix: string) {
  return {
    event_id: `cf_event_${suffix}`,
    type: 'PAYMENT_SUCCESS_WEBHOOK',
    data: {
      order: { order_id: orderId, order_currency: 'INR', order_amount: 149 },
      payment: {
        cf_payment_id: `cf_payment_${suffix}`,
        payment_status: 'SUCCESS',
        payment_currency: 'INR',
        payment_amount: 149,
      },
    },
  };
}

function postCashfreeWebhook(
  payload: Record<string, unknown>,
  timestamp = String(Date.now()),
  signatureOverride?: string
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const signature = signatureOverride ?? createHmac('sha256', CASHFREE_WEBHOOK_SECRET)
    .update(`${timestamp}${rawBody}`)
    .digest('base64');
  return fetch(`${baseUrl}/webhooks/cashfree`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': signature,
    },
    body: rawBody,
  });
}

test('HTTP Cashfree webhook rejects an invalid signature without recording or fulfilling the event', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_bad_sig_${suffix}`;
  await createPendingCashfreeOrder(orderId);
  const response = await postCashfreeWebhook(cashfreeSuccessPayload(orderId, suffix), String(Date.now()), 'invalid-signature');
  assert.equal(response.status, 400, await response.text());
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
  assert.equal((await db.collection('paymentWebhookEvents').where('orderId', '==', orderId).get()).size, 0);
});

test('HTTP Cashfree webhook enforces both sides of the five-minute timestamp boundary', async () => {
  const acceptedOld = cryptoRandomSuffix();
  const acceptedFuture = cryptoRandomSuffix();
  const rejectedOld = cryptoRandomSuffix();
  const rejectedFuture = cryptoRandomSuffix();
  const ids = [acceptedOld, acceptedFuture, rejectedOld, rejectedFuture].map((suffix) => `ord_cf_window_${suffix}`);
  await Promise.all(ids.map(createPendingCashfreeOrder));
  const cases = [
    { suffix: acceptedOld, orderId: ids[0], offsetMs: -299_000, status: 200 },
    { suffix: acceptedFuture, orderId: ids[1], offsetMs: 299_000, status: 200 },
    { suffix: rejectedOld, orderId: ids[2], offsetMs: -301_000, status: 400 },
    { suffix: rejectedFuture, orderId: ids[3], offsetMs: 301_000, status: 400 },
  ];
  for (const item of cases) {
    const response = await postCashfreeWebhook(
      cashfreeSuccessPayload(item.orderId, item.suffix),
      String(Date.now() + item.offsetMs)
    );
    assert.equal(response.status, item.status, await response.text());
    assert.equal((await db.doc(`orders/${item.orderId}`).get()).data()?.paymentStatus,
      item.status === 200 ? 'paid' : 'pending');
  }
});

test('HTTP concurrent Cashfree duplicate deliveries fulfill exactly once', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_concurrent_${suffix}`;
  const timestamp = String(Date.now());
  const payload = cashfreeSuccessPayload(orderId, suffix);
  await createPendingCashfreeOrder(orderId);
  const [first, second] = await Promise.all([
    postCashfreeWebhook(payload, timestamp),
    postCashfreeWebhook(payload, timestamp),
  ]);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(second.status, 200, await second.clone().text());
  const bodies = await Promise.all([first.json(), second.json()]) as Array<{ alreadyProcessed?: boolean }>;
  assert.equal(bodies.some((body) => body.alreadyProcessed), true);
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'paid');
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 1);
});

test('HTTP webhook transaction failure leaves no receipt and a legitimate Cashfree retry succeeds', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_txn_retry_${suffix}`;
  const payload = cashfreeSuccessPayload(orderId, suffix);
  const timestamp = String(Date.now());
  await createPendingCashfreeOrder(orderId);

  const dbWithPatchedTransaction = db as unknown as { runTransaction: any };
  const originalRunTransaction = db.runTransaction.bind(db);
  let failBeforeCommit = true;
  dbWithPatchedTransaction.runTransaction = (callback: any, options?: any) =>
    originalRunTransaction(async (transaction) => {
      const result = await callback(transaction);
      if (failBeforeCommit) {
        failBeforeCommit = false;
        throw new Error('Injected emulator transaction failure before commit.');
      }
      return result;
    }, options as never);
  try {
    const failed = await postCashfreeWebhook(payload, timestamp);
    assert.equal(failed.status, 500, await failed.text());
    assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
    assert.equal((await db.collection('paymentWebhookEvents').where('orderId', '==', orderId).get()).size, 0);
    dbWithPatchedTransaction.runTransaction = originalRunTransaction;

    const retry = await postCashfreeWebhook(payload, timestamp);
    assert.equal(retry.status, 200, await retry.text());
    assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'paid');
    assert.equal((await db.collection('paymentWebhookEvents').where('orderId', '==', orderId).get()).size, 2);
  } finally {
    dbWithPatchedTransaction.runTransaction = originalRunTransaction;
  }
});

test('HTTP Cashfree webhook rejects an order with missing order currency', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_currency_${suffix}`;
  // Cashfree's order_id echoes the CarPing order ID submitted at checkout.
  const providerOrderId = orderId;
  const providerPaymentId = `cf_payment_${suffix}`;
  const timestamp = String(Date.now());
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'cashfree',
    selectedGateway: 'cashfree',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: CASHFREE_CREDENTIAL_VERSION_ID,
    providerOrderId,
    shippingDetails: {},
  });
  const seededCashfreeOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(seededCashfreeOrder.exists, true, 'Cashfree test order fixture must be persisted before webhook delivery');
  assert.equal(seededCashfreeOrder.data()?.providerOrderId, providerOrderId);

  const rawBody = JSON.stringify({
    data: {
      order: { order_id: providerOrderId, order_amount: 149 },
      payment: {
        cf_payment_id: providerPaymentId,
        payment_status: 'SUCCESS',
        payment_currency: 'INR',
        payment_amount: 149,
      },
    },
  });
  const signature = createHmac('sha256', CASHFREE_WEBHOOK_SECRET)
    .update(`${timestamp}${rawBody}`)
    .digest('base64');
  const response = await fetch(`${baseUrl}/webhooks/cashfree`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': signature,
    },
    body: rawBody,
  });
  assert.equal(response.status, 400, await response.text());
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
});

test('HTTP Cashfree webhook rejects a correctly signed stale timestamp', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_stale_${suffix}`;
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'cashfree',
    selectedGateway: 'cashfree',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: CASHFREE_CREDENTIAL_VERSION_ID,
    providerOrderId: orderId,
    shippingDetails: {},
  });
  const timestamp = String(Date.now() - 6 * 60 * 1000);
  const rawBody = JSON.stringify({
    event_id: `cf_event_${suffix}`,
    type: 'PAYMENT_SUCCESS_WEBHOOK',
    data: {
      order: { order_id: orderId, order_currency: 'INR' },
      payment: {
        cf_payment_id: `cf_stale_${suffix}`,
        payment_status: 'SUCCESS',
        payment_currency: 'INR',
        payment_amount: 149,
      },
    },
  });
  const signature = createHmac('sha256', CASHFREE_WEBHOOK_SECRET)
    .update(`${timestamp}${rawBody}`)
    .digest('base64');
  const response = await fetch(`${baseUrl}/webhooks/cashfree`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': signature,
    },
    body: rawBody,
  });
  assert.equal(response.status, 400, await response.text());
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
});

test('HTTP Cashfree webhook acknowledges retries without duplicate fulfillment', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_cashfree_success_${suffix}`;
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'cashfree',
    selectedGateway: 'cashfree',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: CASHFREE_CREDENTIAL_VERSION_ID,
    providerOrderId: orderId,
    shippingDetails: {},
  });
  const rawBody = JSON.stringify({
    event_id: `cf_event_${suffix}`,
    type: 'PAYMENT_SUCCESS_WEBHOOK',
    data: {
      order: { order_id: orderId, order_currency: 'INR', order_amount: 149 },
      payment: {
        cf_payment_id: `cf_success_${suffix}`,
        payment_status: 'SUCCESS',
        payment_currency: 'INR',
        payment_amount: 149,
      },
    },
  });
  const send = async () => {
    const timestamp = String(Date.now());
    const signature = createHmac('sha256', CASHFREE_WEBHOOK_SECRET)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');
    return fetch(`${baseUrl}/webhooks/cashfree`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-timestamp': timestamp,
        'x-webhook-signature': signature,
      },
      body: rawBody,
    });
  };
  const [first, duplicate] = await Promise.all([send(), send()]);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(duplicate.status, 200, await duplicate.clone().text());
  const callbackBodies = await Promise.all([first.json(), duplicate.json()]) as Array<{
    alreadyProcessed?: boolean;
  }>;
  assert.equal(callbackBodies.some((body) => body.alreadyProcessed), true);
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'paid');
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 1);
});

test('HTTP Easebuzz signed callback is replay-safe and fulfills one time', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_easebuzz_${suffix}`;
  const providerPaymentId = `easepay_${suffix}`;
  await db.doc(`orders/${orderId}`).set({
    orderId,
    userId: 'emulator-customer',
    items: [{ productId: 'prod_digital_qr', tagType: 'digital', tagCount: 1, quantity: 1 }],
    totalAmount: 149,
    currency: 'INR',
    paymentStatus: 'pending',
    fulfilmentStatus: 'pending',
    paymentGatewayId: 'easebuzz',
    selectedGateway: 'easebuzz',
    paymentGatewayMode: 'sandbox',
    providerOrderId: orderId,
    shippingDetails: {},
  });
  const body = {
    txnid: orderId,
    easepayid: providerPaymentId,
    status: 'success',
    email: 'customer@carping-emulator.test',
    firstname: 'Emulator Customer',
    productinfo: 'CarPing Digital QR',
    amount: '149.00',
  };
  const hash = createHash('sha512').update(
    `${EASEBUZZ_SALT}|${body.status}|||||||||||${body.email}|${body.firstname}|${body.productinfo}|${body.amount}|${body.txnid}|${EASEBUZZ_KEY}`
  ).digest('hex');
  const send = (callbackHash = hash) => fetch(`${baseUrl}/webhooks/easebuzz`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, hash: callbackHash }),
  });
  const invalidSignature = await send('invalid-signature');
  assert.equal(invalidSignature.status, 400, await invalidSignature.text());
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'pending');
  const first = await send();
  assert.equal(first.status, 200, await first.text());
  const duplicate = await send();
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json() as { alreadyProcessed?: boolean }).alreadyProcessed, true);
  assert.equal((await db.doc(`orders/${orderId}`).get()).data()?.paymentStatus, 'paid');
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 1);
});

test('HTTP Razorpay webhook rejects currency mismatch without fulfilling the order', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_currency_${suffix}`;
  const providerOrderId = `order_emulator_currency_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayCapturedPayload(orderId, providerOrderId, `pay_currency_${suffix}`, 'USD')
  );
  assert.equal(response.status, 400);
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
});

function cryptoRandomSuffix(): string {
  return Math.random().toString(36).slice(2, 12);
}

async function createPhysicalActivationFixture(options: {
  ownerUid?: string;
  vehicleOwnerUid?: string;
  pin?: string;
  legacyPinHash?: boolean;
} = {}) {
  const suffix = cryptoRandomSuffix();
  const ownerUid = options.ownerUid || `emulator-pin-owner-${suffix}`;
  const vehicleOwnerUid = options.vehicleOwnerUid || ownerUid;
  const tagId = `tag_emulator_pin_txn_${suffix}`;
  const vehicleId = `vehicle_emulator_pin_txn_${suffix}`;
  const orderId = `order_emulator_pin_txn_${suffix}`;
  const inventoryId = `inventory_emulator_pin_txn_${suffix}`;
  const publicToken = `emulator-pin-token-${suffix}`;
  const publicTokenHash = createHash('sha256').update(publicToken).digest('hex');
  const pin = options.pin || 'ABCD2345EFGH';
  const pinSalt = `pin-salt-${suffix}`;
  const pinCredential = options.legacyPinHash
    ? { activationPinHash: hashActivationPin(pin, pinSalt, 1), pinHashVersion: undefined }
    : createActivationPinCredentialHash(pin, pinSalt);

  await Promise.all([
    ensureAuthEmulatorUser(ownerUid, `${ownerUid}@carping-emulator.test`),
    ...(vehicleOwnerUid === ownerUid
      ? []
      : [ensureAuthEmulatorUser(vehicleOwnerUid, `${vehicleOwnerUid}@carping-emulator.test`)]),
  ]);
  await db.doc('applicationSettings/feature_flags').set({
    flags: { physicalStickerActivation: true },
  }, { merge: true });
  invalidateFeatureFlagsCache();
  await Promise.all([
    db.doc(`vehicles/${vehicleId}`).set({
      vehicleId,
      ownerId: vehicleOwnerUid,
      vehicleType: 'car',
      brand: 'Emulator',
      model: 'Test',
      description: 'Test vehicle',
      publicDisplaySettings: {},
    }),
    db.doc(`qrTags/${tagId}`).set({
      tagId,
      publicToken,
      publicTokenHash,
      ownerId: ownerUid,
      orderId,
      tagType: 'physical_car',
      status: 'pending_activation',
      paymentStatus: 'paid',
    }),
    db.doc(`orders/${orderId}`).set({
      orderId, userId: ownerUid, paymentStatus: 'paid', fulfilmentStatus: 'processing',
    }),
    db.doc(`tagInventory/${inventoryId}`).set({
      inventoryId, tagId, orderId, tagType: 'physical_car',
      fulfilmentStatus: 'shipped', assignmentStatus: 'assigned',
      createdAt: new Date(), updatedAt: new Date(),
    }),
    db.doc(`tagActivationCredentials/${tagId}`).set({
      tagId,
      status: 'pending',
      pinSalt,
      activationPinHash: pinCredential.activationPinHash,
      ...(pinCredential.pinHashVersion === 2
        ? { pinHashVersion: pinCredential.pinHashVersion }
        : {}),
      failedAttempts: 0,
    }),
    db.doc(`publicTagIndex/${publicTokenHash}`).set({
      publicTokenHash,
      tagId,
      status: 'pending_activation',
    }),
    db.doc(`tagRouting/${tagId}`).set({
      tagId,
      ownerId: ownerUid,
      status: 'pending_activation',
    }),
  ]);
  return { ownerUid, vehicleOwnerUid, tagId, vehicleId, orderId, inventoryId, publicTokenHash, pin };
}

async function activatePhysicalTag(uid: string, tagId: string, vehicleId: string, pin: string) {
  return fetch(`${baseUrl}/tags/activate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${createIdToken(uid)}`,
    },
    body: JSON.stringify({ tagInput: tagId, activationPin: pin, vehicleId }),
  });
}

test('HTTP physical sticker activation rejects incomplete PINs before counting an attempt', async () => {
  const fixture = await createPhysicalActivationFixture();
  const response = await activatePhysicalTag(
    fixture.ownerUid,
    fixture.tagId,
    fixture.vehicleId,
    fixture.pin.slice(0, 8)
  );
  assert.equal(response.status, 400, await response.text());
  const credential = (await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data();
  assert.equal(credential?.status, 'pending');
  assert.equal(credential?.failedAttempts, 0);
  assert.equal((await db.doc(`qrTags/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
});

test('HTTP physical sticker activation atomically consumes a PIN and assigns its owner', async () => {
  const fixture = await createPhysicalActivationFixture({ legacyPinHash: true });
  assert.equal((await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.pinHashVersion, undefined);
  const response = await activatePhysicalTag(
    fixture.ownerUid,
    fixture.tagId,
    fixture.vehicleId,
    fixture.pin
  );
  assert.equal(response.status, 200, await response.text());
  assert.equal((await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.status, 'used');
  const tag = (await db.doc(`qrTags/${fixture.tagId}`).get()).data();
  assert.equal(tag?.status, 'active');
  assert.equal(tag?.ownerId, fixture.ownerUid);
  assert.equal(tag?.vehicleId, fixture.vehicleId);
  assert.equal((await db.doc(`publicTagIndex/${fixture.publicTokenHash}`).get()).data()?.status, 'active');
  assert.equal((await db.doc(`tagRouting/${fixture.tagId}`).get()).data()?.status, 'active');
  const inventory = (await db.doc(`tagInventory/${fixture.inventoryId}`).get()).data();
  assert.equal(inventory?.fulfilmentStatus, 'delivered');
  assert.equal(inventory?.assignmentStatus, 'activated');
  assert.equal((await db.doc(`orders/${fixture.orderId}`).get()).data()?.fulfilmentStatus, 'delivered');
});

test('HTTP physical sticker activation rejects reuse of a consumed PIN', async () => {
  const fixture = await createPhysicalActivationFixture();
  const first = await activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin);
  assert.equal(first.status, 200, await first.text());
  const second = await activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin);
  assert.equal(second.status, 400, await second.text());
  assert.equal((await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.status, 'used');
});

test('HTTP concurrent physical activation requests cannot claim the same PIN twice', async () => {
  const fixture = await createPhysicalActivationFixture();
  const responses = await Promise.all([
    activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin),
    activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 400]);
  assert.equal((await db.doc(`qrTags/${fixture.tagId}`).get()).data()?.ownerId, fixture.ownerUid);
  assert.equal((await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.usedBy, fixture.ownerUid);
  const audits = await db.collection('auditLogs')
    .where('entityId', '==', fixture.tagId)
    .where('action', '==', 'PHYSICAL_TAG_ACTIVATED')
    .get();
  assert.equal(audits.size, 1);
});

test('HTTP physical activation rejects a conflicting tag owner', async () => {
  const ownerUid = `emulator-pin-owner-${cryptoRandomSuffix()}`;
  const otherUid = `emulator-pin-other-${cryptoRandomSuffix()}`;
  const fixture = await createPhysicalActivationFixture({ ownerUid });
  await ensureAuthEmulatorUser(otherUid, `${otherUid}@carping-emulator.test`);
  const otherVehicleId = `vehicle_emulator_other_${cryptoRandomSuffix()}`;
  await db.doc(`vehicles/${otherVehicleId}`).set({ vehicleId: otherVehicleId, ownerId: otherUid });
  const response = await activatePhysicalTag(otherUid, fixture.tagId, otherVehicleId, fixture.pin);
  assert.equal(response.status, 403, await response.text());
  assert.equal((await db.doc(`qrTags/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
  assert.equal((await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.status, 'pending');
});

test('HTTP failed physical PIN attempts are counted transactionally without partial activation', async () => {
  const fixture = await createPhysicalActivationFixture();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await activatePhysicalTag(
      fixture.ownerUid,
      fixture.tagId,
      fixture.vehicleId,
      'ZZZZZZZZZZZZ'
    );
    assert.equal(response.status, 400, await response.text());
    assert.equal(
      (await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data()?.failedAttempts,
      attempt
    );
    assert.equal((await db.doc(`qrTags/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
  }
  const locked = await activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin);
  assert.equal(locked.status, 423, await locked.text());
  assert.equal((await db.doc(`publicTagIndex/${fixture.publicTokenHash}`).get()).data()?.status, 'pending_activation');
  assert.equal((await db.doc(`tagRouting/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
  const audits = await db.collection('auditLogs')
    .where('entityId', '==', fixture.tagId)
    .where('action', '==', 'PHYSICAL_TAG_ACTIVATED')
    .get();
  assert.equal(audits.empty, true);
});

test('HTTP concurrent wrong physical PIN attempts persist the exact count and lock out without partial activation', async () => {
  const fixture = await createPhysicalActivationFixture();
  const responses = await Promise.all(Array.from({ length: 5 }, () =>
    activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, 'ZZZZZZZZZZZZ')
  ));
  assert.deepEqual(responses.map((response) => response.status), Array(5).fill(400));
  const credential = (await db.doc(`tagActivationCredentials/${fixture.tagId}`).get()).data();
  assert.equal(credential?.failedAttempts, 5);
  assert.equal(credential?.status, 'pending');

  const locked = await activatePhysicalTag(fixture.ownerUid, fixture.tagId, fixture.vehicleId, fixture.pin);
  assert.equal(locked.status, 423, await locked.text());
  assert.equal((await db.doc(`qrTags/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
  assert.equal((await db.doc(`publicTagIndex/${fixture.publicTokenHash}`).get()).data()?.status, 'pending_activation');
  assert.equal((await db.doc(`tagRouting/${fixture.tagId}`).get()).data()?.status, 'pending_activation');
  assert.equal((await db.collection('auditLogs')
    .where('entityId', '==', fixture.tagId)
    .where('action', '==', 'PHYSICAL_TAG_ACTIVATED')
    .get()).empty, true);
});

test('HTTP Razorpay verification activates an already-linked Digital QR and its public routes', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_target_tag_${suffix}`;
  const providerOrderId = `order_emulator_target_tag_${suffix}`;
  const providerPaymentId = `pay_emulator_target_tag_${suffix}`;
  const tagId = `tag_emulator_target_${suffix}`;
  const vehicleId = `veh_emulator_target_${suffix}`;
  const publicToken = `emulator-public-token-${suffix}`;
  const publicTokenHash = 'a'.repeat(64);
  await createPendingRazorpayOrder(orderId, providerOrderId);
  await db.doc(`orders/${orderId}`).update({ shippingDetails: { targetTagId: tagId } });
  await db.doc(`vehicles/${vehicleId}`).set({
    vehicleId,
    ownerId: 'emulator-customer',
    vehicleType: 'car',
    brand: 'Emulator',
    model: 'Test Vehicle',
    colour: 'White',
    description: 'Local payment activation test',
    publicDisplaySettings: {
      allowAnonymousMessages: true,
      allowMaskedCalls: false,
      allowEmergency: true,
    },
    status: 'active',
  });
  await db.doc(`qrTags/${tagId}`).set({
    tagId,
    publicToken,
    publicTokenHash,
    ownerId: 'emulator-customer',
    vehicleId,
    tagType: 'digital',
    status: 'temporarily_disabled',
    paymentStatus: 'pending',
    scanCount: 0,
  });
  await db.doc(`publicTagIndex/${publicTokenHash}`).set({
    publicTokenHash,
    tagId,
    vehicleId,
    status: 'temporarily_disabled',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
  });
  await db.doc(`tagRouting/${tagId}`).set({
    tagId,
    ownerId: 'emulator-customer',
    vehicleId,
    status: 'temporarily_disabled',
  });

  const providerOrderUrl = `https://api.razorpay.com/v1/orders/${encodeURIComponent(providerOrderId)}`;
  const providerPaymentUrl = `https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}`;
  mockedExternalJson.set(providerOrderUrl, {
    id: providerOrderId,
    receipt: orderId,
    amount: 14900,
    notes: { carpingOrderId: orderId },
  });
  mockedExternalJson.set(providerPaymentUrl, {
    id: providerPaymentId,
    order_id: providerOrderId,
    status: 'captured',
    amount: 14900,
    currency: 'INR',
  });

  try {
    const signature = createHmac('sha256', SECRET_KEY_SENTINEL)
      .update(`${providerOrderId}|${providerPaymentId}`)
      .digest('hex');
    const response = await fetch(`${baseUrl}/payments/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${createIdToken('emulator-customer')}`,
      },
      body: JSON.stringify({
        orderId,
        razorpay_order_id: providerOrderId,
        razorpay_payment_id: providerPaymentId,
        razorpay_signature: signature,
      }),
    });
    const responseText = await response.text();
    assert.equal(response.status, 200, responseText);
    assert.equal((JSON.parse(responseText) as { success?: boolean }).success, true);

    assert.equal((await db.doc(`qrTags/${tagId}`).get()).data()?.status, 'active');
    assert.equal((await db.doc(`qrTags/${tagId}`).get()).data()?.paymentStatus, 'paid');
    assert.equal((await db.doc(`publicTagIndex/${publicTokenHash}`).get()).data()?.status, 'active');
    assert.equal((await db.doc(`tagRouting/${tagId}`).get()).data()?.status, 'active');
  } finally {
    mockedExternalJson.delete(providerOrderUrl);
    mockedExternalJson.delete(providerPaymentUrl);
  }
});

test('HTTP Razorpay webhook uses the Firestore transaction under concurrent duplicate delivery', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_concurrent_${suffix}`;
  const providerOrderId = `order_emulator_concurrent_${suffix}`;
  const providerPaymentId = `pay_emulator_concurrent_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);
  const payload = razorpayCapturedPayload(orderId, providerOrderId, providerPaymentId);

  const [first, second] = await Promise.all([
    postRazorpayWebhook(payload),
    postRazorpayWebhook(payload),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const webhookBodies = await Promise.all([first.json(), second.json()]) as Array<{
    alreadyProcessed?: boolean;
  }>;
  assert.equal(webhookBodies.some((body) => body.alreadyProcessed), true);

  const orderSnap = await db.doc(`orders/${orderId}`).get();
  assert.equal(orderSnap.data()?.paymentStatus, 'paid');
  assert.equal(orderSnap.data()?.verifiedProvider, 'razorpay');
  assert.equal(orderSnap.data()?.verifiedProviderOrderId, providerOrderId);
  assert.equal(orderSnap.data()?.verifiedProviderPaymentId, providerPaymentId);

  const tags = await db.collection('qrTags').where('orderId', '==', orderId).get();
  assert.equal(tags.size, 1, 'concurrent duplicate webhooks must create exactly one QR tag');

  const paymentId = `rp_${providerPaymentId}`;
  const paymentSnap = await db.doc(`payments/${paymentId}`).get();
  assert.equal(paymentSnap.exists, true);
  assert.equal(paymentSnap.data()?.orderId, orderId);
  const claimSnap = await db.doc(`paymentFulfilmentClaims/${paymentId}`).get();
  assert.equal(claimSnap.exists, true);
  assert.equal(claimSnap.data()?.orderId, orderId);
  const replayReceipts = await db.collection('paymentWebhookEvents')
    .where('providerPaymentId', '==', providerPaymentId)
    .get();
  assert.ok(replayReceipts.size >= 1);
});

test('HTTP Razorpay webhook atomically fulfils a physical sticker with a private activation credential and inventory record', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = 'ord_emulator_physical_fulfilment_' + suffix;
  const providerOrderId = 'order_emulator_physical_fulfilment_' + suffix;
  const providerPaymentId = 'pay_emulator_physical_fulfilment_' + suffix;
  await db.doc('orders/' + orderId).set({
    orderId, userId: 'emulator-customer',
    items: [{ productId: 'prod_physical_qr', tagType: 'physical_car', tagCount: 1, quantity: 1 }],
    totalAmount: 149, currency: 'INR', paymentStatus: 'pending', fulfilmentStatus: 'pending',
    paymentGatewayId: 'razorpay', selectedGateway: 'razorpay', paymentGatewayMode: 'sandbox',
    credentialVersionId: CREDENTIAL_VERSION_ID, providerOrderId,
    shippingDetails: { fullName: 'Emulator Customer', addressLine: 'Test Address', pincode: '411001' },
  });
  const response = await postRazorpayWebhook(razorpayCapturedPayload(orderId, providerOrderId, providerPaymentId));
  const responseText = await response.text();
  assert.equal(response.status, 200, responseText);
  const body = JSON.parse(responseText) as { paymentId?: string };
  assert.equal(body.paymentId, 'rp_' + providerPaymentId);
  const order = (await db.doc('orders/' + orderId).get()).data();
  assert.equal(order?.paymentStatus, 'paid');
  assert.equal(order?.fulfilmentStatus, 'processing');
  const tags = await db.collection('qrTags').where('orderId', '==', orderId).get();
  assert.equal(tags.size, 1);
  const tag = tags.docs[0].data();
  assert.equal(tag.tagType, 'physical_car');
  assert.equal(tag.status, 'pending_activation');
  assert.equal(tag.paymentStatus, 'paid');
  const credential = (await db.doc('tagActivationCredentials/' + tag.tagId).get()).data();
  assert.ok(credential?.activationPinHash);
  assert.ok(credential?.pinSalt);
  assert.equal(credential?.status, 'pending');
  assert.equal('activationPinFormatted' in (credential || {}), false);
  assert.equal('activationPin' in (credential || {}), false);
  const inventory = await db.collection('tagInventory').where('tagId', '==', tag.tagId).get();
  assert.equal(inventory.size, 1);
  assert.equal(inventory.docs[0].data().orderId, orderId);
  assert.equal(inventory.docs[0].data().fulfilmentStatus, 'packaged');
  assert.equal(inventory.docs[0].data().assignmentStatus, 'assigned');
});
test('concurrent duplicate physical Razorpay webhooks create one tag, one PIN credential, and one inventory record', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = 'ord_emulator_physical_duplicate_' + suffix;
  const providerOrderId = 'order_emulator_physical_duplicate_' + suffix;
  const providerPaymentId = 'pay_emulator_physical_duplicate_' + suffix;
  await db.doc('orders/' + orderId).set({
    orderId, userId: 'emulator-customer',
    items: [{ productId: 'prod_physical_qr', tagType: 'physical_car', tagCount: 1, quantity: 1 }],
    totalAmount: 149, currency: 'INR', paymentStatus: 'pending', fulfilmentStatus: 'pending',
    paymentGatewayId: 'razorpay', selectedGateway: 'razorpay', paymentGatewayMode: 'sandbox',
    credentialVersionId: CREDENTIAL_VERSION_ID, providerOrderId,
    shippingDetails: { fullName: 'Emulator Customer', addressLine: 'Test Address', pincode: '411001' },
  });
  const payload = razorpayCapturedPayload(orderId, providerOrderId, providerPaymentId);
  const responses = await Promise.all([postRazorpayWebhook(payload), postRazorpayWebhook(payload)]);
  const bodies = await Promise.all(responses.map(async (response) => ({ status: response.status, body: await response.json() as { alreadyProcessed?: boolean } })));
  assert.deepEqual(bodies.map((item) => item.status), [200, 200]);
  assert.equal(bodies.some((item) => item.body.alreadyProcessed), true);
  const tags = await db.collection('qrTags').where('orderId', '==', orderId).get();
  assert.equal(tags.size, 1);
  const tag = tags.docs[0].data();
  const credentials = await db.collection('tagActivationCredentials').where('tagId', '==', tag.tagId).get();
  const inventory = await db.collection('tagInventory').where('tagId', '==', tag.tagId).get();
  assert.equal(credentials.size, 1);
  assert.equal(inventory.size, 1);
  assert.equal(credentials.docs[0].data().status, 'pending');
  assert.equal(inventory.docs[0].data().fulfilmentStatus, 'packaged');
  const claim = await db.doc('paymentFulfilmentClaims/rp_' + providerPaymentId).get();
  assert.equal(claim.exists, true);
});
test('mock notification dispatch is durable, idempotent, private, and never sends provider traffic', async () => {
  const keys = ['CARPING_NOTIFICATION_MODE', 'META_WHATSAPP_PHONE_NUMBER_ID', 'META_WHATSAPP_API_VERSION', 'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_ALERT_TEMPLATE', 'META_WHATSAPP_LANGUAGE'];
  const prior = new Map(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    CARPING_NOTIFICATION_MODE: 'mock', META_WHATSAPP_PHONE_NUMBER_ID: '1234567890',
    META_WHATSAPP_API_VERSION: 'v23.0', META_WHATSAPP_ACCESS_TOKEN: 'test-only-token',
    META_WHATSAPP_ALERT_TEMPLATE: 'carping_vehicle_alert', META_WHATSAPP_LANGUAGE: 'en_US',
  });
  const previousFetch = globalThis.fetch;
  let providerFetchAttempts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://graph.facebook.com/') || url.startsWith('https://control.msg91.com/')) providerFetchAttempts += 1;
    return previousFetch(input, init);
  }) as typeof fetch;
  try {
    const alertId = `alert_notify_${cryptoRandomSuffix()}`;
    const first = await sendMockMessage('whatsapp', {
      alertId, tagId: 'tag_notify_unit', ownerId: 'owner_notify_unit', vehicleLabel: 'Blue Car',
      issueCategory: 'Lights on', urgency: 'normal', timestamp: new Date().toISOString(),
      dashboardLink: '/dashboard/alerts', recipientPhone: '+919876543210',
      message: 'user supplied text must not be sent as provider free text',
    });
    const second = await sendMockMessage('whatsapp', {
      alertId, tagId: 'tag_notify_unit', ownerId: 'owner_notify_unit', vehicleLabel: 'Blue Car',
      issueCategory: 'Lights on', urgency: 'normal', timestamp: new Date().toISOString(),
      dashboardLink: '/dashboard/alerts', recipientPhone: '+919876543210',
    });
    const id = notificationIdFor('meta', alertId, 'whatsapp');
    const saved = await db.doc(`notifications/${id}`).get();
    assert.equal(first.status, 'simulated');
    assert.equal(second.status, 'simulated');
    assert.equal(saved.get('status'), 'simulated');
    assert.equal(saved.get('executionMode'), 'mock');
    assert.equal(saved.get('recipientPhone'), undefined);
    assert.equal(saved.get('recipientReference'), undefined);
    assert.equal(providerFetchAttempts, 0);
    await assert.rejects(() => attachProviderId({
      notificationId: id, provider: 'meta', providerId: 'mock-provider-id', idKind: 'message',
    }), /Mock notifications cannot receive provider status callbacks\./);
    assert.equal(await applyProviderStatus({
      provider: 'meta', providerId: 'mock-provider-id', eventIdentity: 'mock-event', status: 'delivered', safeRawStatus: 'delivered',
    }), 'unmatched');
  } finally {
    globalThis.fetch = previousFetch;
    for (const key of keys) {
      const value = prior.get(key);
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('HTTP masked call requires a matching alert and stores only a simulated idempotent record', async () => {
  const suffix = cryptoRandomSuffix();
  const publicToken = `call-token-${suffix}-${cryptoRandomSuffix()}`;
  const publicTokenHash = createHash('sha256').update(publicToken).digest('hex');
  const tagId = `tag_call_${suffix}`;
  const alertId = `alert_call_${suffix}`;
  const ownerId = `owner_call_${suffix}`;
  await db.doc('applicationSettings/feature_flags').set({ flags: { maskedCalling: true } }, { merge: true });
  invalidateFeatureFlagsCache();
  await db.doc(`publicTagIndex/${publicTokenHash}`).set({ tagId, status: 'active', allowMaskedCalls: true });
  await db.doc(`tagRouting/${tagId}`).set({ tagId, ownerId, status: 'active' });
  await db.doc(`alerts/${alertId}`).set({ alertId, tagId, ownerId, status: 'new', createdAt: new Date() });
  await db.doc(`privateProfiles/${ownerId}`).set({ phone: '+919123456789' });
  const body = { publicToken, alertId, visitorPhone: '+919876543210', consent: true };
  const invalid = await fetch(`${baseUrl}/call-request`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, alertId: 'other_alert' }),
  });
  assert.equal(invalid.status, 404);
  const [first, second] = await Promise.all([1, 2].map(() => fetch(`${baseUrl}/call-request`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const responseBodies = await Promise.all([first.json(), second.json()]) as Array<{
    status?: string;
    consentVerification?: string;
    message?: string;
  }>;
  const newlyRecorded = responseBodies.filter((result) =>
    result.status === 'simulated' && /Mock masked call recorded;/i.test(result.message || '')
  );
  const alreadyRecorded = responseBodies.filter((result) =>
    result.status === 'simulated' && /already recorded/i.test(result.message || '')
  );
  assert.equal(newlyRecorded.length, 1, 'exactly one concurrent request must create the mock record');
  assert.equal(alreadyRecorded.length, 1, 'exactly one concurrent request must receive the duplicate response');
  const firstBody = responseBodies[0];
  assert.equal(firstBody.consentVerification, 'required');
  assert.match(firstBody.message || '', /consent is unverified/i);
  const id = notificationIdFor('exotel', alertId, 'masked_call');
  const saved = await db.doc(`notifications/${id}`).get();
  assert.equal(saved.get('executionMode'), 'mock');
  assert.equal(saved.get('status'), 'simulated');
  assert.equal(saved.get('recipientPhone'), undefined);
  assert.equal(saved.get('recipientReference'), undefined);
  assert.equal(saved.get('participantConsentStatus'), 'unverified');
  assert.equal(saved.get('providerCallId'), null);
  assert.equal(firstBody.consentVerification, 'required');
  assert.match(firstBody.message || '', /consent is unverified/i);
});

async function createMaskedCallRouteFixture(overrides: {
  routingOwnerId?: string;
  alertOwnerId?: string;
  alertTagId?: string;
  alertStatus?: string;
  alertCreatedAt?: Date;
  tagStatus?: string;
  allowMaskedCalls?: boolean;
} = {}) {
  const suffix = cryptoRandomSuffix();
  const publicToken = `call-check-${suffix}-${cryptoRandomSuffix()}`;
  const tagId = `tag_call_check_${suffix}`;
  const alertId = `alert_call_check_${suffix}`;
  const ownerId = overrides.routingOwnerId || `owner_call_check_${suffix}`;
  const publicTokenHash = createHash('sha256').update(publicToken).digest('hex');
  await db.doc('applicationSettings/feature_flags').set({ flags: { maskedCalling: true } }, { merge: true });
  invalidateFeatureFlagsCache();
  await Promise.all([
    db.doc(`publicTagIndex/${publicTokenHash}`).set({
      tagId, status: overrides.tagStatus || 'active', allowMaskedCalls: overrides.allowMaskedCalls !== false,
    }),
    db.doc(`tagRouting/${tagId}`).set({ tagId, ownerId, status: 'active' }),
    db.doc(`alerts/${alertId}`).set({
      alertId, tagId: overrides.alertTagId || tagId,
      ownerId: overrides.alertOwnerId || ownerId,
      status: overrides.alertStatus || 'new',
      createdAt: overrides.alertCreatedAt || new Date(),
    }),
    db.doc(`privateProfiles/${ownerId}`).set({ phone: '+919123456789' }),
  ]);
  return { publicToken, tagId, alertId, ownerId };
}

test('masked call rejects mismatched, transferred-owner, stale, closed, and inactive-tag alerts without writes', async () => {
  const tooOld = new Date(Date.now() - 15 * 60 * 1000 - 1000);
  const cases = [
    { name: 'alert owner mismatch', overrides: { alertOwnerId: 'different_owner' }, expectedStatus: 404 },
    { name: 'owner changed after alert', overrides: { routingOwnerId: 'new_owner', alertOwnerId: 'old_owner' }, expectedStatus: 404 },
    { name: 'alert tag mismatch', overrides: { alertTagId: 'different_tag' }, expectedStatus: 404 },
    { name: 'stale alert', overrides: { alertCreatedAt: tooOld }, expectedStatus: 404 },
    { name: 'closed alert', overrides: { alertStatus: 'resolved' }, expectedStatus: 404 },
    { name: 'inactive tag', overrides: { tagStatus: 'revoked' }, expectedStatus: 404 },
    { name: 'owner disabled calls', overrides: { allowMaskedCalls: false }, expectedStatus: 403 },
  ];
  for (const item of cases) {
    const fixture = await createMaskedCallRouteFixture(item.overrides);
    const response = await fetch(`${baseUrl}/call-request`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publicToken: fixture.publicToken, alertId: fixture.alertId,
        visitorPhone: '+919876543210', consent: true,
      }),
    });
    assert.equal(response.status, item.expectedStatus, item.name);
    assert.equal((await db.doc(`notifications/${notificationIdFor('exotel', fixture.alertId, 'masked_call')}`).get()).exists, false, item.name);
  }
});

test('masked call requires an explicit consent field and does not write for missing or false consent', async () => {
  const fixture = await createMaskedCallRouteFixture();
  for (const consent of [undefined, false]) {
    const response = await fetch(`${baseUrl}/call-request`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publicToken: fixture.publicToken, alertId: fixture.alertId,
        visitorPhone: '+919876543210', ...(consent === undefined ? {} : { consent }),
      }),
    });
    assert.equal(response.status, 400);
  }
  assert.equal((await db.doc(`notifications/${notificationIdFor('exotel', fixture.alertId, 'masked_call')}`).get()).exists, false);
});

test('HTTP masked call is rejected when the authoritative feature flag is disabled', async () => {
  const suffix = cryptoRandomSuffix();
  const publicToken = `call-disabled-${suffix}-${cryptoRandomSuffix()}`;
  const publicTokenHash = createHash('sha256').update(publicToken).digest('hex');
  const tagId = `tag_call_disabled_${suffix}`;
  const alertId = `alert_call_disabled_${suffix}`;
  const ownerId = `owner_call_disabled_${suffix}`;
  const settingsRef = db.doc('applicationSettings/feature_flags');
  const oldSettings = await settingsRef.get();
  await settingsRef.set({ flags: { maskedCalling: false } }, { merge: true });
  invalidateFeatureFlagsCache();
  await db.doc(`publicTagIndex/${publicTokenHash}`).set({ tagId, status: 'active', allowMaskedCalls: true });
  await db.doc(`tagRouting/${tagId}`).set({ tagId, ownerId, status: 'active' });
  await db.doc(`alerts/${alertId}`).set({ alertId, tagId, ownerId, status: 'new' });
  await db.doc(`privateProfiles/${ownerId}`).set({ phone: '+919123456789' });
  try {
    const response = await fetch(`${baseUrl}/call-request`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ publicToken, alertId, visitorPhone: '+919876543210', consent: true }),
    });
    assert.equal(response.status, 403);
    assert.match((await response.json() as { error?: string }).error || '', /Masked calling is disabled/);
    assert.equal((await db.doc(`notifications/${notificationIdFor('exotel', alertId, 'masked_call')}`).get()).exists, false);
  } finally {
    if (oldSettings.exists) await settingsRef.set(oldSettings.data() || {});
    else await settingsRef.delete();
    invalidateFeatureFlagsCache();
  }
});

test('provider ID attachment validates provider, kind, consent, conflicts, duplicates, and concurrency', async () => {
  const suffix = cryptoRandomSuffix();
  const seed = async (id: string, fields: Record<string, unknown>) => {
    await db.doc(`notifications/${id}`).set({
      notificationId: id, ownerId: 'owner_provider_attach_test', tagId: 'tag_provider_attach_test',
      alertId: `alert_${id}`, status: 'unknown', executionMode: 'provider', ...fields,
    });
  };
  await Promise.all([
    seed(`notification_attach_valid_${suffix}`, { provider: 'meta', providerMessageId: null }),
    seed(`notification_attach_wrong_provider_${suffix}`, { provider: 'msg91', providerMessageId: null }),
    seed(`notification_attach_wrong_kind_${suffix}`, { provider: 'meta', providerMessageId: null }),
    seed(`notification_attach_missing_consent_${suffix}`, { provider: 'exotel', providerCallId: null, participantConsentStatus: 'unverified' }),
    seed(`notification_attach_mock_${suffix}`, { provider: 'meta', executionMode: 'mock' }),
    seed(`notification_attach_duplicate_${suffix}`, { provider: 'meta', providerMessageId: null }),
    seed(`notification_attach_conflict_${suffix}`, { provider: 'meta', providerMessageId: null }),
    seed(`notification_attach_concurrent_same_${suffix}`, { provider: 'msg91', providerMessageId: null }),
    seed(`notification_attach_concurrent_race_${suffix}`, { provider: 'msg91', providerMessageId: null }),
    seed(`notification_attach_exotel_verified_${suffix}`, { provider: 'exotel', providerCallId: null, participantConsentStatus: 'verified' }),
  ]);
  const providerCall = (notificationId: string, provider: 'meta' | 'msg91' | 'exotel', providerId: string, idKind: 'message' | 'call') =>
    attachProviderId({ notificationId, provider, providerId, idKind });

  await assert.rejects(() => providerCall(`notification_missing_${suffix}`, 'meta', `missing_${suffix}`, 'message'), /not found/);
  await assert.rejects(() => providerCall(`notification_attach_mock_${suffix}`, 'meta', `mock_${suffix}`, 'message'), /Mock notifications/);
  await assert.rejects(() => providerCall(`notification_attach_wrong_provider_${suffix}`, 'meta', `wrong_provider_${suffix}`, 'message'), /does not match the notification provider/);
  await assert.rejects(() => providerCall(`notification_attach_wrong_kind_${suffix}`, 'meta', `wrong_kind_${suffix}`, 'call'), /ID kind/);
  await assert.rejects(() => providerCall(`notification_attach_missing_consent_${suffix}`, 'exotel', `unverified_${suffix}`, 'call'), /server-verified participant consent/);

  const validId = `wamid_${suffix}`;
  await providerCall(`notification_attach_valid_${suffix}`, 'meta', validId, 'message');
  await providerCall(`notification_attach_valid_${suffix}`, 'meta', validId, 'message');
  const validRecord = await db.doc(`notifications/notification_attach_valid_${suffix}`).get();
  assert.equal(validRecord.get('providerMessageId'), validId);
  assert.equal((await db.doc(`notificationProviderIds/${notificationProviderMapId('meta', validId)}`).get()).get('notificationId'), `notification_attach_valid_${suffix}`);

  const duplicateId = `duplicate_${suffix}`;
  await providerCall(`notification_attach_duplicate_${suffix}`, 'meta', duplicateId, 'message');
  await assert.rejects(() => providerCall(`notification_attach_duplicate_${suffix}`, 'meta', `different_${suffix}`, 'message'), /different provider identifier/);

  const sharedId = `shared_${suffix}`;
  await db.doc(`notificationProviderIds/${notificationProviderMapId('meta', sharedId)}`).set({
    provider: 'meta', providerId: sharedId, notificationId: `other_notification_${suffix}`,
  });
  await assert.rejects(() => providerCall(`notification_attach_conflict_${suffix}`, 'meta', sharedId, 'message'), /already linked/);

  const sameNotification = `notification_attach_concurrent_same_${suffix}`;
  const sameId = `msg91_same_${suffix}`;
  await Promise.all([
    providerCall(sameNotification, 'msg91', sameId, 'message'),
    providerCall(sameNotification, 'msg91', sameId, 'message'),
  ]);
  assert.equal((await db.doc(`notifications/${sameNotification}`).get()).get('providerMessageId'), sameId);

  const raceNotification = `notification_attach_concurrent_race_${suffix}`;
  const raceResults = await Promise.allSettled([
    providerCall(raceNotification, 'msg91', `race_a_${suffix}`, 'message'),
    providerCall(raceNotification, 'msg91', `race_b_${suffix}`, 'message'),
  ]);
  assert.equal(raceResults.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(raceResults.filter((result) => result.status === 'rejected').length, 1);
  const raced = await db.doc(`notifications/${raceNotification}`).get();
  const attached = raced.get('providerMessageId');
  assert.ok(attached === `race_a_${suffix}` || attached === `race_b_${suffix}`);
  assert.equal((await db.collection('notificationProviderIds').where('notificationId', '==', raceNotification).get()).size, 1);

  await providerCall(`notification_attach_exotel_verified_${suffix}`, 'exotel', `call_${suffix}`, 'call');
  assert.equal((await db.doc(`notifications/notification_attach_exotel_verified_${suffix}`).get()).get('providerCallId'), `call_${suffix}`);
});

test('Meta webhook verification returns the exact challenge only for a valid subscription request', async () => {
  const oldVerifyToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  const verifyToken = 'emulator-meta-webhook-verify-token';
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = verifyToken;
  const getVerification = (params: Record<string, string>) => {
    const query = new URLSearchParams(params);
    return fetch(`${baseUrl}/webhooks/notifications/meta?${query.toString()}`);
  };

  try {
    const challenge = 'exact-meta-challenge-012345';
    const valid = await getVerification({
      'hub.mode': 'subscribe',
      'hub.verify_token': verifyToken,
      'hub.challenge': challenge,
    });
    assert.equal(valid.status, 200);
    assert.match(valid.headers.get('content-type') || '', /^text\/plain/);
    assert.equal(await valid.text(), challenge);

    assert.equal((await getVerification({
      'hub.verify_token': verifyToken,
      'hub.challenge': challenge,
    })).status, 403, 'missing mode is rejected');
    assert.equal((await getVerification({
      'hub.mode': 'unsubscribe',
      'hub.verify_token': verifyToken,
      'hub.challenge': challenge,
    })).status, 403, 'incorrect mode is rejected');
    assert.equal((await getVerification({
      'hub.mode': 'subscribe',
      'hub.challenge': challenge,
    })).status, 403, 'missing request verification token is rejected');
    assert.equal((await getVerification({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'incorrect-emulator-token',
      'hub.challenge': challenge,
    })).status, 403, 'incorrect request verification token is rejected');
    assert.equal((await getVerification({
      'hub.mode': 'subscribe',
      'hub.verify_token': verifyToken,
      'hub.challenge': '',
    })).status, 400, 'empty challenge is rejected');
    assert.equal((await getVerification({
      'hub.mode': 'subscribe',
      'hub.verify_token': verifyToken,
    })).status, 400, 'missing challenge is rejected');

    delete process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    assert.equal((await getVerification({
      'hub.mode': 'subscribe',
      'hub.verify_token': verifyToken,
      'hub.challenge': challenge,
    })).status, 403, 'missing configured verification token is rejected');
  } finally {
    if (oldVerifyToken === undefined) delete process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    else process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = oldVerifyToken;
  }
});

test('Meta callback rejects missing signature and applies valid raw-body HMAC events idempotently', async () => {
  const oldSecret = process.env.META_WHATSAPP_APP_SECRET;
  process.env.META_WHATSAPP_APP_SECRET = 'test-only-meta-app-secret';
  const notificationId = `notification_meta_${cryptoRandomSuffix()}`;
  const providerId = `wamid.${cryptoRandomSuffix()}`;
  const timestamp = '1796090000';
  const rawBody = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: providerId, status: 'delivered', timestamp }] } }] }] });
  const signature = `sha256=${createHmac('sha256', process.env.META_WHATSAPP_APP_SECRET).update(rawBody).digest('hex')}`;
  await db.doc(`notifications/${notificationId}`).set({ notificationId, ownerId: 'owner_callback_test', provider: 'meta', executionMode: 'provider', status: 'accepted', providerMessageId: providerId });
  await db.doc(`notificationProviderIds/${notificationProviderMapId('meta', providerId)}`).set({ provider: 'meta', providerId, notificationId });
  try {
    const missing = await fetch(`${baseUrl}/webhooks/notifications/meta`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: rawBody,
    });
    assert.equal(missing.status, 401);
    const invalid = await fetch(`${baseUrl}/webhooks/notifications/meta`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=bad' }, body: rawBody,
    });
    assert.equal(invalid.status, 401);
    const send = () => fetch(`${baseUrl}/webhooks/notifications/meta`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: rawBody,
    });
    const [one, two] = await Promise.all([send(), send()]);
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal((await db.doc(`notifications/${notificationId}`).get()).get('status'), 'delivered');
    const eventId = notificationCallbackEventId('meta', `${providerId}:delivered:${timestamp}`);
    assert.equal((await db.doc(`notificationCallbackEvents/${eventId}`).get()).exists, true);
    await applyProviderStatus({
      provider: 'meta', providerId, eventIdentity: `${providerId}:late-failure:${timestamp}`,
      status: 'failed', safeRawStatus: 'failed',
    });
    assert.equal((await db.doc(`notifications/${notificationId}`).get()).get('status'), 'delivered');
  } finally {
    if (oldSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = oldSecret;
  }
});

test('Meta callback acknowledges signed empty and unsupported events without processing', async () => {
  const oldSecret = process.env.META_WHATSAPP_APP_SECRET;
  const appSecret = 'test-only-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = appSecret;
  const events = [
    { name: 'empty event', body: JSON.stringify({ entry: [] }) },
    {
      name: 'unsupported inbound message event',
      body: JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: { messages: [] } }] }],
      }),
    },
  ];
  try {
    for (const event of events) {
      const signature = `sha256=${createHmac('sha256', appSecret).update(event.body).digest('hex')}`;
      const response = await fetch(`${baseUrl}/webhooks/notifications/meta`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body: event.body,
      });
      assert.equal(response.status, 200, event.name);
      assert.deepEqual(await response.json(), { received: true, processed: 0 }, event.name);
    }
  } finally {
    if (oldSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = oldSecret;
  }
});

test('Meta callback rejects malformed signed JSON and event structures', async () => {
  const oldSecret = process.env.META_WHATSAPP_APP_SECRET;
  const appSecret = 'test-only-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = appSecret;
  const malformedBodies = [
    '{"entry":',
    JSON.stringify({ entry: [{ changes: 'not-an-array' }] }),
    JSON.stringify({ entry: [{ changes: [{ value: { statuses: [null] } }] }] }),
  ];
  try {
    for (const body of malformedBodies) {
      const signature = `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
      const response = await fetch(`${baseUrl}/webhooks/notifications/meta`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body,
      });
      assert.equal(response.status, 400, `expected malformed callback body to be rejected: ${body}`);
    }
  } finally {
    if (oldSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = oldSecret;
  }
});

test('Meta callback for an unknown provider message ID does not update another notification', async () => {
  const oldSecret = process.env.META_WHATSAPP_APP_SECRET;
  const appSecret = 'test-only-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = appSecret;
  const suffix = cryptoRandomSuffix();
  const notificationId = `notification_meta_unmatched_${suffix}`;
  const expectedProviderId = `wamid.expected_${suffix}`;
  const unknownProviderId = `wamid.unknown_${suffix}`;
  const timestamp = '1796090001';
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{
    id: unknownProviderId, status: 'delivered', timestamp,
  }] } }] }] });
  const signature = `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
  await db.doc(`notifications/${notificationId}`).set({
    notificationId,
    ownerId: 'owner_callback_test',
    provider: 'meta',
    executionMode: 'provider',
    status: 'accepted',
    providerMessageId: expectedProviderId,
  });
  await db.doc(`notificationProviderIds/${notificationProviderMapId('meta', expectedProviderId)}`).set({
    provider: 'meta', providerId: expectedProviderId, notificationId,
  });

  try {
    const response = await fetch(`${baseUrl}/webhooks/notifications/meta`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true, processed: 1 });
    assert.equal((await db.doc(`notifications/${notificationId}`).get()).get('status'), 'accepted');
    assert.equal((await db.doc(`notificationCallbackEvents/${notificationCallbackEventId('meta', `${unknownProviderId}:delivered:${timestamp}`)}`).get()).exists, false);
  } finally {
    if (oldSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = oldSecret;
  }
});

test('MSG91 and Exotel status callbacks require configured token and source controls', async () => {
  const oldMsgToken = process.env.MSG91_CALLBACK_TOKEN;
  const oldMsgIps = process.env.MSG91_CALLBACK_ALLOWED_IPS;
  const oldExotelToken = process.env.EXOTEL_CALLBACK_TOKEN;
  const oldExotelIps = process.env.EXOTEL_CALLBACK_ALLOWED_IPS;
  const oldCallbackIpMode = process.env.CARPING_CALLBACK_IP_MODE;
  process.env.MSG91_CALLBACK_TOKEN = 'test-only-msg91-callback-token';
  process.env.MSG91_CALLBACK_ALLOWED_IPS = '127.0.0.1';
  process.env.EXOTEL_CALLBACK_TOKEN = 'test-only-exotel-callback-token';
  process.env.EXOTEL_CALLBACK_ALLOWED_IPS = '127.0.0.1';
  process.env.CARPING_CALLBACK_IP_MODE = 'direct_peer';
  const msgId = `notification_msg91_${cryptoRandomSuffix()}`;
  const msgProviderId = `msg91-${cryptoRandomSuffix()}`;
  const callId = `notification_exotel_${cryptoRandomSuffix()}`;
  const callProviderId = `exotel-${cryptoRandomSuffix()}`;
  const secondCallId = `notification_exotel_${cryptoRandomSuffix()}`;
  const secondCallProviderId = `exotel-${cryptoRandomSuffix()}`;
  await db.doc(`notifications/${msgId}`).set({ notificationId: msgId, ownerId: 'owner_callback_test', provider: 'msg91', executionMode: 'provider', status: 'accepted', providerMessageId: msgProviderId });
  await db.doc(`notificationProviderIds/${notificationProviderMapId('msg91', msgProviderId)}`).set({ provider: 'msg91', providerId: msgProviderId, notificationId: msgId });
  await db.doc(`notifications/${callId}`).set({ notificationId: callId, ownerId: 'owner_callback_test', provider: 'exotel', executionMode: 'provider', status: 'initiated', providerCallId: callProviderId });
  await db.doc(`notificationProviderIds/${notificationProviderMapId('exotel', callProviderId)}`).set({ provider: 'exotel', providerId: callProviderId, notificationId: callId });
  await db.doc(`notifications/${secondCallId}`).set({ notificationId: secondCallId, ownerId: 'owner_callback_test', provider: 'exotel', executionMode: 'provider', status: 'initiated', providerCallId: secondCallProviderId });
  await db.doc(`notificationProviderIds/${notificationProviderMapId('exotel', secondCallProviderId)}`).set({ provider: 'exotel', providerId: secondCallProviderId, notificationId: secondCallId });
  try {
    const invalid = await fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-callback-token-123' }, body: JSON.stringify({ requestId: msgProviderId, status: '1' }),
    });
    assert.equal(invalid.status, 401);
    process.env.MSG91_CALLBACK_ALLOWED_IPS = '10.0.0.2';
    const wrongSource = await fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-only-msg91-callback-token', 'x-forwarded-for': '10.0.0.2' }, body: JSON.stringify({ requestId: msgProviderId, status: '1' }),
    });
    assert.equal(wrongSource.status, 401);
    process.env.MSG91_CALLBACK_ALLOWED_IPS = '127.0.0.1';
    const msgHeaders = { 'content-type': 'application/json', authorization: 'Bearer test-only-msg91-callback-token' };
    const malformed = await fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: msgHeaders, body: JSON.stringify({ data: '{not-json' }),
    });
    assert.equal(malformed.status, 400);
    const unsupported = await fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: msgHeaders, body: JSON.stringify({ unsupported: true }),
    });
    assert.equal(unsupported.status, 400);
    const unmatched = await fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: msgHeaders, body: JSON.stringify({ requestId: `unmatched-${cryptoRandomSuffix()}`, status: '1' }),
    });
    assert.equal(unmatched.status, 200);
    assert.equal((await unmatched.json() as { processed: number }).processed, 1);
    const sendSmsCallback = () => fetch(`${baseUrl}/webhooks/notifications/msg91`, {
      method: 'POST', headers: msgHeaders, body: JSON.stringify({ requestId: msgProviderId, status: '1', date: '2026-12-01 10:00:00' }),
    });
    const [smsOne, smsTwo] = await Promise.all([sendSmsCallback(), sendSmsCallback()]);
    assert.equal(smsOne.status, 200);
    assert.equal(smsTwo.status, 200);
    assert.equal((await db.doc(`notifications/${msgId}`).get()).get('status'), 'delivered');
    assert.equal((await db.doc(`notificationCallbackEvents/${notificationCallbackEventId('msg91', `${msgProviderId}:1:2026-12-01 10:00:00`)}`).get()).exists, true);
    const callHeaders = { 'content-type': 'application/json', authorization: 'Bearer wrong-exotel-callback-token-123' };
    const invalidCall = await fetch(`${baseUrl}/webhooks/notifications/exotel`, {
      method: 'POST', headers: callHeaders, body: JSON.stringify({ CallSid: callProviderId, Status: 'completed' }),
    });
    assert.equal(invalidCall.status, 401);
    process.env.EXOTEL_CALLBACK_ALLOWED_IPS = '10.0.0.2';
    const wrongCallSource = await fetch(`${baseUrl}/webhooks/notifications/exotel`, {
      method: 'POST', headers: { ...callHeaders, authorization: 'Bearer test-only-exotel-callback-token', 'x-forwarded-for': '10.0.0.2' }, body: JSON.stringify({ CallSid: callProviderId, Status: 'completed' }),
    });
    assert.equal(wrongCallSource.status, 401);
    process.env.EXOTEL_CALLBACK_ALLOWED_IPS = '127.0.0.1';
    const authenticatedCallHeaders = { ...callHeaders, authorization: 'Bearer test-only-exotel-callback-token' };
    const sendCallCallback = (payload: Record<string, unknown>) => fetch(`${baseUrl}/webhooks/notifications/exotel`, {
      method: 'POST', headers: authenticatedCallHeaders, body: JSON.stringify(payload),
    });
    const missingCallId = await sendCallCallback({ Status: 'completed', DateUpdated: '2026-12-01 10:01:00' });
    assert.equal(missingCallId.status, 400);
    const invalidCallId = await sendCallCallback({ CallSid: { invalid: true }, Status: 'completed', DateUpdated: '2026-12-01 10:01:00' });
    assert.equal(invalidCallId.status, 400);
    const unknownCallId = `unmapped-${cryptoRandomSuffix()}`;
    const unmatchedCall = await sendCallCallback({ CallSid: unknownCallId, Status: 'completed', DateUpdated: '2026-12-01 10:01:00' });
    assert.equal(unmatchedCall.status, 200);
    assert.equal((await unmatchedCall.json() as { result: string }).result, 'unmatched');
    assert.equal((await db.doc(`notifications/${callId}`).get()).get('status'), 'initiated');
    assert.equal((await db.doc(`notifications/${secondCallId}`).get()).get('status'), 'initiated');
    assert.equal((await db.doc(`notificationCallbackEvents/${notificationCallbackEventId('exotel', exotelCallbackEventIdentity(unknownCallId, 'completed', '2026-12-01 10:01:00'))}`).get()).exists, false);

    const timestamp = '2026-12-01 10:01:00';
    const sendFirstCallRinging = () => sendCallCallback({ CallSid: callProviderId, Status: 'ringing', DateUpdated: timestamp });
    const [ringingCall, duplicateRingingCall] = await Promise.all([sendFirstCallRinging(), sendFirstCallRinging()]);
    assert.equal(ringingCall.status, 200);
    assert.equal(duplicateRingingCall.status, 200);
    const ringingResults = await Promise.all([ringingCall.json(), duplicateRingingCall.json()]) as Array<{ result: string }>;
    assert.deepEqual(ringingResults.map((result) => result.result).sort(), ['duplicate', 'updated']);
    const completedCall = await sendCallCallback({ CallSid: callProviderId, Status: 'completed', DateUpdated: timestamp });
    assert.equal(completedCall.status, 200);
    assert.equal((await completedCall.json() as { result: string }).result, 'updated');
    const secondCall = await sendCallCallback({ CallSid: secondCallProviderId, Status: 'completed', DateUpdated: timestamp });
    assert.equal(secondCall.status, 200);
    assert.equal((await secondCall.json() as { result: string }).result, 'updated');
    assert.equal((await db.doc(`notifications/${callId}`).get()).get('status'), 'completed');
    assert.equal((await db.doc(`notifications/${secondCallId}`).get()).get('status'), 'completed');
    for (const [providerId, status] of [
      [callProviderId, 'ringing'],
      [callProviderId, 'completed'],
      [secondCallProviderId, 'completed'],
    ]) {
      const eventIdentity = exotelCallbackEventIdentity(providerId, status, timestamp);
      assert.equal((await db.doc(`notificationCallbackEvents/${notificationCallbackEventId('exotel', eventIdentity)}`).get()).exists, true);
    }
  } finally {
    if (oldMsgToken === undefined) delete process.env.MSG91_CALLBACK_TOKEN; else process.env.MSG91_CALLBACK_TOKEN = oldMsgToken;
    if (oldMsgIps === undefined) delete process.env.MSG91_CALLBACK_ALLOWED_IPS; else process.env.MSG91_CALLBACK_ALLOWED_IPS = oldMsgIps;
    if (oldExotelToken === undefined) delete process.env.EXOTEL_CALLBACK_TOKEN; else process.env.EXOTEL_CALLBACK_TOKEN = oldExotelToken;
    if (oldExotelIps === undefined) delete process.env.EXOTEL_CALLBACK_ALLOWED_IPS; else process.env.EXOTEL_CALLBACK_ALLOWED_IPS = oldExotelIps;
    if (oldCallbackIpMode === undefined) delete process.env.CARPING_CALLBACK_IP_MODE; else process.env.CARPING_CALLBACK_IP_MODE = oldCallbackIpMode;
  }
});
