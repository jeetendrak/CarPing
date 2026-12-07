import assert from 'node:assert/strict';
import express from 'express';
import { afterEach, test } from 'node:test';
import {
  createVisitorPushRouter,
  type VisitorPushRouteDependencies,
  type VisitorPushServiceRoutePort,
} from './visitorPushRoutes.ts';
import { ConversationAuthorizationError } from '../services/conversationAuthorization.ts';

const token = 'a'.repeat(48);
const endpoint = 'https://push.example.com/send/opaque-subscription-endpoint';
const subscription = {
  endpoint,
  expirationTime: null,
  keys: {
    p256dh: Buffer.alloc(65, 4).toString('base64url'),
    auth: Buffer.alloc(16, 7).toString('base64url'),
  },
};
const servers: Array<ReturnType<express.Express['listen']>> = [];

async function startServer(dependencies: VisitorPushRouteDependencies) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', createVisitorPushRouter(dependencies));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.');
  return 'http://127.0.0.1:' + address.port + '/api';
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  ));
});

function dependencies(options: {
  authorize?: VisitorPushRouteDependencies['authorizeVisitorCapability'];
  rateAllowed?: boolean;
  enabled?: boolean;
  onRegister?: (input: Record<string, unknown>) => void;
  onRateLimits?: (checks: Array<{ key: string }>) => void;
  onBindingRevoke?: () => void;
  onDeviceRevoke?: () => void;
} = {}): VisitorPushRouteDependencies {
  const service: VisitorPushServiceRoutePort = {
    getPublicConfiguration: () => ({ enabled: true, publicKey: 'test-public-key' }),
    async getBindingStatus() { return { active: true }; },
    async register(input) {
      options.onRegister?.(input);
      return { enabled: true };
    },
    async revokeConversationBinding() {
      options.onBindingRevoke?.();
      return { revoked: true };
    },
    async revokeSubscription() {
      options.onDeviceRevoke?.();
      return { revoked: true };
    },
  };
  return {
    async authorizeVisitorCapability(rawToken) {
      if (options.authorize) return options.authorize(rawToken);
      if (rawToken !== token) {
        throw new ConversationAuthorizationError('INVALID_VISITOR_CAPABILITY');
      }
      return {
        conversationId: 'conv_authorized_01',
        status: 'waiting_for_owner',
        actor: { kind: 'visitor' },
        visitorTokenHash: 'b'.repeat(64),
      };
    },
    createService: () => service,
    getPublicConfiguration: () => options.enabled === false
      ? { enabled: false }
      : { enabled: true, publicKey: 'test-public-key' },
    async enforceRateLimits(res, checks) {
      options.onRateLimits?.(checks);
      if (options.rateAllowed === false) {
        res.status(429).json({ error: 'Notification setup is temporarily limited.' });
        return false;
      }
      return true;
    },
  };
}

test('public config exposes only enabled state and public VAPID material', async () => {
  const routeDeps = dependencies();
  routeDeps.getPublicConfiguration = () => ({
    enabled: true,
    publicKey: 'public-vapid-key',
  });
  const base = await startServer(routeDeps);
  const response = await fetch(base + '/visitor-push/config');
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body, { enabled: true, publicKey: 'public-vapid-key' });
});

test('registration binds only to the conversation resolved from the visitor capability', async () => {
  let captured: Record<string, unknown> | undefined;
  let rateLimitKeys: string[] = [];
  const base = await startServer(dependencies({
    onRegister: (input) => { captured = input; },
    onRateLimits: (checks) => { rateLimitKeys = checks.map(({ key }) => key); },
  }));
  const response = await fetch(
    base + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': token,
      },
      body: JSON.stringify({ consent: true, subscription }),
    },
  );
  assert.equal(response.status, 201);
  assert.equal(captured?.conversationId, 'conv_authorized_01');
  assert.equal(captured?.visitorTokenHash, 'b'.repeat(64));
  assert.equal(rateLimitKeys.every((key) => !key.includes(token)), true);
  assert.equal(response.url.includes(token), false);
  const body = await response.text();
  assert.equal(body.includes(token), false);
  assert.equal(body.includes('b'.repeat(64)), false);
});

test('client-supplied conversation IDs and malformed requests are rejected', async () => {
  let registered = false;
  const base = await startServer(dependencies({
    onRegister: () => { registered = true; },
  }));
  const response = await fetch(
    base + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': token,
      },
      body: JSON.stringify({ consent: true, subscription, conversationId: 'conv_other' }),
    },
  );
  assert.equal(response.status, 400);
  assert.equal(registered, false);
});

test('invalid capability and terminal conversation cannot register a binding', async () => {
  const invalidBase = await startServer(dependencies());
  const invalid = await fetch(
    invalidBase + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': 'c'.repeat(48),
      },
      body: JSON.stringify({ consent: true, subscription }),
    },
  );
  assert.equal(invalid.status, 404);

  const closedBase = await startServer(dependencies({
    authorize: async () => ({
      conversationId: 'conv_authorized_01',
      status: 'closed',
      actor: { kind: 'visitor' },
      visitorTokenHash: 'b'.repeat(64),
    }),
  }));
  const closed = await fetch(
    closedBase + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': token,
      },
      body: JSON.stringify({ consent: true, subscription }),
    },
  );
  assert.equal(closed.status, 409);
});

test('rate limit rejection stops capability authorization and storage', async () => {
  let authorized = false;
  let registered = false;
  const base = await startServer(dependencies({
    rateAllowed: false,
    authorize: async () => {
      authorized = true;
      throw new Error('must not be called');
    },
    onRegister: () => { registered = true; },
  }));
  const response = await fetch(
    base + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': token,
      },
      body: JSON.stringify({ consent: true, subscription }),
    },
  );
  assert.equal(response.status, 429);
  assert.equal(authorized, false);
  assert.equal(registered, false);
});

test('disabled configuration rejects registration before capability database reads', async () => {
  let authorized = false;
  const base = await startServer(dependencies({
    enabled: false,
    authorize: async () => {
      authorized = true;
      throw new Error('must not be called');
    },
  }));
  const response = await fetch(
    base + '/visitor-push/subscription',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': token,
      },
      body: JSON.stringify({ consent: true, subscription }),
    },
  );
  assert.equal(response.status, 503);
  assert.equal(authorized, false);
});

test('binding revocation and whole-device revocation are distinct explicit operations', async () => {
  let bindingRevoked = false;
  let deviceRevoked = false;
  const base = await startServer(dependencies({
    onBindingRevoke: () => { bindingRevoked = true; },
    onDeviceRevoke: () => { deviceRevoked = true; },
  }));
  const headers = {
    'Content-Type': 'application/json',
    'X-CarPing-Visitor-Capability': token,
  };
  const binding = await fetch(
    base + '/visitor-push/subscription',
    { method: 'DELETE', headers, body: JSON.stringify({ endpoint }) },
  );
  const device = await fetch(
    base + '/visitor-push/subscription/device',
    { method: 'DELETE', headers, body: JSON.stringify({ endpoint }) },
  );
  assert.equal(binding.status, 200);
  assert.equal(device.status, 200);
  assert.equal(bindingRevoked, true);
  assert.equal(deviceRevoked, true);
});

test('binding status uses the capability header and returns no subscription metadata', async () => {
  const base = await startServer(dependencies());
  const response = await fetch(base + '/visitor-push/subscription/status', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CarPing-Visitor-Capability': token,
    },
    body: JSON.stringify({ endpoint }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { active: true });
});
