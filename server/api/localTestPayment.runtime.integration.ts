import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { after, before, test } from 'node:test';
import type { LocalTestPaymentRuntime } from '../services/localTestPayment.ts';

const TEST_PROJECT_ID = 'demo-carping-phase4';
const FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const AUTH_EMULATOR_HOST = '127.0.0.1:9099';

process.env.NODE_ENV = 'development';
process.env.CARPING_ENV = 'development';
process.env.GCLOUD_PROJECT = TEST_PROJECT_ID;
process.env.FIREBASE_EMULATOR_PROJECT_ID = TEST_PROJECT_ID;
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;

const fixtureSuffix = `${process.pid}_${Date.now()}`;
const ownerUid = `ltp_owner_${fixtureSuffix}`;
const wrongOwnerUid = `ltp_wrong_owner_${fixtureSuffix}`;
const vehicleId = `ltp_vehicle_${fixtureSuffix}`;
const wrongVehicleId = `ltp_vehicle_wrong_${fixtureSuffix}`;
const pendingTagId = `ltp_pending_${fixtureSuffix}`;
const activatedTagId = `ltp_activated_${fixtureSuffix}`;
const unrelatedTagId = `ltp_unrelated_${fixtureSuffix}`;

const {
  getAdminDb,
  getAdminAuth,
  firebaseConfig,
  verifyFirebaseIdToken,
} = await import('../configuration/firebaseConfig.ts');
if (firebaseConfig.projectId !== TEST_PROJECT_ID) {
  throw new Error(`Unsafe test project ID: ${firebaseConfig.projectId}`);
}
const db = getAdminDb();
const adminAuth = getAdminAuth();
if (!db || !adminAuth) {
  throw new Error('Focused local test-payment validation requires both local emulator Admin SDKs.');
}
const { createApiRouter } = await import('./routes.ts');
const {
  assertLocalTestPaymentRuntime,
  isLocalTestPaymentRuntime,
  LOCAL_TEST_AUTH_EMULATOR,
  LOCAL_TEST_FIRESTORE_EMULATOR,
  LOCAL_TEST_PAYMENT_PROJECT_ID,
  localTestOrderId,
  localTestProviderOrderId,
  localTestProviderPaymentId,
  LocalTestPaymentError,
} = await import('../services/localTestPayment.ts');

function createIdToken(uid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    sub: uid,
    user_id: uid,
    iat: now,
    auth_time: now,
    exp: now + 3600,
    email: `${uid}@carping-emulator.test`,
    email_verified: true,
    firebase: { sign_in_provider: 'custom', identities: { email: [`${uid}@carping-emulator.test`] } },
  })).toString('base64url');
  return `${header}.${payload}.`;
}

async function ensureAuthUser(uid: string): Promise<void> {
  try {
    await adminAuth!.getUser(uid);
  } catch (error) {
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    await adminAuth!.createUser({
      uid,
      email: `${uid}@carping-emulator.test`,
      emailVerified: true,
    });
  }
}

function runtime(overrides: Partial<LocalTestPaymentRuntime> = {}): LocalTestPaymentRuntime {
  return {
    nodeEnvironment: 'development',
    carpingEnvironment: 'development',
    projectId: LOCAL_TEST_PAYMENT_PROJECT_ID,
    firestoreEmulatorHost: LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: LOCAL_TEST_AUTH_EMULATOR,
    firestoreDatabaseId: '(default)',
    adminFirestoreProjectId: LOCAL_TEST_PAYMENT_PROJECT_ID,
    adminAuthProjectId: LOCAL_TEST_PAYMENT_PROJECT_ID,
    firestore: { async listCollections() { return []; } },
    auth: { async getUser(uid) { return { uid, emailVerified: true }; } },
    ...overrides,
  };
}

let server: Server | undefined;
let baseUrl = '';
const fixtureDocRefs: Array<{ delete(): Promise<unknown> }> = [];
const originalFetch = globalThis.fetch.bind(globalThis);
let externalFetchCount = 0;

before(async () => {
  await Promise.all([
    ensureAuthUser(ownerUid),
    ensureAuthUser(wrongOwnerUid),
  ]);
  await verifyFirebaseIdToken(createIdToken(ownerUid));

  await db.doc(`vehicles/${vehicleId}`).set({
    vehicleId,
    ownerId: ownerUid,
    vehicleType: 'car',
    brand: 'CarPing',
    model: 'Local Test',
    registrationNumber: `LTP-${fixtureSuffix.slice(-8)}`,
    status: 'active',
  });
  fixtureDocRefs.push(db.doc(`vehicles/${vehicleId}`));

  await db.doc(`vehicles/${wrongVehicleId}`).set({
    vehicleId: wrongVehicleId,
    ownerId: wrongOwnerUid,
    vehicleType: 'car',
    brand: 'CarPing',
    model: 'Wrong Owner',
    registrationNumber: `LTP-W-${fixtureSuffix.slice(-8)}`,
    status: 'active',
  });
  fixtureDocRefs.push(db.doc(`vehicles/${wrongVehicleId}`));

  await db.doc(`qrTags/${pendingTagId}`).set({
    tagId: pendingTagId,
    ownerId: ownerUid,
    tagType: 'digital',
    paymentStatus: 'pending',
    status: 'temporarily_disabled',
    vehicleId,
    publicToken: `ltp-public-${fixtureSuffix}`,
    publicTokenHash: 'a'.repeat(64),
  });
  fixtureDocRefs.push(db.doc(`qrTags/${pendingTagId}`));

  await db.doc(`qrTags/${activatedTagId}`).set({
    tagId: activatedTagId,
    ownerId: ownerUid,
    tagType: 'digital',
    paymentStatus: 'paid',
    status: 'active',
    vehicleId,
    publicToken: `ltp-active-${fixtureSuffix}`,
    publicTokenHash: 'b'.repeat(64),
  });
  fixtureDocRefs.push(db.doc(`qrTags/${activatedTagId}`));

  await db.doc(`qrTags/${unrelatedTagId}`).set({
    tagId: unrelatedTagId,
    ownerId: ownerUid,
    tagType: 'physical_car',
    paymentStatus: 'pending',
    status: 'pending_activation',
    vehicleId,
    publicToken: `ltp-unrelated-${fixtureSuffix}`,
    publicTokenHash: 'c'.repeat(64),
  });
  fixtureDocRefs.push(db.doc(`qrTags/${unrelatedTagId}`));

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    if (baseUrl && url.startsWith(`${new URL(baseUrl).origin}/`)) {
      return originalFetch(input, init);
    }
    externalFetchCount += 1;
    throw new Error(`Blocked unexpected outbound fetch: ${url}`);
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind integration test server.');
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
  }
  globalThis.fetch = originalFetch;

  const orderId = localTestOrderId(ownerUid, pendingTagId);
  fixtureDocRefs.push(
    db.doc(`orders/${orderId}`),
    db.doc(`payments/tst_${createHash('sha256').update(`carping-local-test-payment:v1\0${orderId}\0${localTestProviderPaymentId(orderId)}`).digest('hex').slice(0, 40)}`),
    db.doc(`paymentFulfilmentClaims/tst_${createHash('sha256').update(`carping-local-test-payment:v1\0${orderId}\0${localTestProviderPaymentId(orderId)}`).digest('hex').slice(0, 40)}`),
    db.doc(`auditLogs/local_test_payment_${createHash('sha256').update(orderId).digest('hex').slice(0, 40)}`),
  );
  await Promise.all(fixtureDocRefs.map((ref) => ref.delete()));
  await Promise.all([ownerUid, wrongOwnerUid].map(async (uid) => {
    try {
      await adminAuth!.deleteUser(uid);
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
  }));
});

async function postPayment(tagId: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`${baseUrl}/local-test/payments/qr/${tagId}`, {
    method: 'POST',
    headers,
  });
}

test('authorized owner payment fulfills and replay returns only one entitlement', async () => {
  const ownerToken = createIdToken(ownerUid);
  const verified = await verifyFirebaseIdToken(ownerToken);
  assert.equal(verified.uid, ownerUid);

  const first = await postPayment(pendingTagId, ownerToken);
  assert.equal(first.status, 200);
  const firstBody = await first.json() as Record<string, unknown>;
  assert.equal(firstBody.success, true);
  assert.equal(firstBody.paymentStatus, 'paid');
  assert.equal(firstBody.status, 'active');

  const tag = await db.doc(`qrTags/${pendingTagId}`).get();
  const tagData = tag.data() as Record<string, unknown>;
  assert.equal(tagData.ownerId, ownerUid);
  assert.equal(tagData.paymentStatus, 'paid');
  assert.equal(tagData.status, 'active');

  const replay = await postPayment(pendingTagId, ownerToken);
  assert.equal(replay.status, 200);
  const replayBody = await replay.json() as Record<string, unknown>;
  assert.equal(replayBody.alreadyPaid, true);

  const orderId = localTestOrderId(ownerUid, pendingTagId);
  assert.equal((await db.doc(`orders/${orderId}`).get()).exists, true);
});

test('unauthenticated, wrong-owner, invalid and unrelated QR requests are rejected', async () => {
  const noAuth = await postPayment(pendingTagId);
  assert.equal(noAuth.status, 401);

  const wrongOwner = await postPayment(pendingTagId, createIdToken(wrongOwnerUid));
  assert.equal(wrongOwner.status, 404);

  const invalid = await postPayment('bad!tag', createIdToken(ownerUid));
  assert.equal(invalid.status, 400);

  const activated = await postPayment(activatedTagId, createIdToken(ownerUid));
  assert.equal(activated.status, 404);

  const unrelated = await postPayment(unrelatedTagId, createIdToken(ownerUid));
  assert.equal(unrelated.status, 404);
});

test('wrong project, staging, production and unavailable emulator runtimes are rejected', async () => {
  assert.equal(isLocalTestPaymentRuntime(runtime({ projectId: 'carping-staging' })), false);
  assert.equal(isLocalTestPaymentRuntime(runtime({ nodeEnvironment: 'test' })), false);
  assert.equal(isLocalTestPaymentRuntime(runtime({ nodeEnvironment: 'production' })), false);

  await assert.rejects(
    assertLocalTestPaymentRuntime(runtime({
      firestore: { async listCollections() { throw new Error('offline'); } },
    }), ownerUid),
    (error: unknown) => error instanceof LocalTestPaymentError &&
      error.code === 'LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE',
  );
  await assert.rejects(
    assertLocalTestPaymentRuntime(runtime({
      auth: { async getUser() { throw new Error('offline'); } },
    }), ownerUid),
    (error: unknown) => error instanceof LocalTestPaymentError &&
      error.code === 'LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE',
  );
});

test('two concurrent requests leave one paid fulfillment and one payment entitlement', async () => {
  const orderId = localTestOrderId(ownerUid, pendingTagId);
  const providerPaymentId = localTestProviderPaymentId(orderId);
  const paymentId = `tst_${createHash('sha256').update(`carping-local-test-payment:v1\0${orderId}\0${providerPaymentId}`).digest('hex').slice(0, 40)}`;
  await Promise.all([
    db.doc(`orders/${orderId}`).delete(),
    db.doc(`payments/${paymentId}`).delete(),
    db.doc(`paymentFulfilmentClaims/${paymentId}`).delete(),
    db.doc(`auditLogs/local_test_payment_${createHash('sha256').update(orderId).digest('hex').slice(0, 40)}`).delete(),
  ]);

  await db.doc(`qrTags/${pendingTagId}`).set({
    tagId: pendingTagId,
    ownerId: ownerUid,
    tagType: 'digital',
    paymentStatus: 'pending',
    status: 'temporarily_disabled',
    vehicleId,
    publicToken: `ltp-concurrent-${fixtureSuffix}`,
    publicTokenHash: 'd'.repeat(64),
  });

  const token = createIdToken(ownerUid);
  const [first, second] = await Promise.all([
    postPayment(pendingTagId, token),
    postPayment(pendingTagId, token),
  ]);
  if (first.status !== 200) console.error('Concurrent first response:', first.status, await first.text());
  if (second.status !== 200) console.error('Concurrent second response:', second.status, await second.text());
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  const order = await db.doc(`orders/${orderId}`).get();
  assert.equal(order.exists, true);
  assert.equal((order.data() as Record<string, unknown>).paymentStatus, 'paid');

  assert.equal((await db.doc(`payments/${paymentId}`).get()).exists, true);
  assert.equal((await db.doc(`paymentFulfilmentClaims/${paymentId}`).get()).exists, true);
});

test('paid replay and fulfillment recheck reject mismatched ownership and pending state', async () => {
  const orderId = localTestOrderId(ownerUid, pendingTagId);
  await db.doc(`qrTags/${pendingTagId}`).update({
    ownerId: wrongOwnerUid,
  });
  const response = await postPayment(pendingTagId, createIdToken(ownerUid));
  assert.equal(response.status, 404);

  await db.doc(`qrTags/${pendingTagId}`).update({
    ownerId: ownerUid,
    paymentStatus: 'pending',
    status: 'temporarily_disabled',
  });
  await db.doc(`vehicles/${vehicleId}`).update({ ownerId: wrongOwnerUid });
  const pendingVehicleResponse = await postPayment(pendingTagId, createIdToken(ownerUid));
  assert.equal(pendingVehicleResponse.status, 404);
  await db.doc(`vehicles/${vehicleId}`).update({ ownerId: ownerUid });

  assert.equal((await db.doc(`orders/${orderId}`).get()).exists, true);
});

test('no external payment provider fetch occurs during local payment validation', async () => {
  const beforeCount = externalFetchCount;
  await postPayment(pendingTagId, createIdToken(ownerUid));
  assert.equal(externalFetchCount, beforeCount);
});
