import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  createVisitorPushBindingHash,
  createVisitorPushService,
  createVisitorPushSubscriptionHash,
  decryptPushSubscription,
  encryptPushSubscription,
  getPublicVisitorPushConfiguration,
  isVisitorPushSubscriptionActive,
  normalizePushSubscription,
  VisitorPushServiceError,
} from './visitorPushService.ts';

const endpoint = 'https://push.example.com/send/opaqueEndpointToken';
const subscription = {
  endpoint,
  expirationTime: null,
  keys: {
    p256dh: Buffer.alloc(65, 4).toString('base64url'),
    auth: Buffer.alloc(16, 7).toString('base64url'),
  },
};
const encryptionKey = Buffer.alloc(32, 9);

function configuredEnvironment() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const privateKey = ecdh.getPrivateKey();
  const fixedWidthPrivateKey = Buffer.alloc(32);
  privateKey.copy(fixedWidthPrivateKey, fixedWidthPrivateKey.length - privateKey.length);
  return {
    VISITOR_PUSH_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString('base64url'),
    WEB_PUSH_VAPID_PRIVATE_KEY: fixedWidthPrivateKey.toString('base64url'),
    WEB_PUSH_VAPID_SUBJECT: 'mailto:push-test@example.test',
    WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY: encryptionKey.toString('base64url'),
  };
}

function repositoryCapture() {
  const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
  return {
    calls,
    repository: {
      async register(input: Record<string, unknown>) {
        calls.push({ method: 'register', input });
      },
      async getBindingStatus() { return false; },
      async revokeConversationBinding(input: Record<string, unknown>) {
        calls.push({ method: 'revoke-binding', input });
      },
      async revokeSubscription(input: Record<string, unknown>) {
        calls.push({ method: 'revoke-device', input });
      },
    },
  };
}

test('push is disabled by default and public configuration exposes only the VAPID public key', () => {
  assert.deepEqual(getPublicVisitorPushConfiguration({}), { enabled: false });
  const environment: Record<string, string> = configuredEnvironment();
  const result = getPublicVisitorPushConfiguration(environment);
  assert.deepEqual(result, {
    enabled: true,
    publicKey: environment.WEB_PUSH_VAPID_PUBLIC_KEY,
  });
  assert.equal(JSON.stringify(result).includes(environment.WEB_PUSH_VAPID_PRIVATE_KEY), false);
  assert.equal(JSON.stringify(result).includes(environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY), false);
  assert.deepEqual(
    getPublicVisitorPushConfiguration({
      ...environment,
      WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.alloc(32, 3).toString('base64url'),
    }),
    { enabled: false },
  );
});

test('subscription normalization accepts only bounded HTTPS endpoints and valid browser key fields', () => {
  assert.deepEqual(normalizePushSubscription(subscription), subscription);
  const invalid: unknown[] = [
    null,
    [],
    { ...subscription, extra: 'not allowed' },
    { ...subscription, endpoint: 'http://push.example.test/a' },
    { ...subscription, endpoint: 'https://localhost/push' },
    { ...subscription, endpoint: 'https://127.0.0.1/push' },
    { ...subscription, endpoint: 'https://[::1]/push' },
    { ...subscription, endpoint: 'https://push.example.test.local/push' },
    { ...subscription, endpoint: 'https://user:pass@push.example.test/push' },
    { ...subscription, endpoint: 'https://push.example.test:444/push' },
    { ...subscription, endpoint: 'https://push.example.test/' + 'x'.repeat(2100) },
    { ...subscription, keys: { p256dh: 'bad', auth: subscription.keys.auth } },
    { ...subscription, keys: { ...subscription.keys, extra: 'bad' } },
    { ...subscription, expirationTime: -1 },
    { ...subscription, secret: 'x'.repeat(9000) },
  ];
  for (const input of invalid) {
    assert.throws(
      () => normalizePushSubscription(input),
      (error: unknown) => error instanceof VisitorPushServiceError &&
        error.code === 'INVALID_REQUEST',
    );
  }
});

test('subscription material is AES-256-GCM encrypted and authentication rejects tampering', () => {
  const normalized = normalizePushSubscription(subscription);
  const hash = createVisitorPushSubscriptionHash(endpoint);
  const encrypted = encryptPushSubscription(normalized, hash, encryptionKey);
  assert.equal(encrypted.algorithm, 'aes-256-gcm');
  assert.equal(encrypted.keyVersion, 1);
  assert.equal(JSON.stringify(encrypted).includes(endpoint), false);
  assert.deepEqual(decryptPushSubscription(encrypted, hash, encryptionKey), normalized);
  assert.throws(
    () => decryptPushSubscription(
      { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64url') },
      hash,
      encryptionKey,
    ),
    (error: unknown) => error instanceof VisitorPushServiceError &&
      error.code === 'UNAVAILABLE',
  );
  assert.throws(
    () => decryptPushSubscription(encrypted, 'b'.repeat(64), encryptionKey),
    (error: unknown) => error instanceof VisitorPushServiceError,
  );
});

test('versioned key rings keep version 1 decryptable while new subscriptions use the current version', () => {
  const normalized = normalizePushSubscription(subscription);
  const hash = createVisitorPushSubscriptionHash(endpoint);
  const keyV1 = Buffer.alloc(32, 9);
  const keyV2 = Buffer.alloc(32, 8);
  const ring = new Map([[1, keyV1], [2, keyV2]]);
  const legacyRecord = encryptPushSubscription(normalized, hash, keyV1);
  const currentRecord = encryptPushSubscription(normalized, hash, keyV2, crypto.randomBytes, 2);
  assert.equal(legacyRecord.keyVersion, 1);
  assert.equal(currentRecord.keyVersion, 2);
  assert.deepEqual(decryptPushSubscription(legacyRecord, hash, ring), normalized);
  assert.deepEqual(decryptPushSubscription(currentRecord, hash, ring), normalized);
  assert.throws(
    () => decryptPushSubscription(legacyRecord, hash, new Map([[2, keyV2]])),
    (error: unknown) => error instanceof VisitorPushServiceError && error.code === 'UNAVAILABLE',
  );
});

test('malformed IVs, authentication tags, and unsupported record versions fail closed', () => {
  const normalized = normalizePushSubscription(subscription);
  const hash = createVisitorPushSubscriptionHash(endpoint);
  const keyV1 = Buffer.alloc(32, 9);
  const keyV2 = Buffer.alloc(32, 8);
  const recordV1 = encryptPushSubscription(normalized, hash, keyV1);
  const recordV2 = encryptPushSubscription(normalized, hash, keyV2, crypto.randomBytes, 2);
  const keyRing = new Map([[1, keyV1]]);

  for (const malformed of [
    { ...recordV1, iv: Buffer.alloc(11, 1).toString('base64url') },
    { ...recordV1, authTag: Buffer.alloc(15, 1).toString('base64url') },
  ]) {
    assert.throws(
      () => decryptPushSubscription(malformed, hash, keyRing),
      (error: unknown) => error instanceof VisitorPushServiceError &&
        error.code === 'UNAVAILABLE',
    );
  }

  assert.throws(
    () => decryptPushSubscription(recordV2, hash, keyRing),
    (error: unknown) => error instanceof VisitorPushServiceError &&
      error.code === 'UNAVAILABLE',
  );
});

test('key-ring configuration validates versions, canonical encoding, and 32-byte keys', () => {
  const environment: Record<string, string> = configuredEnvironment();
  delete environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY;
  environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEYRING = JSON.stringify({
    1: Buffer.alloc(32, 9).toString('base64url'),
    2: Buffer.alloc(32, 8).toString('base64url'),
  });
  environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION = '2';
  assert.equal(getPublicVisitorPushConfiguration(environment).enabled, true);
  environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION = '3';
  assert.deepEqual(getPublicVisitorPushConfiguration(environment), { enabled: false });
  environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION = '2';
  environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEYRING = JSON.stringify({
    1: Buffer.alloc(31, 9).toString('base64url'),
    2: Buffer.alloc(32, 8).toString('base64url'),
  });
  assert.deepEqual(getPublicVisitorPushConfiguration(environment), { enabled: false });
});

test('explicit consent registers encrypted data with deterministic hashed identifiers and 90-day expiry', async () => {
  const { calls, repository } = repositoryCapture();
  const start = new Date('2026-01-01T00:00:00.000Z');
  const service = createVisitorPushService(
    repository,
    configuredEnvironment(),
    () => start,
  );
  const result = await service.register({
    consent: true,
    subscription,
    conversationId: 'conv_push_01',
    visitorTokenHash: 'a'.repeat(64),
  });
  assert.deepEqual(result, { enabled: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'register');
  assert.equal(calls[0].input.subscriptionHash, createVisitorPushSubscriptionHash(endpoint));
  assert.match(String(calls[0].input.subscriptionFingerprint), /^[a-f0-9]{64}$/);
  assert.equal(calls[0].input.conversationId, 'conv_push_01');
  assert.equal(calls[0].input.visitorTokenHash, 'a'.repeat(64));
  assert.equal(
    (calls[0].input.expiresAt as Date).getTime() - start.getTime(),
    90 * 24 * 60 * 60 * 1000,
  );
  assert.equal(JSON.stringify(calls[0].input).includes(endpoint), false);
});

test('registration fails closed while disabled and requires an explicit consent value', async () => {
  const { calls, repository } = repositoryCapture();
  const disabled = createVisitorPushService(repository, {});
  await assert.rejects(
    disabled.register({
      consent: true,
      subscription,
      conversationId: 'conv_push_01',
      visitorTokenHash: 'a'.repeat(64),
    }),
    (error: unknown) => error instanceof VisitorPushServiceError &&
      error.code === 'UNAVAILABLE',
  );
  const enabled = createVisitorPushService(repository, configuredEnvironment());
  await assert.rejects(
    enabled.register({
      consent: false,
      subscription,
      conversationId: 'conv_push_01',
      visitorTokenHash: 'a'.repeat(64),
    }),
    (error: unknown) => error instanceof VisitorPushServiceError &&
      error.code === 'INVALID_REQUEST',
  );
  assert.equal(calls.length, 0);
});

test('conversation and whole-device revocations use only endpoint hashes', async () => {
  const { calls, repository } = repositoryCapture();
  const service = createVisitorPushService(repository, {});
  const common = { conversationId: 'conv_push_01', visitorTokenHash: 'c'.repeat(64) };
  await service.revokeConversationBinding({ ...common, endpoint });
  await service.revokeSubscription({
    endpoint,
    conversationId: common.conversationId,
    visitorTokenHash: common.visitorTokenHash,
  });
  assert.equal(calls[0].method, 'revoke-binding');
  assert.equal(calls[0].input.subscriptionHash, createVisitorPushSubscriptionHash(endpoint));
  assert.equal(
    calls[0].input.bindingHash,
    createVisitorPushBindingHash(common.conversationId, common.visitorTokenHash),
  );
  assert.equal(calls[1].method, 'revoke-device');
  assert.equal(
    calls[1].input.bindingHash,
    createVisitorPushBindingHash(common.conversationId, common.visitorTokenHash),
  );
  assert.equal(JSON.stringify(calls).includes(endpoint), false);
});

test('expired, revoked and superseded bindings are inactive', () => {
  const now = Date.now();
  const activeSubscription = { status: 'active', generation: 2, expiresAt: now + 1000 };
  const activeBinding = { status: 'active', generation: 2, expiresAt: now + 1000 };
  assert.equal(isVisitorPushSubscriptionActive(activeSubscription, activeBinding, now), true);
  assert.equal(isVisitorPushSubscriptionActive(
    { ...activeSubscription, status: 'revoked' }, activeBinding, now,
  ), false);
  assert.equal(isVisitorPushSubscriptionActive(
    activeSubscription, { ...activeBinding, status: 'revoked' }, now,
  ), false);
  assert.equal(isVisitorPushSubscriptionActive(
    { ...activeSubscription, expiresAt: now }, activeBinding, now,
  ), false);
  assert.equal(isVisitorPushSubscriptionActive(
    activeSubscription, { ...activeBinding, generation: 1 }, now,
  ), false);
});
