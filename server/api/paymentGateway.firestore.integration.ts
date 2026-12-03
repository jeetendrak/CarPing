import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express, { type Request } from 'express';
import { after, before, test } from 'node:test';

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
let server: Server | undefined;
let baseUrl = '';

before(async () => {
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
    },
  }, { merge: true });
  await db.doc('applicationSettings/payment_gateways').set({
    activeGatewayId: 'razorpay',
    gateways: {
      razorpay: { enabled: true, mode: 'sandbox', publicConfig: { keyId: 'rzp_test_emulator_key' } },
      cashfree: { enabled: true, mode: 'sandbox', publicConfig: { appId: 'cf_emulator_app' } },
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
  app.use('/production-api', createApiRouter({ carPingEnvironment: 'production' }));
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

test('HTTP staging Redis diagnostic requires authentication and Super Admin authorization', async () => {
  const previousRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL; // Ensure this auth test cannot connect to any Redis backend.
  const request = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command: 'FLUSHALL', key: 'caller-controlled', script: 'return 1' }),
  };
  try {
    const anonymous = await fetch(`${baseUrl}/admin/diagnostics/rate-limit-redis`, request);
    assert.equal(anonymous.status, 401);

    const ordinaryAdmin = await fetch(`${baseUrl}/admin/diagnostics/rate-limit-redis`, {
      ...request,
      headers: { ...request.headers, authorization: `Bearer ${createIdToken('emulator-ordinary-admin')}` },
    });
    assert.equal(ordinaryAdmin.status, 403);

    const superAdmin = await fetch(`${baseUrl}/admin/diagnostics/rate-limit-redis`, {
      ...request,
      headers: { ...request.headers, authorization: `Bearer ${createIdToken('emulator-super-admin')}` },
    });
    const responseText = await superAdmin.text();
    assert.equal(superAdmin.status, 503, responseText);
    assert.equal(responseText.includes('caller-controlled'), false);
    assert.equal(responseText.includes('FLUSHALL'), false);
    assert.equal(responseText.includes('return 1'), false);
    const result = JSON.parse(responseText) as { diagnosticId?: string; passed?: boolean; checks?: Record<string, boolean> };
    assert.match(result.diagnosticId || '', /^rld_[0-9a-f-]{36}$/);
    assert.equal(result.passed, false);
    assert.deepEqual(Object.keys(result.checks || {}).sort(), [
      'backendReady', 'connectionsClosed', 'counterSequence', 'independentConnections', 'keyCleanup', 'ttlValid',
    ]);
  } finally {
    if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousRedisUrl;
  }
});

test('Redis diagnostic route is not registered in a production API router', async () => {
  const productionUrl = `${new URL(baseUrl).origin}/production-api/admin/diagnostics/rate-limit-redis`;
  const response = await fetch(productionUrl, { method: 'POST' });
  assert.equal(response.status, 404);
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
  signatureOverride?: string
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const signature = signatureOverride ?? createHmac('sha256', WEBHOOK_SECRET)
    .update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return fetch(`${baseUrl}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': signature,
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

function razorpayCapturedPayload(
  orderId: string,
  providerOrderId: string,
  providerPaymentId: string,
  currency = 'INR',
  amount = 14900,
  status = 'captured',
) {
  return {
    event: 'payment.captured',
    payload: {
      payment: { entity: {
        id: providerPaymentId,
        order_id: providerOrderId,
        amount,
        currency,
        status,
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
  const duplicateResponse = await postRazorpayWebhook(
    razorpayFailedPayload(orderId, providerOrderId, providerPaymentId)
  );
  assert.equal(duplicateResponse.status, 200, await duplicateResponse.text());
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

test('HTTP Razorpay webhook rejects captured amount mismatch without fulfilling the order', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_amount_${suffix}`;
  const providerOrderId = `order_emulator_amount_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayCapturedPayload(orderId, providerOrderId, `pay_amount_${suffix}`, 'INR', 14800),
  );
  assert.equal(response.status, 400);
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 0);
});

test('HTTP Razorpay pending payment callback cannot fulfill or activate an order', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_pending_payment_${suffix}`;
  const providerOrderId = `order_emulator_pending_payment_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);

  const response = await postRazorpayWebhook(
    razorpayCapturedPayload(orderId, providerOrderId, `pay_pending_${suffix}`, 'INR', 14900, 'authorized'),
  );
  assert.equal(response.status, 400);
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'pending');
  assert.equal(savedOrder.data()?.fulfilmentStatus, 'pending');
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 0);
});

test('HTTP Razorpay captured webhook replay is idempotent', async () => {
  const suffix = cryptoRandomSuffix();
  const orderId = `ord_emulator_replay_${suffix}`;
  const providerOrderId = `order_emulator_replay_${suffix}`;
  const providerPaymentId = `pay_emulator_replay_${suffix}`;
  await createPendingRazorpayOrder(orderId, providerOrderId);
  const payload = razorpayCapturedPayload(orderId, providerOrderId, providerPaymentId);

  const first = await postRazorpayWebhook(payload);
  const replay = await postRazorpayWebhook(payload);
  assert.equal(first.status, 200, await first.text());
  assert.equal(replay.status, 200, await replay.text());
  const savedOrder = await db.doc(`orders/${orderId}`).get();
  assert.equal(savedOrder.data()?.paymentStatus, 'paid');
  assert.equal(savedOrder.data()?.verifiedProviderPaymentId, providerPaymentId);
  assert.equal((await db.collection('qrTags').where('orderId', '==', orderId).get()).size, 1);
});

function cryptoRandomSuffix(): string {
  return Math.random().toString(36).slice(2, 12);
}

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
  assert.equal(first.status, 200, await first.text());
  assert.equal(second.status, 200, await second.text());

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
});
