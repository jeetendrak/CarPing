import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { test } from 'node:test';

const PROJECT_ID = 'demo-carping-idempotency-e2e';
const FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
const AUTH_EMULATOR_HOST = '127.0.0.1:9199';
const OWNER_UID = 'e2e-idempotency-owner-01';
const OWNER_EMAIL = 'carping-idempotency-owner@example.invalid';
const VEHICLE_ID = 'vehicle-idempotency-e2e-01';
const TAG_ID = 'tag-idempotency-e2e-01';

process.env.NODE_ENV = 'development';
process.env.CARPING_ENV = 'development';
process.env.CARPING_RATE_LIMIT_STORE = 'local';
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
process.env.FIREBASE_EMULATOR_PROJECT_ID = PROJECT_ID;
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;

const {
  ACTIVE_FIRESTORE_DATABASE_ID,
  firebaseConfig,
  getAdminAuth,
  getAdminDb,
  getAdminSdkStatus,
  verifyFirebaseIdToken,
} = await import('../configuration/firebaseConfig.ts');
const {
  isCompletedLocalTestQr,
  localTestOrderId,
  localTestProviderOrderId,
  localTestProviderPaymentId,
} = await import('../services/localTestPayment.ts');
const { FieldValue } = await import('firebase-admin/firestore');
const { generateSecureToken, sha256Hex } = await import('../services/securityService.ts');
const { createApiRouter } = await import('./routes.ts');

if (
  firebaseConfig.projectId !== PROJECT_ID ||
  ACTIVE_FIRESTORE_DATABASE_ID !== '(default)' ||
  process.env.FIRESTORE_EMULATOR_HOST !== FIRESTORE_EMULATOR_HOST ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== AUTH_EMULATOR_HOST ||
  getAdminSdkStatus().projectMatch !== true
) {
  throw new Error('Isolated local-test-payment integration preflight failed.');
}

function requireAdminDb(): NonNullable<ReturnType<typeof getAdminDb>> {
  const instance = getAdminDb();
  if (!instance) throw new Error('Isolated Firestore Admin SDK is unavailable.');
  return instance;
}

function requireAdminAuth(): NonNullable<ReturnType<typeof getAdminAuth>> {
  const instance = getAdminAuth();
  if (!instance) throw new Error('Isolated Auth Admin SDK is unavailable.');
  return instance;
}

const db = requireAdminDb();
const adminAuth = requireAdminAuth();
if (adminAuth.app.options.projectId !== PROJECT_ID) {
  throw new Error('Isolated Admin SDK project verification failed.');
}

function createIdToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: OWNER_UID,
    user_id: OWNER_UID,
    iat: now,
    auth_time: now,
    exp: now + 3600,
    email: OWNER_EMAIL,
    email_verified: true,
    firebase: {
      sign_in_provider: 'custom',
      identities: { email: [OWNER_EMAIL] },
    },
  })).toString('base64url');
  return `${header}.${payload}.`;
}

function paymentIdentity(orderId: string) {
  const providerOrderId = localTestProviderOrderId(orderId);
  const providerPaymentId = localTestProviderPaymentId(orderId);
  const paymentId = `tst_${createHash('sha256')
    .update(`carping-local-test-payment:v1\0${orderId}\0${providerPaymentId}`)
    .digest('hex')
    .slice(0, 40)}`;
  const auditId = `local_test_payment_${sha256Hex(orderId).slice(0, 40)}`;
  return { providerOrderId, providerPaymentId, paymentId, auditId };
}

const qrTagAllowedFields = new Set([
  'tagId', 'publicToken', 'publicTokenHash', 'ownerId', 'vehicleId',
  'organizationId', 'orderId', 'paymentStatus', 'tagType', 'status',
  'scanCount', 'activatedAt', 'createdAt', 'updatedAt',
]);
const publicIndexAllowedFields = new Set([
  'publicTokenHash', 'tagId', 'vehicleId', 'organizationId', 'vehicleType',
  'brand', 'model', 'colour', 'publicDescription', 'status',
  'allowAnonymousMessages', 'allowMaskedCalls', 'allowEmergency', 'updatedAt',
]);
const routingAllowedFields = new Set([
  'tagId', 'ownerId', 'vehicleId', 'organizationId', 'status', 'updatedAt',
]);

function assertOnlyAllowedFields(
  value: Record<string, unknown>,
  allowed: Set<string>,
  label: string,
): void {
  assert.ok(Object.keys(value).every((key) => allowed.has(key)), `${label} has disallowed fields`);
}

async function collectionCount(name: string): Promise<number> {
  return (await db.collection(name).get()).size;
}

async function readRecordCounts() {
  const conversations = await db.collection('conversations').get();
  let messages = 0;
  for (const conversation of conversations.docs) {
    messages += (await conversation.ref.collection('messages').get()).size;
  }
  const publicConversations = await db.collection('publicConversations').get();
  let publicMessages = 0;
  for (const conversation of publicConversations.docs) {
    publicMessages += (await conversation.ref.collection('messages').get()).size;
  }
  const [
    alerts,
    privateMessageIdempotency,
    privateOwnerNotificationFeeds,
    orders,
    payments,
    paymentFulfilmentClaims,
    auditLogs,
    tagActivationCredentials,
  ] = await Promise.all([
    collectionCount('alerts'),
    collectionCount('privateMessageIdempotency'),
    collectionCount('privateOwnerNotificationFeeds'),
    collectionCount('orders'),
    collectionCount('payments'),
    collectionCount('paymentFulfilmentClaims'),
    collectionCount('auditLogs'),
    collectionCount('tagActivationCredentials'),
  ]);
  return {
    alerts,
    conversations: conversations.size,
    messages,
    publicConversations: publicConversations.size,
    publicMessages,
    privateMessageIdempotency,
    privateOwnerNotificationFeeds,
    orders,
    payments,
    paymentFulfilmentClaims,
    auditLogs,
    tagActivationCredentials,
  };
}

async function normalizePendingFixture(): Promise<void> {
  const tagRef = db.doc(`qrTags/${TAG_ID}`);
  const routingRef = db.doc(`tagRouting/${TAG_ID}`);
  const vehicleRef = db.doc(`vehicles/${VEHICLE_ID}`);
  const indexesQuery = db.collection('publicTagIndex').where('tagId', '==', TAG_ID);

  await db.runTransaction(async (transaction) => {
    const [tagSnapshot, routingSnapshot, vehicleSnapshot, indexesSnapshot] =
      await Promise.all([
        transaction.get(tagRef),
        transaction.get(routingRef),
        transaction.get(vehicleRef),
        transaction.get(indexesQuery),
      ]);

    if (!tagSnapshot.exists || !routingSnapshot.exists || !vehicleSnapshot.exists) {
      throw new Error('Expected isolated owner, vehicle, tag, routing, and index fixture is incomplete.');
    }
    if (indexesSnapshot.size !== 1) {
      throw new Error(`Expected one existing public index for the fixture tag; found ${indexesSnapshot.size}.`);
    }

    const tag = tagSnapshot.data() as Record<string, unknown>;
    const routing = routingSnapshot.data() as Record<string, unknown>;
    const vehicle = vehicleSnapshot.data() as Record<string, unknown>;
    const oldIndexSnapshot = indexesSnapshot.docs[0];
    const oldIndex = oldIndexSnapshot.data() as Record<string, unknown>;

    if (
      tag.tagId !== TAG_ID ||
      tag.ownerId !== OWNER_UID ||
      tag.tagType !== 'digital' ||
      tag.vehicleId !== VEHICLE_ID ||
      routing.tagId !== TAG_ID ||
      routing.ownerId !== OWNER_UID ||
      routing.vehicleId !== VEHICLE_ID ||
      vehicle.vehicleId !== VEHICLE_ID ||
      vehicle.ownerId !== OWNER_UID ||
      oldIndex.tagId !== TAG_ID ||
      oldIndex.vehicleId !== VEHICLE_ID ||
      oldIndex.publicTokenHash !== oldIndexSnapshot.id
    ) {
      throw new Error('Existing isolated fixture ownership or references do not match the approved IDs.');
    }

    const currentToken =
      typeof tag.publicToken === 'string' ? tag.publicToken : '';
    const currentHash =
      typeof tag.publicTokenHash === 'string' ? tag.publicTokenHash : '';
    const tokenIsConsistent =
      currentToken.length > 0 &&
      currentHash === sha256Hex(currentToken) &&
      currentHash === oldIndexSnapshot.id;
    const publicToken = tokenIsConsistent
      ? currentToken
      : generateSecureToken(24);
    const publicTokenHash = sha256Hex(publicToken);
    const newIndexRef = db.doc(`publicTagIndex/${publicTokenHash}`);
    const newIndexSnapshot = publicTokenHash === oldIndexSnapshot.id
      ? oldIndexSnapshot
      : await transaction.get(newIndexRef);

    if (
      newIndexSnapshot.exists &&
      newIndexSnapshot.ref.path !== oldIndexSnapshot.ref.path
    ) {
      throw new Error('Generated token hash collides with an existing isolated public index.');
    }

    const display = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};
    const organizationId =
      typeof vehicle.organizationId === 'string' ? vehicle.organizationId : undefined;
    const oldOrderId = typeof tag.orderId === 'string' ? tag.orderId : '';
    if (oldOrderId) {
      throw new Error('Existing QR tag has an order link; refusing to reset its payment state.');
    }

    if (publicTokenHash !== oldIndexSnapshot.id) {
      transaction.delete(oldIndexSnapshot.ref);
    }
    transaction.set(tagRef, {
      tagId: TAG_ID,
      publicToken,
      publicTokenHash,
      ownerId: OWNER_UID,
      vehicleId: VEHICLE_ID,
      ...(organizationId ? { organizationId } : {}),
      paymentStatus: 'pending',
      tagType: 'digital',
      status: 'temporarily_disabled',
      scanCount: typeof tag.scanCount === 'number' ? tag.scanCount : 0,
      createdAt: tag.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(newIndexRef, {
      publicTokenHash,
      tagId: TAG_ID,
      vehicleId: VEHICLE_ID,
      ...(organizationId ? { organizationId } : {}),
      vehicleType: String(vehicle.vehicleType || 'car'),
      brand: String(vehicle.brand || ''),
      model: String(vehicle.model || ''),
      colour: String(vehicle.colour || ''),
      publicDescription: String(vehicle.description || ''),
      status: 'temporarily_disabled',
      allowAnonymousMessages: display.allowAnonymousMessages !== false,
      allowMaskedCalls: display.allowMaskedCalls === true,
      allowEmergency: display.allowEmergency !== false,
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(routingRef, {
      tagId: TAG_ID,
      ownerId: OWNER_UID,
      vehicleId: VEHICLE_ID,
      ...(organizationId ? { organizationId } : {}),
      status: 'temporarily_disabled',
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

test('isolated local test payment activates only the synthetic tag and replays idempotently', async () => {
  const owner = await adminAuth.getUser(OWNER_UID);
  assert.equal(owner.uid, OWNER_UID);
  assert.equal(owner.email, OWNER_EMAIL);
  assert.equal(owner.emailVerified, true);

  const vehicleSnapshot = await db.doc(`vehicles/${VEHICLE_ID}`).get();
  assert.equal(vehicleSnapshot.exists, true);
  assert.equal(vehicleSnapshot.get('ownerId'), OWNER_UID);
  const tagRef = db.doc(`qrTags/${TAG_ID}`);
  const orderId = localTestOrderId(OWNER_UID, TAG_ID);
  const { providerOrderId, providerPaymentId, paymentId, auditId } =
    paymentIdentity(orderId);
  const orderRef = db.doc(`orders/${orderId}`);
  const paymentRef = db.doc(`payments/${paymentId}`);
  const claimRef = db.doc(`paymentFulfilmentClaims/${paymentId}`);
  const auditRef = db.doc(`auditLogs/${auditId}`);
  const before = await readRecordCounts();

  const [tagSnapshot, orderSnapshot, paymentSnapshot, claimSnapshot, auditSnapshot] =
    await Promise.all([
      tagRef.get(),
      orderRef.get(),
      paymentRef.get(),
      claimRef.get(),
      auditRef.get(),
    ]);
  assert.equal(tagSnapshot.exists, true);
  const initialTag = tagSnapshot.data() as Record<string, unknown>;
  const alreadyComplete = isCompletedLocalTestQr(
    initialTag,
    orderSnapshot.exists ? orderSnapshot.data() as Record<string, unknown> : null,
    OWNER_UID,
    orderId,
    providerOrderId,
    providerPaymentId,
  );
  const hasAnyPaymentArtifact =
    orderSnapshot.exists || paymentSnapshot.exists || claimSnapshot.exists || auditSnapshot.exists;

  if (alreadyComplete) {
    assert.equal(paymentSnapshot.exists, true);
    assert.equal(claimSnapshot.exists, true);
    assert.equal(auditSnapshot.exists, true);
  } else {
    assert.equal(hasAnyPaymentArtifact, false, 'Partial synthetic payment artifacts require manual review.');
    assert.notEqual(initialTag.paymentStatus, 'paid');
    await normalizePendingFixture();
  }

  const pendingOrCompleteTag = (await tagRef.get()).data() as Record<string, unknown>;
  assert.ok(
    typeof pendingOrCompleteTag.publicToken === 'string' &&
    pendingOrCompleteTag.publicToken.length > 0,
    'Fixture must retain an owner-readable raw token without exposing it in test output.',
  );
  assert.equal(
    pendingOrCompleteTag.publicTokenHash ===
      sha256Hex(pendingOrCompleteTag.publicToken as string),
    true,
    'QR token hash must match the persisted owner token.',
  );

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());
  const server: Server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind isolated local test-payment integration server.');
  }
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const originalFetch = globalThis.fetch;
  let externalFetchCount = 0;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    if (url.startsWith(`${new URL(baseUrl).origin}/`)) {
      return originalFetch(input, init);
    }
    externalFetchCount += 1;
    throw new Error('Blocked an unexpected non-local fetch during isolated payment fulfillment.');
  };

  try {
    const idToken = createIdToken();
    const verified = await verifyFirebaseIdToken(idToken);
    assert.equal(verified.uid, OWNER_UID);

    const postPayment = () => globalThis.fetch(
      `${baseUrl}/local-test/payments/qr/${TAG_ID}`,
      { method: 'POST', headers: { authorization: `Bearer ${idToken}` } },
    );
    const responses = await Promise.all([postPayment(), postPayment()]);
    assert.deepEqual(responses.map((response) => response.status), [200, 200]);
    const responseBodies = await Promise.all(
      responses.map((response) => response.json() as Promise<Record<string, unknown>>),
    );
    assert.ok(responseBodies.every((body) => body.success === true));
    assert.ok(responseBodies.every((body) => body.orderId === orderId));
    assert.ok(responseBodies.every((body) => body.tagId === TAG_ID));
    assert.ok(responseBodies.every((body) => body.paymentStatus === 'paid'));
    assert.ok(responseBodies.every((body) => body.status === 'active'));

    const replay = await postPayment();
    assert.equal(replay.status, 200);
    const replayBody = await replay.json() as Record<string, unknown>;
    assert.equal(replayBody.alreadyPaid, true);
    assert.equal(replayBody.orderId, orderId);
    assert.equal(replayBody.tagId, TAG_ID);

    const [finalTagSnapshot, finalOrderSnapshot, finalPaymentSnapshot, finalClaimSnapshot, finalAuditSnapshot] =
      await Promise.all([
        tagRef.get(),
        orderRef.get(),
        paymentRef.get(),
        claimRef.get(),
        auditRef.get(),
      ]);
    assert.equal(finalTagSnapshot.exists, true);
    assert.equal(finalOrderSnapshot.exists, true);
    assert.equal(finalPaymentSnapshot.exists, true);
    assert.equal(finalClaimSnapshot.exists, true);
    assert.equal(finalAuditSnapshot.exists, true);

    const finalTag = finalTagSnapshot.data() as Record<string, unknown>;
    const finalOrder = finalOrderSnapshot.data() as Record<string, unknown>;
    const finalPayment = finalPaymentSnapshot.data() as Record<string, unknown>;
    const finalClaim = finalClaimSnapshot.data() as Record<string, unknown>;
    const finalAudit = finalAuditSnapshot.data() as Record<string, unknown>;
    assert.equal(finalTag.ownerId, OWNER_UID);
    assert.equal(finalTag.vehicleId, VEHICLE_ID);
    assert.equal(finalTag.paymentStatus, 'paid');
    assert.equal(finalTag.status, 'active');
    assert.equal(finalTag.orderId, orderId);
    assert.equal(finalOrder.userId, OWNER_UID);
    assert.equal(finalOrder.paymentStatus, 'paid');
    assert.equal(finalOrder.paymentGatewayId, 'dev_test');
    assert.equal(finalOrder.selectedGateway, 'dev_test');
    assert.equal(finalOrder.paymentGatewayMode, 'sandbox');
    assert.equal(finalPayment.orderId, orderId);
    assert.equal(finalPayment.provider, 'dev_test');
    assert.equal(finalPayment.status, 'captured');
    assert.equal(finalClaim.orderId, orderId);
    assert.equal(finalAudit.action, 'LOCAL_TEST_PAYMENT_FULFILLED');

    const publicIndexes = await db.collection('publicTagIndex')
      .where('tagId', '==', TAG_ID)
      .get();
    assert.equal(publicIndexes.size, 1);
    const publicIndexSnapshot = publicIndexes.docs[0];
    const publicIndex = publicIndexSnapshot.data() as Record<string, unknown>;
    assert.equal(publicIndexSnapshot.id, finalTag.publicTokenHash);
    assert.equal(publicIndex.publicTokenHash, finalTag.publicTokenHash);
    assert.equal(publicIndex.status, 'active');
    assert.equal(publicIndex.vehicleId, VEHICLE_ID);
    assert.equal('publicToken' in publicIndex, false);
    assert.equal('ownerId' in publicIndex, false);
    assertOnlyAllowedFields(publicIndex, publicIndexAllowedFields, 'publicTagIndex');

    const routingSnapshot = await db.doc(`tagRouting/${TAG_ID}`).get();
    assert.equal(routingSnapshot.exists, true);
    const routing = routingSnapshot.data() as Record<string, unknown>;
    assert.equal(routing.ownerId, OWNER_UID);
    assert.equal(routing.vehicleId, VEHICLE_ID);
    assert.equal(routing.status, 'active');
    assert.equal('publicToken' in routing, false);
    assert.equal('publicTokenHash' in routing, false);
    assertOnlyAllowedFields(routing, routingAllowedFields, 'tagRouting');
    assertOnlyAllowedFields(finalTag, qrTagAllowedFields, 'qrTags');

    const ownerTags = await db.collection('qrTags')
      .where('ownerId', '==', OWNER_UID)
      .get();
    assert.equal(ownerTags.size, 1);
    assert.equal(ownerTags.docs[0].id, TAG_ID);

    const after = await readRecordCounts();
    assert.equal(after.alerts, before.alerts);
    assert.equal(after.conversations, before.conversations);
    assert.equal(after.messages, before.messages);
    assert.equal(after.publicConversations, before.publicConversations);
    assert.equal(after.publicMessages, before.publicMessages);
    assert.equal(after.privateMessageIdempotency, before.privateMessageIdempotency);
    assert.equal(after.privateOwnerNotificationFeeds, before.privateOwnerNotificationFeeds);
    assert.equal(after.tagActivationCredentials, before.tagActivationCredentials);
    const expectedArtifactDelta = alreadyComplete ? 0 : 1;
    assert.equal(after.orders - before.orders, expectedArtifactDelta);
    assert.equal(after.payments - before.payments, expectedArtifactDelta);
    assert.equal(after.paymentFulfilmentClaims - before.paymentFulfilmentClaims, expectedArtifactDelta);
    assert.equal(after.auditLogs - before.auditLogs, expectedArtifactDelta);
    assert.equal(externalFetchCount, 0);

    console.log('ISOLATED_LOCAL_TEST_PAYMENT_COUNTS ' + JSON.stringify({
      before,
      after,
      externalFetchCount,
      ownerQrTagCount: ownerTags.size,
      targetTagPath: `qrTags/${TAG_ID}`,
    }));
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
