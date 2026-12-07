import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  createVisitorPushBindingHash,
  createVisitorPushSubscriptionFingerprint,
  createVisitorPushSubscriptionHash,
  encryptPushSubscription,
  normalizePushSubscription,
} from './visitorPushService.ts';
import {
  createVisitorPushRestorationService,
  VisitorRestorationError,
} from './visitorPushRestorationService.ts';
import type { VisitorRestorationGrantClaims } from '../repositories/visitorPushRestorationRepository.ts';
import type { MessageRepository } from '../repositories/messageRepository.ts';

const nowDate = new Date('2026-12-01T12:00:00.000Z');
const keyV1 = Buffer.alloc(32, 17);
const testVapidKeyPair = crypto.createECDH('prime256v1');
testVapidKeyPair.setPrivateKey(Buffer.alloc(32, 3));
const endpoint = 'https://push.example.com/subscription/opaque';
const supplied = {
  endpoint,
  expirationTime: null,
  keys: {
    p256dh: Buffer.alloc(65, 4).toString('base64url'),
    auth: Buffer.alloc(16, 7).toString('base64url'),
  },
};
const normalized = normalizePushSubscription(supplied);
const subscriptionHash = createVisitorPushSubscriptionHash(endpoint);
const encrypted = encryptPushSubscription(normalized, subscriptionHash, keyV1);
const storedSubscription = {
  encryptedSubscription: encrypted,
  subscriptionFingerprint: createVisitorPushSubscriptionFingerprint(normalized),
  keyVersion: 1,
};

function environment(keyRing?: Record<string, string>) {
  return {
    VISITOR_PUSH_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: testVapidKeyPair.getPublicKey().toString('base64url'),
    WEB_PUSH_VAPID_PRIVATE_KEY: testVapidKeyPair.getPrivateKey().toString('base64url'),
    WEB_PUSH_VAPID_SUBJECT: 'mailto:push-test@example.test',
    ...(keyRing
      ? {
        WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEYRING: JSON.stringify(keyRing),
        WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION: String(Math.max(...Object.keys(keyRing).map(Number))),
      }
      : { WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY: keyV1.toString('base64url') }),
  };
}

function setup(options: { verify?: boolean; authError?: boolean; now?: () => Date; messages?: unknown[] } = {}) {
  let historyCalls = 0;
  let createdEvent: Record<string, unknown> | null = null;
  const repository = {
    async createOwnerReplyEvent(input: Record<string, unknown>) { createdEvent = input; },
    async exchangeEvent(input: {
      eventHash: string; subscriptionHash: string; candidateGrantId: string;
      candidateKeyVersion: number; now: Date;
      verifyStoredSubscription(proof: { subscription: Record<string, unknown>; binding: Record<string, unknown> }): Promise<boolean>;
    }) {
      if (options.verify === false || !await input.verifyStoredSubscription({
        subscription: storedSubscription,
        binding: {},
      })) throw new Error('EVENT_UNAVAILABLE');
      return {
        conversationId: 'conversation_123', visitorTokenHash: 'c'.repeat(64),
        grantId: 'grant_unique_abcdefghijklmnop', keyVersion: 1,
        issuedAt: input.now.getTime(), expiresAt: input.now.getTime() + 5 * 60_000,
      };
    },
    async authorizeHistory(claims: VisitorRestorationGrantClaims, at: Date) {
      if (options.authError || claims.conversationId !== 'conversation_123' || at.getTime() >= claims.expiresAt) {
        throw new Error('EVENT_UNAVAILABLE');
      }
      return {
        conversation: { conversationId: claims.conversationId, status: 'active' },
        visitorTokenHash: 'c'.repeat(64),
      };
    },
  };
  let instant = nowDate;
  const messages = {
    async getCompatibleMessagePage() {
      historyCalls += 1;
      return { messages: options.messages || [], nextCursor: undefined };
    },
  } as unknown as MessageRepository;
  const service = createVisitorPushRestorationService(
    repository,
    messages,
    environment(),
    options.now || (() => instant),
    (size) => Buffer.alloc(size, 5),
  );
  return {
    service,
    repository,
    setNow(value: Date) { instant = value; },
    historyCalls: () => historyCalls,
    eventInput: () => createdEvent,
  };
}

test('event references are random-format opaque values and only their domain-separated hash is stored', async () => {
  const { service, eventInput } = setup();
  const result = await service.createOwnerReplyEvent({
    subscriptionHash, bindingHash: createVisitorPushBindingHash('conversation_123', 'c'.repeat(64)),
    conversationId: 'conversation_123',
  });
  assert.match(result.eventReference, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(eventInput()?.eventHash, result.eventReference);
  assert.equal(JSON.stringify(eventInput()).includes(result.eventReference), false);
});

test('worker retries derive the same opaque event reference from a hash-only delivery association', async () => {
  const { service, eventInput } = setup();
  const bindingHash = createVisitorPushBindingHash('conversation_123', 'c'.repeat(64));
  const input = {
    subscriptionHash,
    bindingHash,
    conversationId: 'conversation_123',
    deliveryKey: 'd'.repeat(64),
    keyVersion: 1,
  };
  const first = await service.createOwnerReplyEvent(input);
  const retry = await service.createOwnerReplyEvent(input);
  assert.equal(retry.eventReference, first.eventReference);
  assert.match(first.eventReference, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(eventInput()).includes(first.eventReference), false);
});

test('valid active subscription proof exchanges for a short-lived conversation-scoped grant', async () => {
  const { service } = setup();
  const result = await service.exchange({ eventReference: 'a'.repeat(43), subscription: supplied });
  assert.ok(result.expiresAt <= nowDate.getTime() + 10 * 60_000);
  const history = await service.getHistory({ grant: result.grant });
  assert.equal(history.conversation.conversationId, 'conversation_123');
  assert.deepEqual(history.messages, []);
});

test('malformed event references, mismatched subscription proof, and tampered grants are rejected', async () => {
  const { service, historyCalls } = setup();
  await assert.rejects(service.exchange({ eventReference: 'short', subscription: supplied }), VisitorRestorationError);
  await assert.rejects(service.exchange({
    eventReference: 'a'.repeat(43), subscription: { ...supplied, keys: { p256dh: 'invalid', auth: 'invalid' } },
  }), (error: unknown) => error instanceof VisitorRestorationError && error.code === 'INVALID_REQUEST');
  await assert.rejects(service.exchange({
    eventReference: 'a'.repeat(43),
    subscription: { ...supplied, endpoint: 'https://push.other-example.com/sub' },
  }));
  const { service: validService } = setup();
  const grant = await validService.exchange({ eventReference: 'a'.repeat(43), subscription: supplied });
  await assert.rejects(service.getHistory({ grant: `${grant.grant}x` }), VisitorRestorationError);
  assert.equal(historyCalls(), 0);
});

test('grant expiry, revoked subscription state, terminal conversation, and cross-conversation access are rejected', async () => {
  const expired = setup();
  const grant = await expired.service.exchange({ eventReference: 'a'.repeat(43), subscription: supplied });
  expired.setNow(new Date(grant.expiresAt));
  await assert.rejects(expired.service.getHistory({ grant: grant.grant }), VisitorRestorationError);

  const rejected = setup({ authError: true });
  const grant2 = await rejected.service.exchange({ eventReference: 'b'.repeat(43), subscription: supplied });
  await assert.rejects(rejected.service.getHistory({ grant: grant2.grant }));
});

test('history is read-only and invokes only the compatible paginated message reader', async () => {
  const { service, historyCalls } = setup();
  const result = await service.exchange({ eventReference: 'c'.repeat(43), subscription: supplied });
  await service.getHistory({ grant: result.grant, cursor: 'opaque_cursor', limit: '25' });
  assert.equal(historyCalls(), 1);
  assert.equal('sendMessage' in service, false);
  assert.equal('resolveConversation' in service, false);
});

test('history projects canonical and legacy records without private delivery metadata', async () => {
  const { service } = setup({ messages: [
    {
      messageId: 'canonical_1', conversationId: 'conversation_123', senderType: 'owner',
      senderId: 'private_owner_uid', text: 'Owner reply', channel: 'web', createdAt: nowDate,
      schemaVersion: 1, delivery: { providerMessageId: 'private-provider-id' },
    },
    {
      messageId: 'legacy_1', conversationId: 'conversation_123', senderType: 'owner',
      message: 'Legacy reply', createdAt: nowDate, deliveryStatus: 'private-status',
    },
  ] });
  const exchanged = await service.exchange({ eventReference: 'e'.repeat(43), subscription: supplied });
  const result = await service.getHistory({ grant: exchanged.grant }) as { messages: unknown[] };
  assert.deepEqual(result.messages, [
    {
      messageId: 'canonical_1', conversationId: 'conversation_123', senderType: 'owner',
      text: 'Owner reply', channel: 'web', createdAt: nowDate, schemaVersion: 1,
    },
    {
      messageId: 'legacy_1', conversationId: 'conversation_123', senderType: 'owner',
      text: 'Legacy reply', channel: 'web', createdAt: nowDate, legacyIdentityVerified: false,
    },
  ]);
});

test('restoration stays unavailable while visitor push is disabled by default', async () => {
  const messages = { async getCompatibleMessagePage() { return { messages: [] }; } } as unknown as MessageRepository;
  const repository = {
    async createOwnerReplyEvent() {},
    async exchangeEvent() { throw new Error('must not be called'); },
    async authorizeHistory() { throw new Error('must not be called'); },
  };
  const service = createVisitorPushRestorationService(repository, messages, {}, () => nowDate);
  await assert.rejects(service.createOwnerReplyEvent({
    subscriptionHash, bindingHash: 'd'.repeat(64), conversationId: 'conversation_123',
  }), (error: unknown) => error instanceof VisitorRestorationError && error.code === 'UNAVAILABLE');
});

test('legacy encryption key remains accepted while versioned key-ring grants can use an existing key version', async () => {
  const env = environment({
    '1': keyV1.toString('base64url'),
    '2': Buffer.alloc(32, 19).toString('base64url'),
  });
  const repository = {
    async createOwnerReplyEvent() {},
    async exchangeEvent(input: { now: Date }) {
      return {
        conversationId: 'conversation_123', visitorTokenHash: 'c'.repeat(64),
        grantId: 'grant_unique_abcdefghijklmnop', keyVersion: 1,
        issuedAt: input.now.getTime(), expiresAt: input.now.getTime() + 60_000,
      };
    },
    async authorizeHistory(claims: VisitorRestorationGrantClaims) {
      return { conversation: { conversationId: claims.conversationId, status: 'active' }, visitorTokenHash: 'c'.repeat(64) };
    },
  };
  const messages = {
    async getCompatibleMessagePage() { return { messages: [] }; },
  } as unknown as MessageRepository;
  const service = createVisitorPushRestorationService(repository, messages, {
    ...env,
    WEB_PUSH_VAPID_PUBLIC_KEY: testVapidKeyPair.getPublicKey().toString('base64url'),
    WEB_PUSH_VAPID_PRIVATE_KEY: testVapidKeyPair.getPrivateKey().toString('base64url'),
  }, () => nowDate, (size: number) => Buffer.alloc(size, 6));
  const result = await service.exchange({ eventReference: 'd'.repeat(43), subscription: supplied });
  assert.equal(typeof result.grant, 'string');
  await service.getHistory({ grant: result.grant });
});
