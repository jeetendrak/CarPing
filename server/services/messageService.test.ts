import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256Hex } from './securityService.ts';
import { ConversationAuthorizationError } from './conversationAuthorization.ts';
import { MessageValidationError } from './messageValidation.ts';
import {
  MessageRepositoryError,
  type MessageRepository,
  type MessageTransaction,
  type PrivateIdempotencyRecord,
  type PrivatePushOutboxJobInput,
  type ServerConversationSnapshot,
  type PublicCapabilitySnapshot,
  type StoredMessagePageRecord,
} from '../repositories/messageRepository.ts';
import { createMessageService } from './messageService.ts';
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
  const pushJobs: PrivatePushOutboxJobInput[] = [];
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
        createInitialConversation() { throw new Error('unused'); },
        createMessage(_id, message) { messages.push(message); },
        createIdempotencyRecord(id, record) { idempotency.set(id, record); },
        createPrivatePushOutboxJob(job) { pushJobs.push(job); },
        updateConversation(_id, update) { conversation.status = update.status; statuses.push(`conversation:${update.status}`); },
        updatePublicCapability(_hash, update) { capability.status = update.status; statuses.push(`capability:${update.status}`); },
        updateAlertStatus(_alertId, status) { statuses.push(`alert:${status}`); },
      };
      try {
        return await work(tx);
      } finally {
        release();
      }
    },
    async getCanonicalMessagePage() { return { messages: [] }; },
    async getCompatibleMessagePage(params) {
      assert.equal(params.visitorTokenHash, visitorHash);
      return { messages: [] };
    },
    async getOwnerConversations(ownerUid) {
      return conversation.ownerId === ownerUid ? [{ ...conversation }] : [];
    },
  };
  return { repository, messages, idempotency, statuses, pushJobs, conversation };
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
  assert.equal(fake.idempotency.size, 1);
  const id = [...fake.idempotency.keys()][0];
  const saved = JSON.stringify([id, ...fake.idempotency.values()]);
  assert.match(id, /^idem_[a-f0-9]{64}$/);
  assert.equal(saved.includes('a'.repeat(64)), false);
  assert.equal(fake.messages[0].channel, 'web');
  assert.equal(fake.messages[0].text, 'Please move');
  assert.ok(fake.statuses.includes('alert:new'));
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

  await service.sendOwnerMessage('conv_1', 'owner_uid', { message: 'I am checking now.' });
  const reply = fake.messages.at(-1);
  assert.equal(reply?.senderType, 'owner');
  assert.equal(reply && 'senderId' in reply ? reply.senderId : undefined, 'owner_uid');
  assert.equal(reply?.conversationId, 'conv_1');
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

test('visitor messages and owner sends while push is disabled do not enqueue jobs', async () => {
  const fake = fakeRepository();
  const disabled = createMessageService(fake.repository, { isPushEnabled: () => false });
  await disabled.sendVisitorMessage(token, { message: 'Visitor message' });
  await disabled.sendOwnerMessage('conv_1', 'owner_uid', { message: 'Owner reply' });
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
