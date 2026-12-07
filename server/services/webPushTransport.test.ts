import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { NormalizedPushSubscription } from './visitorPushService.ts';
import {
  createBoundedHttpsRequestPort,
  createWebPushTransport,
  isPublicPushAddress,
  type PushHttpPort,
  type WebPushGenerator,
} from './webPushTransport.ts';

const subscription: NormalizedPushSubscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/opaque',
  expirationTime: null,
  keys: { p256dh: 'p256dh', auth: 'auth' },
};
const payload = { version: 1 as const, type: 'owner_reply' as const, eventId: 'a'.repeat(43) };
const vapid = { subject: 'mailto:push@example.invalid', publicKey: 'public', privateKey: 'private' };

class FakeRequest extends EventEmitter {
  write(_body: Buffer) { return true; }
  end() { return this; }
  destroy(error?: Error) {
    if (error) this.emit('error', error);
    this.emit('close');
    return this;
  }
}

class FakeResponse extends EventEmitter {
  statusCode = 201;
  headers: Record<string, string> = {};
  destroy(error?: Error) {
    if (error) this.emit('error', error);
    return this;
  }
}

function adapterInput() {
  return {
    hostname: 'fcm.googleapis.com',
    path: '/fcm/send/opaque',
    headers: { Authorization: 'opaque' },
    body: Buffer.from('payload'),
    address: { address: '8.8.8.8', family: 4 as const },
  };
}

function createHarness(response: { statusCode: number; retryAfter?: string } | Error) {
  const requests: unknown[] = [];
  const resolverCalls: string[] = [];
  const http: PushHttpPort = {
    async request(input) {
      requests.push(input);
      if (response instanceof Error) throw response;
      return response;
    },
  };
  const generator: WebPushGenerator = {
    generateRequestDetails(value, body, options) {
      assert.equal(value.endpoint, subscription.endpoint);
      assert.deepEqual(JSON.parse(body), payload);
      assert.equal(options.vapidDetails.privateKey, 'private');
      return {
        endpoint: value.endpoint,
        method: 'POST',
        headers: { Authorization: 'secret-authorization', 'Content-Length': 16 },
        body: Buffer.from('encrypted payload'),
      };
    },
  };
  const transport = createWebPushTransport({
    generator,
    http,
    resolve: async (hostname) => {
      resolverCalls.push(hostname);
      return [{ address: '8.8.8.8', family: 4 }];
    },
    now: () => Date.parse('2026-12-06T00:00:00Z'),
  });
  return { transport, requests, resolverCalls };
}

test('validates exact push hosts and rejects local, private, reserved and mapped addresses', () => {
  assert.equal(isPublicPushAddress('8.8.8.8', 4), true);
  assert.equal(isPublicPushAddress('127.0.0.1', 4), false);
  assert.equal(isPublicPushAddress('10.10.0.1', 4), false);
  assert.equal(isPublicPushAddress('169.254.169.254', 4), false);
  assert.equal(isPublicPushAddress('224.0.0.1', 4), false);
  assert.equal(isPublicPushAddress('::1', 6), false);
  assert.equal(isPublicPushAddress('fd00::1', 6), false);
  assert.equal(isPublicPushAddress('fe80::1', 6), false);
  assert.equal(isPublicPushAddress('::ffff:127.0.0.1', 6), false);
  assert.equal(isPublicPushAddress('2001:4860:4860::8888', 6), true);
});

test('pins approved hostname to the validated DNS address and reports provider acceptance only', async () => {
  const harness = createHarness({ statusCode: 201 });
  const result = await harness.transport.send(subscription, payload, vapid);
  assert.deepEqual(result, { kind: 'accepted', statusCode: 201 });
  assert.deepEqual(harness.resolverCalls, ['fcm.googleapis.com']);
  assert.deepEqual(harness.requests, [{
    hostname: 'fcm.googleapis.com',
    path: '/fcm/send/opaque',
    headers: { Authorization: 'secret-authorization', 'Content-Length': 16 },
    body: Buffer.from('encrypted payload'),
    address: { address: '8.8.8.8', family: 4 },
  }]);
  assert.equal(JSON.stringify(result).includes('secret-authorization'), false);
});

test('404 and 410 are classified for device revocation; 429 and 5xx remain retryable', async () => {
  for (const statusCode of [404, 410]) {
    const harness = createHarness({ statusCode });
    assert.deepEqual(await harness.transport.send(subscription, payload, vapid), {
      kind: 'gone', statusCode,
    });
  }
  const rateLimited = createHarness({ statusCode: 429, retryAfter: '120' });
  assert.deepEqual(await rateLimited.transport.send(subscription, payload, vapid), {
    kind: 'retry', statusCode: 429, retryAfterMs: 120_000,
  });
  const serverFailure = createHarness({ statusCode: 503 });
  assert.deepEqual(await serverFailure.transport.send(subscription, payload, vapid), {
    kind: 'retry', statusCode: 503,
  });
});

test('never follows redirects and rejects unsafe endpoint hosts before DNS or HTTP', async () => {
  const redirect = createHarness({ statusCode: 302 });
  assert.deepEqual(await redirect.transport.send(subscription, payload, vapid), {
    kind: 'permanent', statusCode: 302, category: 'provider_rejected',
  });
  assert.equal(redirect.requests.length, 1);

  const unsafe = createHarness({ statusCode: 201 });
  const result = await unsafe.transport.send({
    ...subscription,
    endpoint: 'https://127.0.0.1/private',
  }, payload, vapid);
  assert.deepEqual(result, { kind: 'permanent', category: 'unsafe_endpoint' });
  assert.equal(unsafe.resolverCalls.length, 0);
  assert.equal(unsafe.requests.length, 0);
});

test('private DNS results and network failures never leak provider details', async () => {
  const generator: WebPushGenerator = {
    generateRequestDetails(value) {
      return {
        endpoint: value.endpoint, method: 'POST', headers: { Authorization: 'private' },
        body: Buffer.from('x'),
      };
    },
  };
  const unsafe = createWebPushTransport({
    generator,
    resolve: async () => [{ address: '10.0.0.4', family: 4 }],
    http: { async request() { assert.fail('must not connect to a private address'); } },
  });
  assert.deepEqual(await unsafe.send(subscription, payload, vapid), {
    kind: 'permanent', category: 'unsafe_endpoint',
  });
  const failure = createHarness(new Error('sensitive provider text'));
  assert.deepEqual(await failure.transport.send(subscription, payload, vapid), { kind: 'retry' });
  assert.equal(JSON.stringify(await failure.transport.send(subscription, payload, vapid))
    .includes('sensitive provider text'), false);
});

test('bounded HTTPS adapter rejects oversized provider responses', async () => {
  let responseCallback: ((response: FakeResponse) => void) | undefined;
  const requestFactory = ((_options: unknown, callback: (response: FakeResponse) => void) => {
    responseCallback = callback;
    return new FakeRequest();
  }) as unknown as typeof import('node:https').request;
  const port = createBoundedHttpsRequestPort(requestFactory, { maxResponseBytes: 8 });
  const pending = port.request(adapterInput());
  const response = new FakeResponse();
  responseCallback!(response);
  response.emit('data', Buffer.alloc(9));
  await assert.rejects(pending);
});

test('bounded HTTPS adapter enforces connect and total request deadlines', async () => {
  const request = new FakeRequest();
  const requestFactory = (() => request) as unknown as typeof import('node:https').request;
  const connectPort = createBoundedHttpsRequestPort(requestFactory, { connectTimeoutMs: 5 });
  const connectPending = connectPort.request(adapterInput());
  request.emit('timeout');
  await assert.rejects(connectPending);

  const stalledRequest = new FakeRequest();
  const stalledFactory = (() => stalledRequest) as unknown as typeof import('node:https').request;
  const totalPort = createBoundedHttpsRequestPort(stalledFactory, { requestTimeoutMs: 5 });
  await assert.rejects(totalPort.request(adapterInput()));
});
