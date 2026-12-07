import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVisitorPushRestorationRepositoryForTesting,
  type VisitorPushRestorationFirestorePort,
} from './visitorPushRestorationRepository.ts';
import { createVisitorPushBindingHash } from '../services/visitorPushService.ts';

class FakeFirestore implements VisitorPushRestorationFirestorePort {
  readonly records = new Map<string, Record<string, unknown>>();
  private tail: Promise<void> = Promise.resolve();

  doc(path: string): string { return path; }

  runTransaction<T>(work: Parameters<VisitorPushRestorationFirestorePort['runTransaction']>[0]): Promise<T> {
    const result = this.tail.then(() => work({
      async get(reference) {
        const record = thisDb.records.get(String(reference));
        return { exists: Boolean(record), data: () => record };
      },
      create(reference, data) {
        const key = String(reference);
        if (thisDb.records.has(key)) throw new Error('already exists');
        thisDb.records.set(key, { ...data });
      },
      update(reference, data) {
        const key = String(reference);
        const record = thisDb.records.get(key);
        if (!record) throw new Error('missing record');
        thisDb.records.set(key, { ...record, ...data });
      },
    }) as Promise<T>);
    const thisDb = this;
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

const now = new Date('2026-12-01T00:00:00.000Z');
const eventHash = 'a'.repeat(64);
const subscriptionHash = 'b'.repeat(64);
const visitorTokenHash = 'c'.repeat(64);
const conversationId = 'conversation_123';
const bindingHash = createVisitorPushBindingHash(conversationId, visitorTokenHash);
const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

function fixture() {
  const db = new FakeFirestore();
  db.records.set(`conversations/${conversationId}`, {
    conversationId, ownerId: 'owner_uid', status: 'active', alertId: 'alert_123',
  });
  db.records.set(`publicConversations/${visitorTokenHash}`, {
    conversationId, vehicleLabel: 'Vehicle', issueCategory: 'Parking',
  });
  db.records.set(`privatePushSubscriptions/${subscriptionHash}`, {
    status: 'active', generation: 1, expiresAt,
    subscriptionFingerprint: 'fingerprint', keyVersion: 1,
  });
  db.records.set(`privatePushSubscriptions/${subscriptionHash}/conversationBindings/${bindingHash}`, {
    status: 'active', generation: 1, expiresAt, conversationId, visitorTokenHash,
  });
  return { db, repository: createVisitorPushRestorationRepositoryForTesting(db) };
}

async function createEvent(repository: ReturnType<typeof createVisitorPushRestorationRepositoryForTesting>) {
  await repository.createOwnerReplyEvent({
    eventHash, subscriptionHash, conversationId, bindingHash, now, expiresAt,
  });
}

function exchange(repository: ReturnType<typeof createVisitorPushRestorationRepositoryForTesting>, options: {
  candidateGrantId?: string; candidateKeyVersion?: number; subHash?: string; at?: Date;
} = {}) {
  return repository.exchangeEvent({
    eventHash,
    subscriptionHash: options.subHash || subscriptionHash,
    now: options.at || now,
    candidateGrantId: options.candidateGrantId || 'grant_id_abcdefghijklmnop',
    candidateKeyVersion: options.candidateKeyVersion || 1,
    verifyStoredSubscription: async () => true,
  });
}

test('creates private owner-reply event using only hashed identifiers and expected retention', async () => {
  const { db, repository } = fixture();
  await createEvent(repository);
  const event = db.records.get(`privatePushRestorationEvents/${eventHash}`)!;
  assert.equal(event.eventType, 'owner_reply');
  assert.equal(event.status, 'active');
  assert.equal((event.expiresAt as { toMillis(): number }).toMillis(), expiresAt.getTime());
  assert.equal(JSON.stringify(event).includes(visitorTokenHash), false);
  assert.equal(JSON.stringify(event).includes(subscriptionHash), true);
});

test('reuses one valid restoration event when delivery retries repeat the deterministic event hash', async () => {
  const { db, repository } = fixture();
  await createEvent(repository);
  const original = db.records.get(`privatePushRestorationEvents/${eventHash}`);
  await createEvent(repository);
  assert.deepEqual(db.records.get(`privatePushRestorationEvents/${eventHash}`), original);
});

test('rejects event creation when subscription, binding, capability or conversation is unavailable', async () => {
  for (const removePath of [
    `privatePushSubscriptions/${subscriptionHash}`,
    `privatePushSubscriptions/${subscriptionHash}/conversationBindings/${bindingHash}`,
    `publicConversations/${visitorTokenHash}`,
    `conversations/${conversationId}`,
  ]) {
    const { db, repository } = fixture();
    db.records.delete(removePath);
    await assert.rejects(createEvent(repository));
  }
});

test('rejects expired subscriptions, revoked bindings, and terminal conversations', async () => {
  for (const mutate of [
    (db: FakeFirestore) => db.records.set(`privatePushSubscriptions/${subscriptionHash}`, {
      ...db.records.get(`privatePushSubscriptions/${subscriptionHash}`), expiresAt: new Date(now.getTime() - 1),
    }),
    (db: FakeFirestore) => db.records.set(`privatePushSubscriptions/${subscriptionHash}/conversationBindings/${bindingHash}`, {
      ...db.records.get(`privatePushSubscriptions/${subscriptionHash}/conversationBindings/${bindingHash}`), status: 'revoked',
    }),
    (db: FakeFirestore) => db.records.set(`conversations/${conversationId}`, {
      conversationId, ownerId: 'owner_uid', status: 'resolved',
    }),
  ]) {
    const { db, repository } = fixture();
    mutate(db);
    await assert.rejects(createEvent(repository));
  }
});

test('exchange is idempotent under concurrent retries and pins one subscription and grant', async () => {
  const { db, repository } = fixture();
  await createEvent(repository);
  const [first, retry] = await Promise.all([
    exchange(repository, { candidateGrantId: 'grant_A_abcdefghijklmnop' }),
    exchange(repository, { candidateGrantId: 'grant_B_abcdefghijklmnop' }),
  ]);
  assert.equal(first.grantId, retry.grantId);
  assert.equal(first.expiresAt, retry.expiresAt);
  assert.equal(db.records.get(`privatePushRestorationEvents/${eventHash}`)?.status, 'exchanged');
  await assert.rejects(exchange(repository, { subHash: 'd'.repeat(64) }));
});

test('exchange and history authorization reject expired, revoked, terminal, and cross-conversation access', async () => {
  const { db, repository } = fixture();
  await createEvent(repository);
  const grant = await exchange(repository);
  await assert.rejects(repository.authorizeHistory({
    version: 1, scope: 'conversation:history:read', conversationId,
    subscriptionHash, eventHash, grantId: grant.grantId, keyVersion: grant.keyVersion,
    issuedAt: grant.issuedAt, expiresAt: grant.expiresAt,
  }, new Date(grant.expiresAt)));
  const changed = { ...grant, conversationId: 'another_conversation' };
  await assert.rejects(repository.authorizeHistory({
    version: 1, scope: 'conversation:history:read', conversationId: changed.conversationId,
    subscriptionHash, eventHash, grantId: grant.grantId, keyVersion: grant.keyVersion,
    issuedAt: grant.issuedAt, expiresAt: grant.expiresAt,
  }, now));
  db.records.set(`conversations/${conversationId}`, { conversationId, ownerId: 'owner_uid', status: 'closed' });
  await assert.rejects(repository.authorizeHistory({
    version: 1, scope: 'conversation:history:read', conversationId,
    subscriptionHash, eventHash, grantId: grant.grantId, keyVersion: grant.keyVersion,
    issuedAt: grant.issuedAt, expiresAt: grant.expiresAt,
  }, now));
});

test('expired event and revoked or expired subscription cannot be exchanged', async () => {
  {
    const { db, repository } = fixture();
    await createEvent(repository);
    db.records.set(`privatePushRestorationEvents/${eventHash}`, {
      ...db.records.get(`privatePushRestorationEvents/${eventHash}`),
      expiresAt: new Date(now.getTime() - 1),
    });
    await assert.rejects(exchange(repository));
  }
  for (const status of ['revoked', 'expired']) {
    const { db, repository } = fixture();
    await createEvent(repository);
    db.records.set(`privatePushSubscriptions/${subscriptionHash}`, {
      ...db.records.get(`privatePushSubscriptions/${subscriptionHash}`), status,
    });
    await assert.rejects(exchange(repository));
  }
});
