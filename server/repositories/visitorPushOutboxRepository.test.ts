import assert from 'node:assert/strict';
import test from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import {
  createVisitorPushOutboxRepositoryForTesting,
  type VisitorPushOutboxFirestorePort,
} from './visitorPushOutboxRepository.ts';

class FakeOutboxFirestore implements VisitorPushOutboxFirestorePort {
  readonly records = new Map<string, Record<string, unknown>>();
  private tail: Promise<void> = Promise.resolve();

  doc(path: string) { return { path }; }

  collection(path: string) {
    const filters: Array<{ field: string; operator: '==' | '<='; value: unknown }> = [];
    let maximum = Number.POSITIVE_INFINITY;
    let order: { field: string; direction: 'asc' | 'desc' } | undefined;
    const query = {
      where: (field: string, operator: '==' | '<=', value: unknown) => {
        filters.push({ field, operator, value });
        return query;
      },
      orderBy: (field: unknown, direction: 'asc' | 'desc') => {
        order = { field: String(field), direction };
        return query;
      },
      startAfter: () => query,
      limit: (count: number) => { maximum = count; return query; },
      async get() {
        const docs = [...thisDb.records.entries()]
          .filter(([pathName]) => pathName.startsWith(path + '/') && !pathName.slice(path.length + 1).includes('/'))
          .filter(([, data]) => filters.every(({ field, operator, value }) => {
            if (operator === '==') return data[field] === value;
            const toMillis = (item: unknown) => item && typeof item === 'object' && 'toMillis' in item
              ? (item as { toMillis(): number }).toMillis() : Number(item);
            return toMillis(data[field]) <= toMillis(value);
          }))
          .sort((left, right) => {
            if (!order) return left[0].localeCompare(right[0]);
            const a = order.field === 'FieldPath { privateField: "__name__" }'
              ? left[0] : left[1][order.field];
            const b = order.field === 'FieldPath { privateField: "__name__" }'
              ? right[0] : right[1][order.field];
            const am = a && typeof a === 'object' && 'toMillis' in a ? (a as { toMillis(): number }).toMillis() : String(a);
            const bm = b && typeof b === 'object' && 'toMillis' in b ? (b as { toMillis(): number }).toMillis() : String(b);
            return (am < bm ? -1 : am > bm ? 1 : 0) * (order!.direction === 'asc' ? 1 : -1);
          })
          .slice(0, maximum)
          .map(([pathName, data]) => ({
            id: pathName.split('/').at(-1)!, exists: true, data: () => data,
          }));
        return { docs };
      },
    };
    const thisDb = this;
    return query;
  }

  collectionGroup(name: string) { return this.collection(name); }

  async get(reference: unknown) {
    const path = String((reference as { path?: string }).path || reference);
    const data = this.records.get(path);
    return { id: path.split('/').at(-1)!, exists: Boolean(data), data: () => data };
  }

  runTransaction<T>(work: (transaction: any) => Promise<T>): Promise<T> {
    const result = this.tail.then(() => work({
      get: async (reference: { path: string }) => {
        const data = this.records.get(reference.path);
        return { id: reference.path.split('/').at(-1)!, exists: Boolean(data), data: () => data };
      },
      update: (reference: { path: string }, data: Record<string, unknown>) => {
        const existing = this.records.get(reference.path);
        if (!existing) throw new Error('missing record');
        this.records.set(reference.path, { ...existing, ...data });
      },
      create: (reference: { path: string }, data: Record<string, unknown>) => {
        if (this.records.has(reference.path)) throw new Error('exists');
        this.records.set(reference.path, { ...data });
      },
    }));
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

const jobId = `push_${'a'.repeat(64)}`;
const conversationId = 'conversation_outbox_01';
const messageId = 'message_outbox_01';

function seed(db: FakeOutboxFirestore, status = 'pending', at = new Date('2026-12-06T12:00:00Z')) {
  db.records.set(`privatePushOutbox/${jobId}`, {
    jobId, conversationId, messageId, status, attemptCount: 0,
    createdAt: Timestamp.fromDate(at), expiresAt: Timestamp.fromDate(new Date(at.getTime() + 7 * 86400_000)),
    nextAttemptAt: Timestamp.fromDate(at),
  });
}

test('atomically claims one job and allows recovery only after the lease expires', async () => {
  const db = new FakeOutboxFirestore();
  const repository = createVisitorPushOutboxRepositoryForTesting(db);
  const now = new Date('2026-12-06T12:00:00Z');
  seed(db, 'pending', now);
  assert.equal((await repository.listDue(now, 2)).length, 1);

  const claims = await Promise.all([
    repository.claim(jobId, 'worker_a', now, 60_000),
    repository.claim(jobId, 'worker_b', now, 60_000),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(claims.find(Boolean)?.status, 'leased');
  assert.equal((await repository.listDue(new Date(now.getTime() + 30_000), 2)).length, 0);

  const recoveredAt = new Date(now.getTime() + 60_001);
  assert.equal((await repository.listDue(recoveredAt, 2)).length, 1);
  const recovered = await repository.claim(jobId, 'worker_c', recoveredAt, 60_000);
  assert.equal(recovered?.leaseOwner, 'worker_c');
  assert.equal(recovered?.attemptCount, 2);
});

test('expired outbox jobs are not claimable and are marked expired', async () => {
  const db = new FakeOutboxFirestore();
  const repository = createVisitorPushOutboxRepositoryForTesting(db);
  const now = new Date('2026-12-06T12:00:00Z');
  seed(db, 'pending', new Date(now.getTime() - 8 * 86400_000));
  const result = await repository.claim(jobId, 'worker_a', now, 60_000);
  assert.equal(result, null);
  assert.equal(db.records.get(`privatePushOutbox/${jobId}`)?.status, 'expired');
});
