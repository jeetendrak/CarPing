import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { sha256Hex } from './securityService.ts';
import { ConversationAuthorizationError } from './conversationAuthorization.ts';
import { MessageValidationError } from './messageValidation.ts';
import { sendQrNotificationsForNewAlert } from './qrNotificationDelivery.ts';
import {
  MessageRepositoryError,
  type MessageRepository,
  type MessageTransaction,
  type InitialConversationBundle,
  type PrivateIdempotencyRecord,
  type PrivatePushOutboxJobInput,
  type ServerConversationSnapshot,
  type PublicCapabilitySnapshot,
  type StoredMessagePageRecord,
} from '../repositories/messageRepository.ts';
import { createMessageService } from './messageService.ts';
import { deriveInitialAlertVisitorToken } from './messageService.ts';
import type { ProviderResult } from '../providers/notificationProviders.ts';
import type { CanonicalMessage } from '../../src/types/index.ts';

const token = 'ab'.repeat(24);
const visitorHash = sha256Hex(token);

function fakeRepository() {
  const conversation: ServerConversationSnapshot = {
    conversationId: 'conv_1', ownerId: 'owner_uid', status: 'active', alertId: 'alert_1',
    visitorTokenHash: visitorHash, vehicleLabel: 'Blue Car', issueCategory: 'Blocking driveway',
  };
  const capability: PublicCapabilitySnapshot = {
    conversationId: 'conv_1', status: 'active', alertId: 'alert_1',
    vehicleLabel: 'Blue Car', issueCategory: 'Blocking driveway',
  } as PublicCapabilitySnapshot;
  const messages: CanonicalMessage[] = [];
  const idempotency = new Map<string, PrivateIdempotencyRecord>();
  const statuses: string[] = [];
  const alerts = new Map<string, { ownerId: string; conversationId: string; status: string }>();
  const pushJobs: PrivatePushOutboxJobInput[] = [];
  const ownerNotificationEvents: Array<{
    messageId: string;
    conversationId: string;
    sequence: number;
    text: string;
    alertId?: string;
    vehicleLabel?: string;
    issueCategory?: string;
  }> = [];
  let ownerNotificationSequence = 0;
  const withCreatedAt = (record: CanonicalMessage): CanonicalMessage => ({
    ...record,
    createdAt: Timestamp.fromMillis(1_700_000_000_000),
  });
  let transactionTail: Promise<void> = Promise.resolve();
  const repository: MessageRepository = {
    async runMessageTransaction<T>(work: (tx: MessageTransaction) => Promise<T>): Promise<T> {
      const previous = transactionTail;
      let release!: () => void;
      transactionTail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      const tx: MessageTransaction = {
        async getConversation(id) { return id === conversation.conversationId ? { ...conversation } : null; },
        async getPublicCapability(hash) { return hash === visitorHash ? { ...capability } : null; },
        async getIdempotencyRecord(id) { return idempotency.get(id) || null; },
        async getOwnerNotificationCounter(ownerUid) {
          assert.equal(ownerUid, conversation.ownerId);
          return ownerNotificationSequence;
        },
        createOwnerNotificationEvent(ownerUid, event) {
          assert.equal(ownerUid, conversation.ownerId);
          assert.equal(event.sequence, ownerNotificationSequence + 1);
          ownerNotificationSequence = event.sequence;
          ownerNotificationEvents.push(event);
        },
        createInitialConversation(bundle) {
          conversation.status = bundle.conversation.status as ServerConversationSnapshot['status'];
          conversation.messageSequence = Number(bundle.conversation.messageSequence || 0);
          conversation.lastMessage = bundle.conversation.lastMessage as ServerConversationSnapshot['lastMessage'];
          capability.status = bundle.capability.status as PublicCapabilitySnapshot['status'];
          alerts.set(bundle.alertId, {
            ownerId: String(bundle.alert.ownerId),
            conversationId: String(bundle.alert.conversationId),
            status: String(bundle.alert.status),
          });
          messages.push(withCreatedAt(bundle.message));
        },
        createMessage(_id, message) { messages.push(withCreatedAt(message)); },
        createIdempotencyRecord(id, record) { idempotency.set(id, record); },
        createPrivatePushOutboxJob(job) { pushJobs.push(job); },
        updateConversation(_id, update) {
          conversation.status = update.status;
          if (update.lastMessage) {
            conversation.lastMessage = update.lastMessage;
            conversation.messageSequence = update.lastMessage.sequence;
          }
          statuses.push(`conversation:${update.status}`);
        },
        updatePublicCapability(_hash, update) { capability.status = update.status; statuses.push(`capability:${update.status}`); },
        updateAlertStatus(alertId, status) {
          statuses.push(`alert:${status}`);
          const alert = alerts.get(alertId);
          if (alert) alert.status = status;
        },
      };
      try {
        return await work(tx);
      } finally {
        release();
      }
    },
    async getCanonicalMessagePage({ conversationId, limit }) {
      const page = messages
        .filter((item) => item.conversationId === conversationId)
        .sort((left, right) => (right.createdAt as Timestamp).toMillis() - (left.createdAt as Timestamp).toMillis())
        .slice(0, limit);
      return { messages: page };
    },
    async getCanonicalMessageDeltaPage({ conversationId, limit, afterSequence }) {
      const all = messages
        .filter((item) => item.conversationId === conversationId)
        .filter((item) => (item.sequence || 0) > afterSequence)
        .sort((left, right) => (left.sequence || 0) - (right.sequence || 0));
      return { messages: all.slice(0, limit), hasMore: all.length > limit };
    },
    async getCompatibleMessagePage(params) {
      assert.equal(params.visitorTokenHash, visitorHash);
      return { messages: [] };
    },
    async getOwnerConversations(ownerUid) {
      return conversation.ownerId === ownerUid ? [{ ...conversation }] : [];
    },
    async getOwnerNotificationSequence(ownerUid) {
      return ownerUid === conversation.ownerId ? ownerNotificationSequence : 0;
    },
    async getOwnerNotificationEvents({ ownerUid, afterSequence, limit }) {
      if (ownerUid !== conversation.ownerId) return { events: [], hasMore: false };
      const pending = ownerNotificationEvents.filter((event) => event.sequence > afterSequence);
      return { events: pending.slice(0, limit), hasMore: pending.length > limit };
    },
  };
  return {
    repository, messages, idempotency, statuses, pushJobs, conversation, alerts,
    ownerNotificationEvents,
    setOwnerNotificationSequence(value: number) { ownerNotificationSequence = value; },
  };
}

function initialBundle(
  alertId: string,
  conversationId: string,
  messageId: string,
  visitorTokenHash = 'c'.repeat(64),
): InitialConversationBundle {
  const text = 'Visitor needs help.';
  return {
    alertId,
    alert: {
      alertId,
      tagId: 'tag_test',
      vehicleId: 'vehicle_test',
      ownerId: 'owner_uid',
      vehicleLabel: 'Blue Car',
      issueCategory: 'Blocked driveway',
      message: text,
      urgency: 'medium',
    },
    conversationId,
    conversation: {
      conversationId,
      alertId,
      ownerId: 'owner_uid',
      visitorTokenHash,
      status: 'waiting_for_owner',
      messageSequence: 1,
      vehicleLabel: 'Blue Car',
      issueCategory: 'Blocked driveway',
      lastMessage: { messageId, senderType: 'visitor', text, sequence: 1 },
    },
    visitorTokenHash,
    capability: {
      visitorTokenHash,
      conversationId,
      alertId,
      status: 'waiting_for_owner',
    },
    message: {
      messageId,
      conversationId,
      senderType: 'visitor',
      text,
      channel: 'web',
      createdAt: new Date(),
      sequence: 1,
      schemaVersion: 1,
    },
  };
}

test('visitor same-key retries return original ID and persist hashes only', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const input = { message: 'Please move', idempotencyKey: 'a'.repeat(64) };
  const first = await service.sendVisitorMessage(token, input);
  const retry = await service.sendVisitorMessage(token, input);
  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.messageId, first.messageId);
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);
  assert.equal(fake.ownerNotificationEvents[0].messageId, first.messageId);
  assert.equal(fake.ownerNotificationEvents[0].sequence, 1);
  assert.equal(fake.ownerNotificationEvents[0].alertId, 'alert_1');
  assert.equal(fake.idempotency.size, 1);
  const id = [...fake.idempotency.keys()][0];
  const saved = JSON.stringify([id, ...fake.idempotency.values()]);
  assert.match(id, /^idem_[a-f0-9]{64}$/);
  assert.equal(saved.includes('a'.repeat(64)), false);
  assert.equal(fake.messages[0].channel, 'web');
  assert.equal(fake.messages[0].text, 'Please move');
  assert.ok(fake.statuses.includes('alert:new'));
});

test('visitor sends require a stable client idempotency key', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  await assert.rejects(
    service.sendVisitorMessage(token, { message: 'Missing retry key' }),
    (error: unknown) => error instanceof MessageValidationError && error.code === 'INVALID_IDEMPOTENCY_KEY',
  );
  assert.equal(fake.messages.length, 0);
  assert.equal(fake.ownerNotificationEvents.length, 0);
});

test('concurrent visitor retries with one stable key commit one message and one owner event', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const input = { message: 'One logical request', idempotencyKey: 'b'.repeat(64) };
  const [first, retry] = await Promise.all([
    service.sendVisitorMessage(token, input),
    service.sendVisitorMessage(token, input),
  ]);
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);
  assert.equal(new Set([first.messageId, retry.messageId]).size, 1);
  assert.deepEqual([first.duplicate, retry.duplicate].sort(), [false, true]);
});

test('different visitor idempotency keys permit separate identical messages', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const first = await service.sendVisitorMessage(token, {
    message: 'A new message', idempotencyKey: '1'.repeat(64),
  });
  const second = await service.sendVisitorMessage(token, {
    message: 'A new message', idempotencyKey: '2'.repeat(64),
  });
  assert.notEqual(first.messageId, second.messageId);
  assert.equal(fake.messages.length, 2);
  assert.equal(fake.ownerNotificationEvents.length, 2);
});

test('visitor follow-up updates its alert and leaves the same canonical conversation in owner inbox', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  await service.createInitialConversation({
    alertId: 'alert_1',
    alert: {
      alertId: 'alert_1', ownerId: 'owner_uid', conversationId: 'conv_1', status: 'new',
    },
    conversationId: 'conv_1',
    conversation: {
      conversationId: 'conv_1', ownerId: 'owner_uid', alertId: 'alert_1',
      visitorTokenHash: visitorHash, status: 'active', messageSequence: 1,
      lastMessage: { messageId: 'msg_initial', senderType: 'visitor', text: 'Initial report', sequence: 1 },
    },
    visitorTokenHash: visitorHash,
    capability: { conversationId: 'conv_1', alertId: 'alert_1', status: 'active' },
    message: {
      messageId: 'msg_initial', conversationId: 'conv_1', senderType: 'visitor',
      text: 'Initial report', channel: 'web', createdAt: new Date(), sequence: 1, schemaVersion: 1,
    },
  }, 'c'.repeat(64), 'a'.repeat(64));

  const sent = await service.sendVisitorMessage(token, {
    message: 'Please call me at the gate.', idempotencyKey: 'c'.repeat(64),
  });
  const alert = fake.alerts.get('alert_1');
  const [inboxConversation] = await service.getOwnerConversations('owner_uid');

  assert.ok(sent.messageId);
  assert.equal(alert?.status, 'new');
  assert.equal(alert?.ownerId, 'owner_uid');
  assert.equal(fake.messages.at(-1)?.senderType, 'visitor');
  assert.equal(fake.messages.at(-1)?.conversationId, alert?.conversationId);
  assert.equal(inboxConversation?.conversationId, alert?.conversationId);
  assert.equal(inboxConversation?.status, 'waiting_for_owner');
  assert.deepEqual(inboxConversation?.lastMessage, {
    messageId: sent.messageId,
    senderType: 'visitor',
    text: 'Please call me at the gate.',
  });
  assert.deepEqual(await service.getOwnerConversations('another_owner_uid'), []);
});

test('initial QR visitor message creates one owner feed event with the conversation bundle', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  await service.createInitialConversation({
    alertId: 'alert_1',
    alert: { alertId: 'alert_1', ownerId: 'owner_uid', conversationId: 'conv_1', status: 'new' },
    conversationId: 'conv_1',
    conversation: {
      conversationId: 'conv_1', ownerId: 'owner_uid', alertId: 'alert_1',
      visitorTokenHash: visitorHash, status: 'active', messageSequence: 1,
      vehicleLabel: 'Blue Car', issueCategory: 'Blocking driveway',
      lastMessage: { messageId: 'msg_initial', senderType: 'visitor', text: 'Initial report', sequence: 1 },
    },
    visitorTokenHash: visitorHash,
    capability: { conversationId: 'conv_1', alertId: 'alert_1', status: 'active' },
    message: {
      messageId: 'msg_initial', conversationId: 'conv_1', senderType: 'visitor',
      text: 'Initial report', channel: 'web', createdAt: new Date(), sequence: 1, schemaVersion: 1,
    },
  }, 'f'.repeat(64), 'a'.repeat(64));
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);
  assert.deepEqual(fake.ownerNotificationEvents[0], {
    messageId: 'msg_initial', conversationId: 'conv_1', sequence: 1,
    text: 'Initial report', alertId: 'alert_1', vehicleLabel: 'Blue Car', issueCategory: 'Blocking driveway',
  });
  const snapshot = await service.getOwnerConversationSnapshot('owner_uid');
  assert.equal(snapshot.messageDelta.reset, false);
  assert.deepEqual(snapshot.messageDelta.messages.map((event) => event.messageId), ['msg_initial']);
});

test('initial alert same-key replay returns original IDs without duplicate records or owner event', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const first = await service.createInitialConversation(
    initialBundle('alert_first', 'conv_first', 'msg_first'),
    'a'.repeat(64),
    'f'.repeat(64),
  );
  const retry = await service.createInitialConversation(
    initialBundle('alert_retry', 'conv_retry', 'msg_retry'),
    'a'.repeat(64),
    'f'.repeat(64),
  );

  assert.equal(first.duplicate, false);
  assert.deepEqual(retry, {
    alertId: 'alert_first',
    conversationId: 'conv_first',
    messageId: 'msg_first',
    duplicate: true,
  });
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.alerts.size, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);
});

test('concurrent initial alert requests with one key create one bundle and owner event', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const [first, retry] = await Promise.all([
    service.createInitialConversation(initialBundle('alert_a', 'conv_a', 'msg_a'), 'b'.repeat(64), 'f'.repeat(64)),
    service.createInitialConversation(initialBundle('alert_b', 'conv_b', 'msg_b'), 'b'.repeat(64), 'f'.repeat(64)),
  ]);
  assert.equal(new Set([first.conversationId, retry.conversationId]).size, 1);
  assert.equal(new Set([first.messageId, retry.messageId]).size, 1);
  assert.equal([first, retry].filter((result) => result.duplicate).length, 1);
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.alerts.size, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);

  const dispatched: string[] = [];
  const provider = (channel: 'email' | 'whatsapp' | 'sms') => async (): Promise<ProviderResult> => {
    dispatched.push(channel);
    return { channel, configured: true, mode: 'sandbox', status: 'simulated', detail: 'test only' };
  };
  const senders = {
    email: provider('email'),
    whatsapp: provider('whatsapp'),
    sms: provider('sms'),
  };
  await Promise.all([first, retry].map((result) =>
    sendQrNotificationsForNewAlert(!result.duplicate, senders)));
  assert.deepEqual(dispatched.sort(), ['email', 'sms', 'whatsapp']);
});

test('initial alert resolves an already-committed idempotency record after a commit conflict', async () => {
  const fake = fakeRepository();
  const originalRunTransaction = fake.repository.runMessageTransaction.bind(fake.repository);
  let simulateConflict = true;
  fake.repository.runMessageTransaction = async <T>(
    work: (tx: MessageTransaction) => Promise<T>,
  ): Promise<T> => {
    const result = await originalRunTransaction(work);
    if (simulateConflict) {
      simulateConflict = false;
      throw new MessageRepositoryError('MESSAGE_CONFLICT');
    }
    return result;
  };
  const result = await createMessageService(fake.repository).createInitialConversation(
    initialBundle('alert_conflict', 'conv_conflict', 'msg_conflict'),
    'a'.repeat(64),
    'f'.repeat(64),
  );
  assert.equal(result.duplicate, false);
  assert.equal(result.alertId, 'alert_conflict');
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.ownerNotificationEvents.length, 1);
});

test('different initial alert keys create separate bundles; missing and malformed keys reject', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const first = await service.createInitialConversation(
    initialBundle('alert_a', 'conv_a', 'msg_a', 'a'.repeat(64)), 'c'.repeat(64), 'f'.repeat(64),
  );
  const second = await service.createInitialConversation(
    initialBundle('alert_b', 'conv_b', 'msg_b', 'b'.repeat(64)), 'd'.repeat(64), 'f'.repeat(64),
  );
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, false);
  assert.equal(fake.messages.length, 2);
  assert.equal(fake.alerts.size, 2);
  assert.equal(fake.ownerNotificationEvents.length, 2);

  for (const key of [undefined, 'not-a-key']) {
    await assert.rejects(
      service.createInitialConversation(initialBundle('alert_bad', 'conv_bad', 'msg_bad'), key, 'f'.repeat(64)),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_IDEMPOTENCY_KEY',
    );
  }
});

test('initial alert keys are tag-scoped and reject payload changes on replay', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const first = await service.createInitialConversation(
    initialBundle('alert_a', 'conv_a', 'msg_a', 'a'.repeat(64)),
    'e'.repeat(64),
    'f'.repeat(64),
  );
  const anotherTag = await service.createInitialConversation(
    initialBundle('alert_b', 'conv_b', 'msg_b', 'b'.repeat(64)),
    'e'.repeat(64),
    '0'.repeat(64),
  );
  assert.notEqual(first.conversationId, anotherTag.conversationId);

  const changedRequest = initialBundle('alert_changed', 'conv_changed', 'msg_changed', 'a'.repeat(64));
  changedRequest.alert.message = 'Changed visitor request';
  await assert.rejects(
    service.createInitialConversation(changedRequest, 'e'.repeat(64), 'f'.repeat(64)),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'MESSAGE_CONFLICT',
  );
  assert.equal(fake.messages.length, 2);
  assert.equal(fake.ownerNotificationEvents.length, 2);
});

test('initial QR visitor token is stable per tag and idempotency key', () => {
  const first = deriveInitialAlertVisitorToken('a'.repeat(64), 'A'.repeat(64));
  assert.match(first, /^[a-f0-9]{48}$/);
  assert.equal(first, deriveInitialAlertVisitorToken('a'.repeat(64), 'a'.repeat(64)));
  assert.notEqual(first, deriveInitialAlertVisitorToken('b'.repeat(64), 'a'.repeat(64)));
  assert.notEqual(first, deriveInitialAlertVisitorToken('a'.repeat(64), 'b'.repeat(64)));
});

test('owner message delta returns every visitor message once across bounded pages and isolates cursor owners', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  await service.createInitialConversation({
    alertId: 'alert_1',
    alert: { alertId: 'alert_1', ownerId: 'owner_uid', conversationId: 'conv_1', status: 'new' },
    conversationId: 'conv_1',
    conversation: {
      conversationId: 'conv_1', ownerId: 'owner_uid', alertId: 'alert_1',
      visitorTokenHash: visitorHash, status: 'active', messageSequence: 1,
      lastMessage: { messageId: 'msg_initial', senderType: 'visitor', text: 'Initial report', sequence: 1 },
    },
    visitorTokenHash: visitorHash,
    capability: { conversationId: 'conv_1', alertId: 'alert_1', status: 'active' },
    message: {
      messageId: 'msg_initial', conversationId: 'conv_1', senderType: 'visitor',
      text: 'Initial report', channel: 'web', createdAt: new Date(), sequence: 1, schemaVersion: 1,
    },
  }, '9'.repeat(64), 'a'.repeat(64));

  const baseline = await service.getOwnerConversationSnapshot('owner_uid');
  assert.equal(baseline.messageDelta.reset, false);
  assert.deepEqual(baseline.messageDelta.messages.map((event) => event.messageId), ['msg_initial']);
  const firstBatch = await Promise.all(['visitor one', 'visitor two']
    .map((message, index) => service.sendVisitorMessage(token, {
      message, idempotencyKey: (index + 1).toString(16).padStart(64, '0'),
    })));
  const visitorIds = firstBatch.map((result) => result.messageId);
  await service.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'Owner reply between polls.', idempotencyKey: '8'.repeat(64),
  });
  const secondBatch = await Promise.all(['visitor three', 'visitor four', 'visitor five']
    .map((message, index) => service.sendVisitorMessage(token, {
      message, idempotencyKey: (index + 3).toString(16).padStart(64, '0'),
    })));
  visitorIds.push(...secondBatch.map((result) => result.messageId));
  assert.deepEqual(fake.messages.map((message) => message.sequence), [1, 2, 3, 4, 5, 6, 7]);

  const first = await service.getOwnerConversationSnapshot('owner_uid', baseline.messageDelta.cursor, '2');
  assert.deepEqual(first.messageDelta.messages.map((item) => item.messageId), visitorIds.slice(0, 2));
  assert.equal(first.messageDelta.hasMore, true);
  const retriedFirst = await service.getOwnerConversationSnapshot('owner_uid', baseline.messageDelta.cursor, '2');
  assert.deepEqual(retriedFirst.messageDelta.messages.map((item) => item.messageId), visitorIds.slice(0, 2));

  const collected = [...first.messageDelta.messages.map((item) => item.messageId)];
  let cursor = first.messageDelta.cursor;
  let hasMore: boolean = first.messageDelta.hasMore;
  while (hasMore) {
    const page = await service.getOwnerConversationSnapshot('owner_uid', cursor, '2');
    collected.push(...page.messageDelta.messages.map((item) => item.messageId));
    cursor = page.messageDelta.cursor;
    hasMore = page.messageDelta.hasMore;
  }
  assert.deepEqual(collected, visitorIds);
  assert.equal(new Set(collected).size, visitorIds.length);
  assert.deepEqual((await service.getOwnerConversationSnapshot('another_owner_uid')).messageDelta.messages, []);
  await assert.rejects(
    service.getOwnerConversationSnapshot('another_owner_uid', baseline.messageDelta.cursor),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'INVALID_ARGUMENT',
  );
});

test('owner notification feed is independent of the active conversation count', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);

  // The inbox projection intentionally returns one conversation here. The
  // notification feed is queried independently and can contain events from
  // any number of conversations owned by the same verified UID.
  const events = fake.ownerNotificationEvents as Array<{
    messageId: string; conversationId: string; sequence: number; text: string;
  }>;
  for (let index = 1; index <= 20; index += 1) {
    events.push({
      messageId: `msg_feed_${index}`,
      conversationId: `conv_feed_${index}`,
      sequence: index,
      text: `Visitor message ${index}`,
    });
  }
  // Keep the feed head aligned with the seeded test events.
  fake.setOwnerNotificationSequence(20);
  const baseline = await service.getOwnerConversationSnapshot('owner_uid');
  assert.equal(baseline.messageDelta.reset, false);
  assert.equal(baseline.messageDelta.messages.length, 20);

  // A subsequent event from a different conversation is still delivered.
  events.push({
    messageId: 'msg_feed_later',
    conversationId: 'conv_outside_inbox_page',
    sequence: 21,
    text: 'Visitor message beyond the inbox list',
  });
  const next = await service.getOwnerConversationSnapshot('owner_uid', baseline.messageDelta.cursor);
  assert.deepEqual(next.messageDelta.messages.map((event) => event.messageId), ['msg_feed_later']);
});

test('expired owner notification cursor safely re-baselines without replaying old messages', async () => {
  const fake = fakeRepository();
  let currentTime = new Date('2026-12-07T00:00:00.000Z');
  const service = createMessageService(fake.repository, { now: () => currentTime });
  const baseline = await service.getOwnerConversationSnapshot('owner_uid');
  await service.sendVisitorMessage(token, { message: 'Message after baseline.', idempotencyKey: '9'.repeat(64) });
  currentTime = new Date(currentTime.getTime() + 8 * 24 * 60 * 60 * 1000);
  const expired = await service.getOwnerConversationSnapshot('owner_uid', baseline.messageDelta.cursor);
  assert.equal(expired.messageDelta.reset, true);
  assert.deepEqual(expired.messageDelta.messages, []);
  assert.equal(typeof expired.messageDelta.cursor, 'string');
});

test('owner delta cursors reject tampering and future feed sequences', async () => {
  const fake = fakeRepository();
  const cursorSigningSecret = 'test-only-owner-cursor-secret-with-sufficient-length';
  const service = createMessageService(fake.repository, { cursorSigningSecret });
  const current = await service.getOwnerConversationSnapshot('owner_uid');
  const [payload, signature] = current.messageDelta.cursor.split('.');
  const alteredPayload = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;
  await assert.rejects(
    service.getOwnerConversationSnapshot('owner_uid', `${alteredPayload}.${signature}`),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'INVALID_ARGUMENT',
  );

  const futurePayload = Buffer.from(JSON.stringify({
    version: 2,
    ownerUid: 'owner_uid',
    expiresAt: Date.now() + 60_000,
    sequence: 1,
  })).toString('base64url');
  const cursorKey = crypto.createHmac('sha256', cursorSigningSecret)
    .update('carping:owner-message-delta-cursor:v1').digest();
  const futureSignature = crypto.createHmac('sha256', cursorKey).update(futurePayload).digest('base64url');
  await assert.rejects(
    service.getOwnerConversationSnapshot('owner_uid', `${futurePayload}.${futureSignature}`),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'INVALID_ARGUMENT',
  );
});

test('owner history forwards cursor and page limit to the repository', async () => {
  const fake = fakeRepository();
  let requested: { conversationId: string; visitorTokenHash: string; limit: number; cursor?: string } | undefined;
  fake.repository.getCompatibleMessagePage = async (params) => {
    requested = params;
    return { messages: [], nextCursor: 'next_cursor' };
  };

  const result = await createMessageService(fake.repository)
    .getOwnerHistory('conv_1', 'owner_uid', 'current_cursor', '25');

  assert.deepEqual(requested, {
    conversationId: 'conv_1',
    visitorTokenHash: visitorHash,
    limit: 25,
    cursor: 'current_cursor',
  });
  assert.equal(result.nextCursor, 'next_cursor');
});

test('same actor/key with changed payload conflicts; owner identity is derived from verified UID', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const key = 'b'.repeat(64);
  await service.sendVisitorMessage(token, { message: 'One', idempotencyKey: key });
  await assert.rejects(
    service.sendVisitorMessage(token, { message: 'Two', idempotencyKey: key }),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'MESSAGE_CONFLICT',
  );
  await assert.rejects(
    service.sendOwnerMessage('conv_1', 'owner_uid', {
      message: 'Spoof', idempotencyKey: key, senderId: 'attacker_uid',
    }),
    (error: unknown) => error instanceof MessageValidationError,
  );
  const owner = await service.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'Owner reply', idempotencyKey: key,
  });
  assert.equal(owner.duplicate, false);
  assert.equal(fake.messages.at(-1)?.senderType, 'owner');
  assert.equal((fake.messages.at(-1) as Extract<CanonicalMessage, { senderType: 'owner' }>).senderId, 'owner_uid');
  assert.ok(fake.statuses.includes('alert:new'));
  assert.equal(fake.idempotency.size, 2);
});

test('owner inbox lists only conversations belonging to the verified UID and owner can reply', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  assert.deepEqual(await service.getOwnerConversations('owner_uid'), [{
    conversationId: 'conv_1',
    status: 'active',
    alertId: 'alert_1',
    vehicleLabel: 'Blue Car',
    issueCategory: 'Blocking driveway',
  }]);
  assert.deepEqual(await service.getOwnerConversations('another_owner_uid'), []);

  await service.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'I am checking now.', idempotencyKey: '7'.repeat(64),
  });
  const reply = fake.messages.at(-1);
  assert.equal(reply?.senderType, 'owner');
  assert.equal(reply && 'senderId' in reply ? reply.senderId : undefined, 'owner_uid');
  assert.equal(reply?.conversationId, 'conv_1');
  assert.equal(fake.ownerNotificationEvents.length, 0);
  assert.ok(fake.statuses.includes('conversation:waiting_for_visitor'));
});

test('a newly committed owner reply enqueues one deterministic job; duplicate retries do not enqueue again', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository, {
    isPushEnabled: () => true,
    now: () => new Date('2026-12-06T00:00:00.000Z'),
  });
  const input = { message: 'Private reply', idempotencyKey: '8'.repeat(64) };
  const first = await service.sendOwnerMessage('conv_1', 'owner_uid', input);
  const retry = await service.sendOwnerMessage('conv_1', 'owner_uid', input);
  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.equal(fake.pushJobs.length, 1);
  assert.match(fake.pushJobs[0].jobId, /^push_[a-f0-9]{64}$/);
  assert.equal(fake.pushJobs[0].messageId, first.messageId);
  assert.equal(fake.pushJobs[0].conversationId, 'conv_1');
  assert.equal(fake.pushJobs[0].expiresAt.getTime(), Date.parse('2026-12-13T00:00:00.000Z'));
  assert.equal(JSON.stringify(fake.pushJobs).includes('Private reply'), false);
});

test('owner sends require valid keys and different keys permit identical replies', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  for (const input of [
    { message: 'Missing key' },
    { message: 'Malformed key', idempotencyKey: 'z'.repeat(64) },
  ]) {
    await assert.rejects(
      service.sendOwnerMessage('conv_1', 'owner_uid', input),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_IDEMPOTENCY_KEY',
    );
  }
  assert.equal(fake.messages.length, 0);

  const first = await service.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'A separate reply', idempotencyKey: '4'.repeat(64),
  });
  const second = await service.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'A separate reply', idempotencyKey: '5'.repeat(64),
  });
  assert.notEqual(first.messageId, second.messageId);
  assert.equal(fake.messages.length, 2);
});

test('Meta-bound WhatsApp owner replies persist canonically and deduplicate by provider identity', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository, { isPushEnabled: () => false });
  const input = {
    message: 'I am moving the car.',
    idempotencyKey: sha256Hex('carping:meta-inbound:v1\\0wamid.inbound-test'),
  };
  const first = await service.sendOwnerMessage('conv_1', 'owner_uid', input, 'whatsapp');
  const retry = await service.sendOwnerMessage('conv_1', 'owner_uid', input, 'whatsapp');
  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.messageId, first.messageId);
  assert.equal(fake.messages.length, 1);
  assert.equal(fake.messages[0].senderType, 'owner');
  assert.equal(fake.messages[0].senderId, 'owner_uid');
  assert.equal(fake.messages[0].channel, 'whatsapp');
  assert.equal(fake.messages[0].text, 'I am moving the car.');
  assert.equal(fake.ownerNotificationEvents.length, 0);
});

test('visitor messages and owner sends while push is disabled do not enqueue jobs', async () => {
  const fake = fakeRepository();
  const disabled = createMessageService(fake.repository, { isPushEnabled: () => false });
  await disabled.sendVisitorMessage(token, { message: 'Visitor message', idempotencyKey: '8'.repeat(64) });
  await disabled.sendOwnerMessage('conv_1', 'owner_uid', {
    message: 'Owner reply', idempotencyKey: '6'.repeat(64),
  });
  assert.deepEqual(fake.pushJobs, []);
});

test('concurrent duplicate visitor sends create one message and return the same ID', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const input = { message: 'Concurrent retry', idempotencyKey: 'd'.repeat(64) };
  const results = await Promise.all([
    service.sendVisitorMessage(token, input),
    service.sendVisitorMessage(token, input),
  ]);
  assert.equal(fake.messages.length, 1);
  assert.equal(results[0].messageId, results[1].messageId);
  assert.equal(results.filter((result) => result.duplicate).length, 1);
});

test('visitor idempotent retry remains available after resolve, while new sends stay blocked', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const input = { message: 'Already committed', idempotencyKey: 'f'.repeat(64) };
  const first = await service.sendVisitorMessage(token, input);
  const activeRetry = await service.sendVisitorMessage(token, input);
  assert.equal(activeRetry.messageId, first.messageId);
  assert.equal(activeRetry.duplicate, true);
  await service.resolveConversation('conv_1', 'owner_uid');
  const terminalRetry = await service.sendVisitorMessage(token, input);
  assert.equal(terminalRetry.messageId, first.messageId);
  assert.equal(terminalRetry.duplicate, true);
  await assert.rejects(
    service.sendVisitorMessage(token, { ...input, message: 'Changed after resolve' }),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'MESSAGE_CONFLICT',
  );
  await assert.rejects(
    service.sendVisitorMessage(token, { message: 'New after resolve', idempotencyKey: '1'.repeat(64) }),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'TERMINAL_CONVERSATION',
  );
  await assert.rejects(
    service.sendVisitorMessage('cd'.repeat(24), input),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'INVALID_VISITOR_CAPABILITY',
  );
  assert.equal(fake.messages.length, 1);
});

test('owner idempotent retry remains available after resolve only to the verified owner', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const input = { message: 'Owner already replied', idempotencyKey: '2'.repeat(64) };
  const concurrentResults = await Promise.all([
    service.sendOwnerMessage('conv_1', 'owner_uid', input),
    service.sendOwnerMessage('conv_1', 'owner_uid', input),
  ]);
  assert.equal(concurrentResults[0].messageId, concurrentResults[1].messageId);
  assert.equal(concurrentResults.filter((result) => result.duplicate).length, 1);
  const first = concurrentResults[0];
  await service.resolveConversation('conv_1', 'owner_uid');
  const terminalRetry = await service.sendOwnerMessage('conv_1', 'owner_uid', input);
  assert.equal(terminalRetry.messageId, first.messageId);
  assert.equal(terminalRetry.duplicate, true);
  await assert.rejects(
    service.sendOwnerMessage('conv_1', 'owner_uid', { ...input, message: 'Changed after resolve' }),
    (error: unknown) => error instanceof MessageRepositoryError && error.code === 'MESSAGE_CONFLICT',
  );
  await assert.rejects(
    service.sendOwnerMessage('conv_1', 'owner_uid', {
      message: 'New after resolve', idempotencyKey: '3'.repeat(64),
    }),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'TERMINAL_CONVERSATION',
  );
  await assert.rejects(
    service.sendOwnerMessage('conv_1', 'other_uid', input),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'OWNER_CONVERSATION_UNAVAILABLE',
  );
  assert.equal(fake.messages.length, 1);
});

test('resolution synchronizes status projections and later sends reject the terminal status', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  const resolution = await service.resolveConversation('conv_1', 'owner_uid');
  assert.equal(resolution.resolved, true);
  assert.deepEqual(fake.statuses.slice(-3), [
    'conversation:resolved', 'capability:resolved', 'alert:resolved',
  ]);
  await assert.rejects(
    service.sendVisitorMessage(token, { message: 'After resolution', idempotencyKey: 'e'.repeat(64) }),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'TERMINAL_CONVERSATION',
  );
  assert.equal(fake.messages.length, 0);
});

test('visitor history returns a safe projection without capability hash or owner UID', async () => {
  const fake = fakeRepository();
  fake.repository.getCompatibleMessagePage = async () => ({
    messages: [{
      messageId: 'old_owner', conversationId: 'conv_1', senderType: 'owner',
      message: 'Legacy reply', createdAt: { seconds: 1_700_000_000, nanoseconds: 0 },
    } as StoredMessagePageRecord],
  });
  const history = await createMessageService(fake.repository).getVisitorHistory(token);
  assert.equal(history.conversation.conversationId, 'conv_1');
  assert.equal('visitorTokenHash' in history.conversation, false);
  assert.equal('ownerId' in history.conversation, false);
  assert.equal(history.messages[0].text, 'Legacy reply');
  assert.equal(history.messages[0].legacyIdentityVerified, false);
  assert.equal('senderId' in history.messages[0], false);
});

test('owner missing or mismatched conversation shares the safe authorization error', async () => {
  const fake = fakeRepository();
  const service = createMessageService(fake.repository);
  await assert.rejects(
    service.sendOwnerMessage('conv_1', 'other_uid', { message: 'Hi', idempotencyKey: 'c'.repeat(64) }),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'OWNER_CONVERSATION_UNAVAILABLE',
  );
});
