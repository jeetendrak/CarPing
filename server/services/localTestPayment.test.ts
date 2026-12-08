import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertLocalTestPaymentRuntime,
  assertPendingLocalTestQr,
  isCompletedLocalTestQr,
  isLocalTestPaymentRuntime,
  LocalTestPaymentError,
  localTestOrderId,
  localTestProviderOrderId,
  localTestProviderPaymentId,
  LOCAL_TEST_AUTH_EMULATOR,
  LOCAL_TEST_FIRESTORE_EMULATOR,
  LOCAL_TEST_PAYMENT_PROJECT_ID,
  ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
  ISOLATED_LOCAL_TEST_FIRESTORE_EMULATOR,
  ISOLATED_LOCAL_TEST_AUTH_EMULATOR,
  type LocalTestPaymentRuntime,
} from './localTestPayment.ts';

function runtime(): LocalTestPaymentRuntime {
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
  };
}

function isolatedRuntime(): LocalTestPaymentRuntime {
  return {
    ...runtime(),
    projectId: ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
    firestoreEmulatorHost: ISOLATED_LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: ISOLATED_LOCAL_TEST_AUTH_EMULATOR,
    adminFirestoreProjectId: ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
    adminAuthProjectId: ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
  };
}

test('local test payment accepts only the two exact development demo emulator profiles', () => {
  assert.equal(isLocalTestPaymentRuntime(runtime()), true);
  assert.equal(isLocalTestPaymentRuntime(isolatedRuntime()), true);

  const rejected = [
    { nodeEnvironment: 'production' },
    { nodeEnvironment: 'test' },
    { carpingEnvironment: 'production' },
    { carpingEnvironment: 'staging' },
    { carpingEnvironment: undefined },
    { projectId: 'carping-staging' },
    { projectId: 'demo-unknown-project' },
    { firestoreEmulatorHost: 'localhost:8080' },
    { firestoreEmulatorHost: '192.168.1.20:8080' },
    { firestoreEmulatorHost: undefined },
    { authEmulatorHost: 'localhost:9099' },
    { authEmulatorHost: '192.168.1.20:9099' },
    { authEmulatorHost: undefined },
    { firestoreDatabaseId: 'production-db' },
    { adminFirestoreProjectId: 'carping-staging' },
    { adminAuthProjectId: 'carping-staging' },
    { firestore: undefined },
    { auth: undefined },
  ];
  for (const overrides of rejected) {
    assert.equal(isLocalTestPaymentRuntime({ ...runtime(), ...overrides }), false);
    assert.equal(isLocalTestPaymentRuntime({ ...isolatedRuntime(), ...overrides }), false);
  }

  assert.equal(isLocalTestPaymentRuntime({
    ...runtime(),
    projectId: ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
  }), false);
  assert.equal(isLocalTestPaymentRuntime({
    ...runtime(),
    firestoreEmulatorHost: ISOLATED_LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: ISOLATED_LOCAL_TEST_AUTH_EMULATOR,
  }), false);
  assert.equal(isLocalTestPaymentRuntime({
    ...isolatedRuntime(),
    projectId: LOCAL_TEST_PAYMENT_PROJECT_ID,
  }), false);
  assert.equal(isLocalTestPaymentRuntime({
    ...isolatedRuntime(),
    firestoreEmulatorHost: LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: LOCAL_TEST_AUTH_EMULATOR,
  }), false);
});

test('request guard verifies Firestore and Auth emulator connectivity and verified owner identity', async () => {
  const calls: string[] = [];
  const connected = runtime();
  connected.firestore = { async listCollections() { calls.push('firestore'); return []; } };
  connected.auth = { async getUser(uid) { calls.push('auth'); return { uid, emailVerified: true }; } };
  await assertLocalTestPaymentRuntime(connected, 'owner-a');
  assert.deepEqual(calls.sort(), ['auth', 'firestore']);

  const badFirestore = runtime();
  badFirestore.firestore = { async listCollections() { throw new Error('offline'); } };
  await assert.rejects(
    assertLocalTestPaymentRuntime(badFirestore, 'owner-a'),
    (error: unknown) => error instanceof LocalTestPaymentError && error.code === 'LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE',
  );
  const badAuth = runtime();
  badAuth.auth = { async getUser() { throw new Error('offline'); } };
  await assert.rejects(
    assertLocalTestPaymentRuntime(badAuth, 'owner-a'),
    (error: unknown) => error instanceof LocalTestPaymentError && error.code === 'LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE',
  );
  const unverified = runtime();
  unverified.auth = { async getUser(uid) { return { uid, emailVerified: false }; } };
  await assert.rejects(
    assertLocalTestPaymentRuntime(unverified, 'owner-a'),
    (error: unknown) => error instanceof LocalTestPaymentError && error.code === 'LOCAL_TEST_PAYMENT_AUTH_REQUIRED',
  );
  await assert.rejects(
    assertLocalTestPaymentRuntime(runtime(), ''),
    (error: unknown) => error instanceof LocalTestPaymentError && error.code === 'LOCAL_TEST_PAYMENT_AUTH_REQUIRED',
  );
});

test('local emulator connectivity guard does not make external fetches', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('External fetch must not occur.');
  };
  try {
    await assertLocalTestPaymentRuntime(runtime(), 'owner-a');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0);
});

test('pending QR payment is limited to the verified owner’s unpaid digital tag linked to a vehicle', () => {
  const pendingTag = {
    ownerId: 'owner-a',
    tagType: 'digital',
    paymentStatus: 'pending',
    status: 'temporarily_disabled',
    vehicleId: 'vehicle-a',
    publicToken: 'synthetic-public-token',
    publicTokenHash: 'a'.repeat(64),
  };
  assertPendingLocalTestQr(pendingTag, 'owner-a', localTestOrderId('owner-a', 'tag-a'));
  for (const badTag of [
    null,
    { ...pendingTag, ownerId: 'owner-b' },
    { ...pendingTag, tagType: 'physical_car' },
    { ...pendingTag, paymentStatus: 'paid' },
    { ...pendingTag, status: 'active' },
    { ...pendingTag, vehicleId: undefined },
    { ...pendingTag, publicTokenHash: 'short' },
    { ...pendingTag, orderId: 'unrelated_order' },
  ]) {
    assert.throws(
      () => assertPendingLocalTestQr(badTag, 'owner-a', localTestOrderId('owner-a', 'tag-a')),
      (error: unknown) => error instanceof LocalTestPaymentError && error.code === 'LOCAL_TEST_PAYMENT_TAG_UNAVAILABLE',
    );
  }
});

test('owner and QR determine stable order and synthetic provider identities for retries', () => {
  const orderId = localTestOrderId('owner-a', 'tag-a');
  assert.equal(orderId, localTestOrderId('owner-a', 'tag-a'));
  assert.notEqual(orderId, localTestOrderId('owner-b', 'tag-a'));
  assert.notEqual(orderId, localTestOrderId('owner-a', 'tag-b'));
  assert.equal(localTestProviderOrderId(orderId), localTestProviderOrderId(orderId));
  assert.equal(localTestProviderPaymentId(orderId), localTestProviderPaymentId(orderId));
});

test('only matching fulfilled local test payment is accepted as an idempotent replay', () => {
  const ownerUid = 'owner-a';
  const tagId = 'tag-a';
  const orderId = localTestOrderId(ownerUid, tagId);
  const providerOrderId = localTestProviderOrderId(orderId);
  const providerPaymentId = localTestProviderPaymentId(orderId);
  const tag = {
    ownerId: ownerUid, tagType: 'digital', paymentStatus: 'paid', status: 'active', orderId,
  };
  const order = {
    orderId, userId: ownerUid, paymentGatewayId: 'dev_test', selectedGateway: 'dev_test',
    paymentGatewayMode: 'sandbox',
    paymentStatus: 'paid', verifiedProvider: 'dev_test', verifiedProviderOrderId: providerOrderId,
    verifiedProviderPaymentId: providerPaymentId, verifiedPaymentMode: 'test',
    localTestPayment: {
      kind: 'carping-emulator-test-payment-v1', synthetic: true,
      createdByUid: ownerUid, tagId,
    },
    shippingDetails: { targetTagId: tagId },
  };
  assert.equal(isCompletedLocalTestQr(tag, order, ownerUid, orderId, providerOrderId, providerPaymentId), true);
  assert.equal(isCompletedLocalTestQr(tag, order, 'owner-b', orderId, providerOrderId, providerPaymentId), false);
  assert.equal(isCompletedLocalTestQr(tag, { ...order, verifiedProvider: 'razorpay' }, ownerUid, orderId, providerOrderId, providerPaymentId), false);
  assert.equal(isCompletedLocalTestQr({ ...tag, orderId: 'other-order' }, order, ownerUid, orderId, providerOrderId, providerPaymentId), false);
});
