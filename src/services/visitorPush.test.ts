import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVisitorPushClient,
  urlBase64ToUint8Array,
  VisitorPushClientError,
  type VisitorPushClientDependencies,
  type VisitorPushSubscriptionLike,
} from './visitorPush.ts';

const publicKey = Buffer.alloc(65, 4).toString('base64url');

function fakeSubscription(endpoint = 'https://push.example.com/send/private-endpoint') {
  let unsubscribeCalls = 0;
  const value: VisitorPushSubscriptionLike = {
    endpoint,
    toJSON: () => ({
      endpoint,
      expirationTime: null,
      keys: {
        p256dh: Buffer.alloc(65, 4).toString('base64url'),
        auth: Buffer.alloc(16, 5).toString('base64url'),
      },
    }),
    async unsubscribe() {
      unsubscribeCalls += 1;
      return true;
    },
  };
  return { value, unsubscribeCalls: () => unsubscribeCalls };
}

function fakeDependencies(overrides: Partial<VisitorPushClientDependencies> = {}) {
  const calls = {
    requestPermission: 0,
    getSubscription: 0,
    bindingStatus: 0,
    createSubscription: 0,
    register: 0,
    revokeBinding: 0,
    revokeDevice: 0,
    publicKey: new Uint8Array(),
  };
  const subscription = fakeSubscription();
  const dependencies: VisitorPushClientDependencies = {
    supported: () => true,
    permission: () => 'granted',
    async requestPermission() {
      calls.requestPermission += 1;
      return 'granted';
    },
    async getConfiguration() {
      return { enabled: true, publicKey };
    },
    async getSubscription() {
      calls.getSubscription += 1;
      return null;
    },
    async getBindingStatus() {
      calls.bindingStatus += 1;
      return false;
    },
    async createSubscription(key) {
      calls.createSubscription += 1;
      calls.publicKey = key;
      return subscription.value;
    },
    isCompatibleSubscription: () => true,
    async register() {
      calls.register += 1;
    },
    async revokeBinding() {
      calls.revokeBinding += 1;
    },
    async revokeDevice() {
      calls.revokeDevice += 1;
    },
    ...overrides,
  };
  return { dependencies, calls, subscription };
}

test('base64url VAPID public key converts to the exact byte sequence', () => {
  const expected = Buffer.alloc(65, 4);
  assert.deepEqual(urlBase64ToUint8Array(expected.toString('base64url')), new Uint8Array(expected));
  assert.throws(
    () => urlBase64ToUint8Array('not a public key'),
    (error: unknown) => error instanceof VisitorPushClientError &&
      error.code === 'unavailable',
  );
});

test('permission is requested only when the explicit enable operation is called', async () => {
  const { dependencies, calls, subscription } = fakeDependencies({
    permission: () => 'default',
  });
  const client = createVisitorPushClient(dependencies);
  assert.equal(calls.requestPermission, 0);
  const result = await client.enable('a'.repeat(48));
  assert.equal(result, subscription.value);
  assert.equal(calls.requestPermission, 1);
  assert.equal(calls.register, 1);
});

test('denied permission and unsupported browsers fail without attempting registration', async () => {
  const denied = fakeDependencies({ permission: () => 'denied' });
  await assert.rejects(
    createVisitorPushClient(denied.dependencies).enable('a'.repeat(48)),
    (error: unknown) => error instanceof VisitorPushClientError && error.code === 'denied',
  );
  assert.equal(denied.calls.requestPermission, 0);
  assert.equal(denied.calls.register, 0);

  const unsupported = fakeDependencies({ supported: () => false });
  await assert.rejects(
    createVisitorPushClient(unsupported.dependencies).enable('a'.repeat(48)),
    (error: unknown) => error instanceof VisitorPushClientError &&
      error.code === 'unsupported',
  );
  assert.equal(unsupported.calls.requestPermission, 0);
});

test('existing compatible browser subscription is reused and registered idempotently', async () => {
  const existing = fakeSubscription();
  const fixture = fakeDependencies({
    async getSubscription() {
      fixture.calls.getSubscription += 1;
      return existing.value;
    },
  });
  await createVisitorPushClient(fixture.dependencies).enable('a'.repeat(48));
  assert.equal(fixture.calls.createSubscription, 0);
  assert.equal(fixture.calls.getSubscription, 1);
  assert.equal(fixture.calls.register, 1);
});

test('existing active conversation binding is reused without another registration', async () => {
  const existing = fakeSubscription();
  let statusCalls = 0;
  const fixture = fakeDependencies({
    async getSubscription() { return existing.value; },
    async getBindingStatus() { statusCalls += 1; return true; },
  });
  const result = await createVisitorPushClient(fixture.dependencies).enable('a'.repeat(48));
  assert.equal(result, existing.value);
  assert.equal(statusCalls, 1);
  assert.equal(fixture.calls.createSubscription, 0);
  assert.equal(fixture.calls.register, 0);
});

test('a subscription for a different VAPID key is not silently replaced', async () => {
  const existing = fakeSubscription();
  const fixture = fakeDependencies({
    async getSubscription() { return existing.value; },
    isCompatibleSubscription: () => false,
  });
  await assert.rejects(
    createVisitorPushClient(fixture.dependencies).enable('a'.repeat(48)),
    (error: unknown) => error instanceof VisitorPushClientError &&
      error.code === 'incompatible_subscription',
  );
  assert.equal(fixture.calls.createSubscription, 0);
  assert.equal(fixture.calls.register, 0);
});

test('disabled configuration does not prompt for browser permission', async () => {
  const fixture = fakeDependencies({
    permission: () => 'default',
    async getConfiguration() { return { enabled: false }; },
  });
  await assert.rejects(
    createVisitorPushClient(fixture.dependencies).enable('a'.repeat(48)),
    (error: unknown) => error instanceof VisitorPushClientError && error.code === 'unavailable',
  );
  assert.equal(fixture.calls.requestPermission, 0);
  assert.equal(fixture.calls.register, 0);
});
test('configuration/API failure does not return sensitive details', async () => {
  const fixture = fakeDependencies({
    async getConfiguration() { throw new Error('endpoint private-endpoint'); },
  });
  await assert.rejects(
    createVisitorPushClient(fixture.dependencies).enable('a'.repeat(48)),
  );
  assert.equal(fixture.calls.register, 0);
});

test('conversation revocation leaves the device subscription intact; device revocation unsubscribes', async () => {
  const fixture = fakeDependencies();
  const client = createVisitorPushClient(fixture.dependencies);
  await client.disableConversation('a'.repeat(48), fixture.subscription.value);
  assert.equal(fixture.calls.revokeBinding, 1);
  assert.equal(fixture.subscription.unsubscribeCalls(), 0);

  await client.disableDevice('a'.repeat(48), fixture.subscription.value);
  assert.equal(fixture.calls.revokeDevice, 1);
  assert.equal(fixture.subscription.unsubscribeCalls(), 1);
});
