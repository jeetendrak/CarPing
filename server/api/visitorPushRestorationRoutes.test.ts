import assert from 'node:assert/strict';
import express from 'express';
import { afterEach, test } from 'node:test';
import { createVisitorPushRestorationRouter } from './visitorPushRestorationRoutes.ts';
import { VisitorPushRestorationRepositoryError } from '../repositories/visitorPushRestorationRepository.ts';

const servers: Array<ReturnType<express.Express['listen']>> = [];

async function startServer() {
  const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
  const rateKeys: string[] = [];
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', createVisitorPushRestorationRouter({
    createService: () => ({
      async exchange(input) {
        calls.push({ method: 'exchange', input });
        return { grant: 'g'.repeat(90), expiresAt: Date.now() + 60_000 };
      },
      async getHistory(input) {
        calls.push({ method: 'history', input });
        return { conversation: { conversationId: 'conversation_1', status: 'active' }, messages: [] };
      },
    }),
    async enforceRateLimits(_res, checks) {
      rateKeys.push(...checks.map((check) => check.key));
      return true;
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind.');
  return { base: `http://127.0.0.1:${address.port}/api`, calls, rateKeys };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  ));
});

test('exchange accepts an opaque reference in JSON and returns only a short-lived grant', async () => {
  const fixture = await startServer();
  const reference = 'a'.repeat(43);
  const response = await fetch(fixture.base + '/visitor-push/restoration/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventReference: reference, subscription: { endpoint: 'proof' } }),
  });
  assert.equal(response.status, 200);
  const result = await response.json() as { grant: string; expiresAt: number };
  assert.equal(result.grant, 'g'.repeat(90));
  assert.ok(Number.isSafeInteger(result.expiresAt));
  assert.equal(fixture.calls[0].input.eventReference, reference);
  assert.equal(fixture.rateKeys.some((key) => key.includes(reference)), false);
});

test('exchange rejects extra fields and malformed event references without calling service', async () => {
  const fixture = await startServer();
  for (const body of [
    { eventReference: 'bad', subscription: {} },
    { eventReference: 'a'.repeat(43), subscription: {}, grant: 'smuggled' },
  ]) {
    const response = await fetch(fixture.base + '/visitor-push/restoration/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(fixture.calls.length, 0);
});

test('history requires a scoped Authorization header and never accepts a grant query parameter', async () => {
  const fixture = await startServer();
  const grant = `${'a'.repeat(80)}.${'b'.repeat(43)}`;
  const queryResponse = await fetch(`${fixture.base}/visitor-push/restoration/history?grant=${grant}`);
  assert.equal(queryResponse.status, 404);
  const response = await fetch(`${fixture.base}/visitor-push/restoration/history?limit=20`, {
    headers: { Authorization: `CarPing-Restoration ${grant}` },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { conversation: { conversationId: string } }).conversation.conversationId, 'conversation_1');
  assert.equal(fixture.calls[0].method, 'history');
  assert.equal(fixture.calls[0].input.grant, grant);
});

test('the router exposes only exchange and read-only history routes', async () => {
  const fixture = await startServer();
  const response = await fetch(fixture.base + '/visitor-push/restoration/send', { method: 'POST' });
  assert.equal(response.status, 404);
  const ownerResponse = await fetch(fixture.base + '/visitor-push/restoration/owner');
  assert.equal(ownerResponse.status, 404);
});

test('restoration authorization cannot authenticate visitor send or owner APIs', async () => {
  // Isolate route registration from all hosted credentials and emulator endpoints.
  process.env.CARPING_ENV = 'staging';
  process.env.NODE_ENV = 'test';
  delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const { createApiRouter } = await import('./routes.ts');
  const app = express();
  app.use('/api', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind.');
  const base = `http://127.0.0.1:${address.port}/api`;
  const grant = `${'a'.repeat(80)}.${'b'.repeat(43)}`;
  const headers = { Authorization: `CarPing-Restoration ${grant}`, 'Content-Type': 'application/json' };
  const visitorSend = await fetch(`${base}/conversation/${encodeURIComponent(grant)}/messages`, {
    method: 'POST', headers, body: JSON.stringify({ message: 'must not send' }),
  });
  assert.equal(visitorSend.status, 404);
  const visitorCapabilityRead = await fetch(`${base}/conversation/${encodeURIComponent(grant)}`, { headers });
  assert.equal(visitorCapabilityRead.status, 404);
  const ownerRead = await fetch(`${base}/conversations/conversation_1/messages`, { headers });
  assert.equal(ownerRead.status, 401);
  const ownerSend = await fetch(`${base}/conversations/conversation_1/messages`, {
    method: 'POST', headers, body: JSON.stringify({ message: 'must not send' }),
  });
  assert.equal(ownerSend.status, 401);
  const ownerResolve = await fetch(`${base}/conversations/conversation_1/resolve`, {
    method: 'POST', headers, body: '{}',
  });
  assert.equal(ownerResolve.status, 401);
});

test('backend storage failures return generic 503 without exposing internal details', async () => {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', createVisitorPushRestorationRouter({
    createService() { throw new VisitorPushRestorationRepositoryError('STORAGE_UNAVAILABLE'); },
    async enforceRateLimits() { return true; },
  }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/visitor-push/restoration/exchange`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventReference: 'a'.repeat(43), subscription: {} }),
  });
  const body = await response.json();
  assert.equal(response.status, 503, JSON.stringify(body));
  assert.deepEqual(body, {
    error: 'Conversation restoration is temporarily unavailable.',
  });
});
