import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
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

const { getAdminDb, firebaseConfig } = await import('../configuration/firebaseConfig.ts');
if (firebaseConfig.projectId !== TEST_PROJECT_ID) {
  throw new Error(`Unsafe test project ID: ${firebaseConfig.projectId}`);
}
const db = getAdminDb() as NonNullable<ReturnType<typeof getAdminDb>>;
if (!db) {
  throw new Error('Firebase Admin Firestore did not connect to the emulator. REST fallback is forbidden in this test.');
}
const { createApiRouter } = await import('./routes.ts');

const CERT_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const KEY_ID = 'carping-emulator-test-key';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const mockedExternalJson = new Map<string, unknown>();
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
  if (url === CERT_URL) {
    return new Response(JSON.stringify({ [KEY_ID]: publicKeyPem }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
    });
  }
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
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    sub: uid,
    iat: now,
    exp: now + 3600,
    email: `${uid}@carping-emulator.test`,
    email_verified: true,
  })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
}

const WEBHOOK_SECRET = 'local-emulator-only-razorpay-webhook-secret';
const CREDENTIAL_VERSION_ID = 'razorpay-emulator-version-v1';
const SECRET_KEY_SENTINEL = 'local-emulator-only-secret-must-not-leak';
let server: Server | undefined;
let baseUrl = '';

before(async () => {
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
    },
  }, { merge: true });
  await db.doc('applicationSettings/payment_gateways').set({
    activeGatewayId: 'razorpay',
    gateways: { razorpay: { enabled: true, mode: 'sandbox', publicConfig: { keyId: 'rzp_test_emulator_key' } } },
  }, { merge: true });

  const app = express();
  app.use(express.json({
    verify: (req, _res, buffer) => {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
  }));
  app.use('/api', createApiRouter());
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

async function postRazorpayWebhook(payload: Record<string, unknown>): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const signature = createHmac('sha256', WEBHOOK_SECRET).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  return fetch(`${baseUrl}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature },
    body: rawBody,
  });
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