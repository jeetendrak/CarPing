import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import {
  createVisitorPushBindingHash,
  createVisitorPushSubscriptionHash,
  encryptPushSubscription,
  normalizePushSubscription,
  type VisitorPushDeliveryConfiguration,
} from './visitorPushService.ts';
import {
  createVisitorPushDeliveryWorker,
  startVisitorPushDeliveryWorker,
  type VisitorPushDeliveryRepositoryPort,
} from './visitorPushDeliveryWorker.ts';
import type {
  PrivatePushBindingCandidate,
  PrivatePushOutboxJob,
} from '../repositories/visitorPushOutboxRepository.ts';

const nowStart = Date.parse('2026-12-06T12:00:00Z');
const encryptionKey = Buffer.alloc(32, 41);
const ecdh = crypto.createECDH('prime256v1');
ecdh.setPrivateKey(Buffer.alloc(32, 7));
const configuration: VisitorPushDeliveryConfiguration = {
  vapidDetails: {
    subject: 'mailto:push-test@example.invalid',
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: ecdh.getPrivateKey().toString('base64url'),
  },
  encryptionKeys: new Map([[1, encryptionKey]]),
  currentEncryptionKeyVersion: 1,
};

interface FixtureOptions {
  bindingCount?: number;
  status?: string;
  sendOutcomes?: Array<{ kind: 'accepted'; statusCode: number } | { kind: 'gone'; statusCode: 410 } | {
    kind: 'retry'; statusCode?: number; retryAfterMs?: number;
  }>;
  wrongConversation?: boolean;
  subscriptionStatus?: string;
  subscriptionExpiryMs?: number;
  bindingExpiryMs?: number;
  hasMore?: boolean;
}

function fixture(options: FixtureOptions = {}) {
  const job: PrivatePushOutboxJob = {
    jobId: `push_${'1'.repeat(64)}`,
    conversationId: 'conversation_delivery_1',
    messageId: 'owner_reply_1',
    status: 'pending',
    attemptCount: 0,
    nextAttemptAt: nowStart,
    expiresAt: nowStart + 7 * 24 * 60 * 60 * 1000,
  };
  const visitorHash = '2'.repeat(64);
  const keyMap = new Map<string, Record<string, unknown>>();
  const bindings: PrivatePushBindingCandidate[] = [];
  for (let index = 0; index < (options.bindingCount ?? 1); index += 1) {
    const subscription = normalizePushSubscription({
      endpoint: `https://fcm.googleapis.com/fcm/send/device-${index}`,
      expirationTime: null,
      keys: {
        p256dh: Buffer.alloc(65, index + 2).toString('base64url'),
        auth: Buffer.alloc(16, index + 4).toString('base64url'),
      },
    });
    const subscriptionHash = createVisitorPushSubscriptionHash(subscription.endpoint);
    const bindingHash = createVisitorPushBindingHash(job.conversationId, visitorHash);
    keyMap.set(subscriptionHash, {
      status: options.subscriptionStatus || 'active',
      generation: 1,
      expiresAt: new Date(nowStart + (options.subscriptionExpiryMs ?? 7 * 24 * 60 * 60 * 1000)),
      encryptedSubscription: encryptPushSubscription(subscription, subscriptionHash, encryptionKey, () => Buffer.alloc(12, 9), 1),
    });
    bindings.push({
      subscriptionHash,
      bindingHash: `${String(index + 3).repeat(64).slice(0, 64)}`,
      conversationId: options.wrongConversation && index === 0 ? 'other_conversation' : job.conversationId,
      visitorTokenHash: visitorHash,
      status: 'active',
      generation: 1,
      expiresAt: new Date(nowStart + (options.bindingExpiryMs ?? 7 * 24 * 60 * 60 * 1000)),
    });
  }
  const deliveries = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const sentPayloads: unknown[] = [];
  const deactivated: string[] = [];
  const finishCalls: Array<Record<string, unknown>> = [];
  const createdEvents: Array<Record<string, unknown>> = [];
  let instant = nowStart;
  let claimed = false;
  const repository: VisitorPushDeliveryRepositoryPort = {
    async listDue(at) {
      return !claimed && job.status === 'pending' && job.nextAttemptAt <= at.getTime() ? [job] : [];
    },
    async claim(jobId, workerId, at, leaseMs) {
      assert.equal(jobId, job.jobId);
      if (claimed || job.status !== 'pending' || job.nextAttemptAt > at.getTime()) return null;
      claimed = true;
      job.status = 'leased';
      job.leaseOwner = workerId;
      job.leaseExpiresAt = at.getTime() + leaseMs;
      job.attemptCount += 1;
      return { ...job };
    },
    async getMessage() {
      return { conversationId: job.conversationId, messageId: job.messageId, senderType: 'owner', schemaVersion: 1, text: 'sensitive private message' };
    },
    async getConversation(conversationId) {
      return { conversationId, status: options.status || 'active' };
    },
    async listConversationBindings(conversationId) {
      assert.equal(conversationId, job.conversationId);
      return { bindings, hasMore: options.hasMore ?? false, nextCursorPath: options.hasMore ? 'privatePushSubscriptions/a/conversationBindings/b' : undefined };
    },
    async getSubscription(hash) { return keyMap.get(hash) || null; },
    async getDelivery(_jobId, id) { return deliveries.get(id) || null; },
    async saveDelivery(input) {
      order.push(`delivery:${input.status}`);
      deliveries.set(input.deliveryId, { ...input });
    },
    async finishPage(input) {
      finishCalls.push(input);
      job.status = input.status;
      job.nextAttemptAt = input.nextAttemptAt ?? instant;
      if (input.cursorPath !== undefined) job.cursorPath = input.cursorPath;
      else if (input.status === 'complete') delete job.cursorPath;
      if (input.resetAttempts) job.attemptCount = 0;
      if (input.status === 'pending') {
        claimed = false;
        delete job.leaseOwner;
        delete job.leaseExpiresAt;
      }
    },
  };
  const worker = createVisitorPushDeliveryWorker({
    repository,
    configuration,
    workerId: 'worker_test',
    now: () => new Date(instant),
    random: () => 0,
    restoration: {
      async createOwnerReplyEvent(input) {
        order.push('event');
        createdEvents.push(input);
        return { eventReference: 'a'.repeat(43) };
      },
    },
    transport: {
      async send(_subscription, payload) {
        order.push('provider');
        sentPayloads.push(payload);
        const outcome = options.sendOutcomes?.shift() || { kind: 'accepted' as const, statusCode: 201 };
        return outcome;
      },
    },
    subscriptions: {
      async deactivateSubscription(input) { deactivated.push(input.subscriptionHash); },
    },
  });
  return {
    worker, job, deliveries, order, sentPayloads, deactivated, finishCalls, createdEvents,
    advance(ms: number) { instant += ms; claimed = false; if (job.status === 'pending') job.nextAttemptAt = Math.min(job.nextAttemptAt, instant); },
  };
}

test('persists an event before sending one generic payload and marks provider acceptance only', async () => {
  const state = fixture();
  await state.worker.runOnce();
  assert.deepEqual(state.order.slice(0, 2), ['event', 'provider']);
  assert.deepEqual(state.sentPayloads, [{ version: 1, type: 'owner_reply', eventId: 'a'.repeat(43) }]);
  const saved = [...state.deliveries.values()][0];
  assert.equal(saved.status, 'accepted');
  assert.equal(saved.category, 'provider_accepted');
  assert.equal('deliveredAt' in saved, false);
  assert.equal('readAt' in saved, false);
  assert.equal(JSON.stringify(state.sentPayloads).includes('sensitive private message'), false);
  assert.equal(state.finishCalls.at(-1)?.status, 'complete');
});

test('fans out to multiple devices with a separately bound event for each device', async () => {
  const state = fixture({ bindingCount: 2 });
  await state.worker.runOnce();
  assert.equal(state.sentPayloads.length, 2);
  assert.equal(state.createdEvents.length, 2);
  assert.notEqual(state.createdEvents[0].subscriptionHash, state.createdEvents[1].subscriptionHash);
  assert.equal(state.createdEvents.every((event) => event.conversationId === state.job.conversationId), true);
});

test('cross-conversation, expired and revoked bindings are skipped without provider requests', async () => {
  for (const options of [
    { wrongConversation: true },
    { bindingExpiryMs: -1 },
    { subscriptionExpiryMs: -1 },
    { subscriptionStatus: 'revoked' },
    { status: 'resolved' },
  ]) {
    const state = fixture(options);
    await state.worker.runOnce();
    assert.equal(state.sentPayloads.length, 0);
    assert.equal(state.finishCalls.at(-1)?.status, 'complete');
  }
});

test('404/410 deactivates only the current device generation', async () => {
  const state = fixture({ sendOutcomes: [{ kind: 'gone', statusCode: 410 }] });
  await state.worker.runOnce();
  assert.equal(state.deactivated.length, 1);
  assert.equal(state.deactivated[0], state.createdEvents[0].subscriptionHash);
  assert.equal([...state.deliveries.values()][0].status, 'gone');
});

test('429 and network/server failures retry with a bounded delay and stop after five attempts', async () => {
  const state = fixture({ sendOutcomes: Array.from({ length: 5 }, (_, i) => i === 0
    ? { kind: 'retry' as const, statusCode: 429, retryAfterMs: 120_000 }
    : { kind: 'retry' as const, statusCode: 503 }) });
  await state.worker.runOnce();
  assert.equal([...state.deliveries.values()][0].status, 'pending');
  assert.equal(state.finishCalls.at(-1)?.status, 'pending');
  assert.equal(state.finishCalls.at(-1)?.nextAttemptAt, nowStart + 120_000);
  for (let attempt = 1; attempt < 5; attempt += 1) {
    state.advance(7 * 60 * 60 * 1000);
    await state.worker.runOnce();
  }
  assert.equal(state.sentPayloads.length, 5);
  assert.equal([...state.deliveries.values()][0].status, 'permanent');
  assert.equal(state.finishCalls.at(-1)?.status, 'complete');
});

test('a job processes only a bounded binding page and resumes from a hashed cursor', async () => {
  const state = fixture({ bindingCount: 2, hasMore: true });
  await state.worker.runOnce();
  assert.equal(state.sentPayloads.length, 2);
  assert.equal(state.finishCalls.at(-1)?.status, 'pending');
  assert.match(String(state.finishCalls.at(-1)?.cursorPath), /^privatePushSubscriptions\//);
});

test('worker scans immediately, backs off while idle, and checks backlog more often', async () => {
  const scheduled: Array<{
    callback: () => void;
    delay: number;
    cleared: boolean;
    handle: ReturnType<typeof setTimeout>;
  }> = [];
  const outcomes = [false, true, false];
  let calls = 0;
  const controller = startVisitorPushDeliveryWorker({
    async runOnce() { return outcomes[calls++] ?? false; },
  } as ReturnType<typeof createVisitorPushDeliveryWorker>, {
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false, unref() {} };
      const handle = timer as unknown as ReturnType<typeof setTimeout>;
      scheduled.push({ ...timer, handle });
      return handle;
    },
    clearTimeout(timer) {
      const found = scheduled.find((item) => item.handle === timer);
      if (found) found.cleared = true;
    },
  });

  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(scheduled[0].delay, 30_000);

  scheduled[0].callback();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(scheduled[1].delay, 5_000);

  scheduled[1].callback();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 3);
  assert.equal(scheduled[2].delay, 30_000);
  await controller.stop();
  assert.equal(scheduled[2].cleared, true);
});

test('worker reports scan failures without forwarding error details and keeps durable polling', async () => {
  const scheduled: Array<{ callback: () => void; delay: number }> = [];
  let reported = 0;
  const controller = startVisitorPushDeliveryWorker({
    async runOnce() { throw new Error('private endpoint and credentials'); },
  } as ReturnType<typeof createVisitorPushDeliveryWorker>, {
    setTimeout(callback, delay) {
      const timer = { callback, delay, unref() {} };
      scheduled.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout() {},
  }, () => { reported += 1; });

  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reported, 1);
  assert.equal(scheduled[0].delay, 30_000);
  await controller.stop();
});
