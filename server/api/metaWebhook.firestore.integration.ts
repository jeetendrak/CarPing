import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { once } from 'node:events';
import express from 'express';
import test, { after, before } from 'node:test';
import { META_WEBHOOK_MOUNT_PATH, mountMetaWebhookRouter } from './metaWebhookRoutes.ts';

const DEMO_PROJECT = 'demo-carping-phase2';
const APP_SECRET = 'integration-only-meta-secret';
const VERIFY_TOKEN = 'integration-only-meta-verify-token';
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
if (!/^127\.0\.0\.1:\d+$/.test(emulatorHost) && !/^localhost:\d+$/.test(emulatorHost)) {
  throw new Error('Meta webhook integration tests require a loopback Firestore emulator.');
}
process.env.NODE_ENV = 'test';
process.env.GCLOUD_PROJECT = DEMO_PROJECT;
process.env.CARPING_ENV = 'staging';
process.env.META_WHATSAPP_APP_SECRET = APP_SECRET;
process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = VERIFY_TOKEN;

const { getAdminDb } = await import('../configuration/firebaseConfig.ts');
const db = getAdminDb()!;
if (!db) throw new Error('Firestore emulator did not initialize.');
const { metaNotificationCallbackEventId, metaNotificationProviderMapId } = await import('../repositories/metaNotificationRepository.ts');

test('server mounts the dedicated route after raw-body capture and before the broad API router', () => {
  const source = fs.readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');
  const rawBodyParser = source.indexOf('express.json({');
  const dedicatedMount = source.indexOf(
    "app.use('/api/webhooks/notifications/meta', createMetaWebhookRouter());"
  );
  const broadApiMount = source.indexOf("app.use('/api', createApiRouter());");
  assert.ok(rawBodyParser >= 0 && rawBodyParser < dedicatedMount);
  assert.ok(dedicatedMount < broadApiMount);
});

const app = express();
app.use(express.json({ verify: (req, _res, body) => {
  (req as express.Request & { rawBody?: Buffer }).rawBody = body;
} }));
mountMetaWebhookRouter(app);
let server: ReturnType<typeof app.listen>;
let baseUrl = '';

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind integration test server.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function sign(body: Buffer): string {
  return `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
}

async function post(payload: unknown, signatureOverride?: string): Promise<Response> {
  const raw = Buffer.from(JSON.stringify(payload));
  return fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signatureOverride || sign(raw) },
    body: raw,
  });
}

function callback(providerId: string, status: string, timestamp = '1764590400') {
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: providerId, status, timestamp }] } }] }] };
}

async function seedNotification(id: string, providerId: string, options: { provider?: string; executionMode?: string; storedId?: string } = {}) {
  await db.doc(`notifications/${id}`).set({
    provider: options.provider || 'meta',
    executionMode: options.executionMode || 'provider',
    providerMessageId: options.storedId ?? providerId,
    status: 'accepted',
  });
  await db.doc(`notificationProviderIds/${metaNotificationProviderMapId(providerId)}`).set({
    provider: 'meta', providerId, notificationId: id,
  });
}

async function deleteRecords(ids: string[], providerIds: string[], eventIds: string[] = []) {
  const refs = [
    ...ids.map((id) => db.doc(`notifications/${id}`)),
    ...providerIds.map((id) => db.doc(`notificationProviderIds/${metaNotificationProviderMapId(id)}`)),
    ...eventIds.map((id) => db.doc(`notificationCallbackEvents/${metaNotificationCallbackEventId(id)}`)),
  ];
  await Promise.all(refs.map((ref) => ref.delete()));
}

test('dedicated route performs GET verification and preserves challenge text', async () => {
  const good = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': 'challenge-123' });
  const response = await fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}?${good}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type')?.startsWith('text/plain'), true);
  assert.equal(await response.text(), 'challenge-123');
  good.set('hub.mode', 'unsubscribe');
  assert.equal((await fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}?${good}`)).status, 403);
  good.set('hub.mode', 'subscribe');
  good.set('hub.verify_token', 'wrong');
  assert.equal((await fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}?${good}`)).status, 403);
  good.set('hub.verify_token', VERIFY_TOKEN);
  good.delete('hub.challenge');
  assert.equal((await fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}?${good}`)).status, 400);
});

test('dedicated route rejects missing signature and malformed signed payloads', async () => {
  assert.equal((await post(callback('wamid.invalid-signature', 'delivered'), 'sha256=bad')).status, 401);
  const raw = Buffer.from('{not-json');
  const malformedJson = await fetch(`${baseUrl}${META_WEBHOOK_MOUNT_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) }, body: raw,
  });
  assert.equal(malformedJson.status, 400);
  const malformed = await post({ entry: 'not-an-array' });
  assert.equal(malformed.status, 400);
});

test('dedicated route applies valid status once and preserves terminal status', async () => {
  const notificationId = 'meta_route_valid_status';
  const providerId = 'wamid.meta_valid_status';
  const eventIdentity = `${providerId}:delivered:1764590401`;
  await seedNotification(notificationId, providerId);
  try {
    const first = await post(callback(providerId, 'delivered', '1764590401'));
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { received: true, processed: 1 });
    const duplicate = await post(callback(providerId, 'delivered', '1764590401'));
    assert.deepEqual(await duplicate.json(), { received: true, processed: 1 });
    const notification = await db.doc(`notifications/${notificationId}`).get();
    assert.equal(notification.get('status'), 'delivered');
    assert.equal((await db.doc(`notificationCallbackEvents/${metaNotificationCallbackEventId(eventIdentity)}`).get()).exists, true);
    const terminal = await post(callback(providerId, 'failed', '1764590402'));
    assert.equal(terminal.status, 200);
    assert.equal((await db.doc(`notifications/${notificationId}`).get()).get('status'), 'delivered');
  } finally {
    await deleteRecords([notificationId], [providerId], [eventIdentity, `${providerId}:failed:1764590402`]);
  }
});

test('unknown, mismatched and mock records remain unchanged', async () => {
  const mockId = 'meta_route_mock';
  const mockProviderId = 'wamid.meta_mock';
  const mismatchId = 'meta_route_mismatch';
  const mismatchProviderId = 'wamid.meta_mismatch';
  const unknownProviderId = 'wamid.meta_unknown';
  await seedNotification(mockId, mockProviderId, { executionMode: 'mock' });
  await seedNotification(mismatchId, mismatchProviderId, { storedId: 'wamid.other' });
  const beforeMock = (await db.doc(`notifications/${mockId}`).get()).data();
  const beforeMismatch = (await db.doc(`notifications/${mismatchId}`).get()).data();
  const ids = [mockProviderId, mismatchProviderId, unknownProviderId];
  try {
    for (const providerId of ids) assert.equal((await post(callback(providerId, 'delivered'))).status, 200);
    assert.deepEqual((await db.doc(`notifications/${mockId}`).get()).data(), beforeMock);
    assert.deepEqual((await db.doc(`notifications/${mismatchId}`).get()).data(), beforeMismatch);
    assert.equal((await db.doc(`notificationCallbackEvents/${metaNotificationCallbackEventId(`${mockProviderId}:delivered:1764590400`)}`).get()).exists, false);
  } finally {
    await deleteRecords([mockId, mismatchId], ids, []);
  }
});

test('dedicated route rejects requests when upstream middleware did not preserve raw bytes', async () => {
  const noRawBodyApp = express();
  noRawBodyApp.use(express.json());
  mountMetaWebhookRouter(noRawBodyApp);
  const noRawServer = noRawBodyApp.listen(0, '127.0.0.1');
  await once(noRawServer, 'listening');
  try {
    const address = noRawServer.address();
    if (!address || typeof address === 'string') throw new Error('Could not bind no-raw-body test server.');
    const raw = Buffer.from(JSON.stringify(callback('wamid.no_raw_body', 'delivered')));
    const response = await fetch(`http://127.0.0.1:${address.port}${META_WEBHOOK_MOUNT_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) }, body: raw,
    });
    assert.equal(response.status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => noRawServer.close((error) => error ? reject(error) : resolve()));
  }
});
