import { FieldPath, FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';

const JOB_ID_PATTERN = /^push_[a-f0-9]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const PAGE_SIZE = 10;

export type OutboxDeliveryStatus = 'accepted' | 'gone' | 'permanent' | 'skipped' | 'pending';

export interface PrivatePushOutboxJob {
  jobId: string;
  conversationId: string;
  messageId: string;
  status: 'pending' | 'leased' | 'complete' | 'failed' | 'expired';
  attemptCount: number;
  nextAttemptAt: number;
  expiresAt: number;
  leaseOwner?: string;
  leaseExpiresAt?: number;
  cursorPath?: string;
}

export interface PrivatePushBindingCandidate {
  subscriptionHash: string;
  bindingHash: string;
  conversationId: string;
  visitorTokenHash: string;
  status: string;
  generation: number;
  expiresAt: unknown;
}

interface SnapshotPort {
  id: string;
  exists: boolean;
  ref?: { path: string; parent?: { parent?: { id?: string } | null } | null };
  data(): unknown;
}

interface QueryPort {
  where(field: string, operator: '==' | '<=', value: unknown): QueryPort;
  orderBy(field: unknown, direction: 'asc' | 'desc'): QueryPort;
  startAfter(value: unknown): QueryPort;
  limit(value: number): QueryPort;
  get(): Promise<{ docs: SnapshotPort[] }>;
}

interface TransactionPort {
  get(reference: unknown): Promise<SnapshotPort>;
  update(reference: unknown, data: Record<string, unknown>): unknown;
  create(reference: unknown, data: Record<string, unknown>): unknown;
}

export interface VisitorPushOutboxFirestorePort {
  doc(path: string): unknown;
  collection(path: string): QueryPort;
  collectionGroup(name: string): QueryPort;
  get(reference: unknown): Promise<SnapshotPort>;
  runTransaction<T>(work: (transaction: TransactionPort) => Promise<T>): Promise<T>;
}

export class VisitorPushOutboxRepositoryError extends Error {
  constructor(readonly code: 'STORAGE_UNAVAILABLE' | 'INVALID_RECORD' | 'LEASE_LOST') {
    super(code);
    this.name = 'VisitorPushOutboxRepositoryError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function epoch(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value &&
    typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis(): number }).toMillis();
  }
  return Number.NaN;
}

function requireJob(snapshot: SnapshotPort): PrivatePushOutboxJob {
  const data = snapshot.data();
  if (!snapshot.exists || !isRecord(data) || !JOB_ID_PATTERN.test(snapshot.id) ||
    data.jobId !== snapshot.id || !ID_PATTERN.test(String(data.conversationId || '')) ||
    !ID_PATTERN.test(String(data.messageId || '')) ||
    !['pending', 'leased', 'complete', 'failed', 'expired'].includes(String(data.status)) ||
    !Number.isSafeInteger(data.attemptCount) || Number(data.attemptCount) < 0 ||
    !Number.isFinite(epoch(data.nextAttemptAt)) || !Number.isFinite(epoch(data.expiresAt))) {
    throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
  }
  return {
    jobId: snapshot.id,
    conversationId: String(data.conversationId),
    messageId: String(data.messageId),
    status: data.status as PrivatePushOutboxJob['status'],
    attemptCount: Number(data.attemptCount),
    nextAttemptAt: epoch(data.nextAttemptAt),
    expiresAt: epoch(data.expiresAt),
    ...(typeof data.leaseOwner === 'string' ? { leaseOwner: data.leaseOwner } : {}),
    ...(Number.isFinite(epoch(data.leaseExpiresAt)) ? { leaseExpiresAt: epoch(data.leaseExpiresAt) } : {}),
    ...(typeof data.cursorPath === 'string' ? { cursorPath: data.cursorPath } : {}),
  };
}

function bindingFromSnapshot(snapshot: SnapshotPort, conversationId: string): PrivatePushBindingCandidate {
  const record = snapshot.data();
  const path = snapshot.ref?.path || '';
  const parts = path.split('/');
  const subscriptionHash = snapshot.ref?.parent?.parent?.id || parts[1] || '';
  if (!isRecord(record) || parts.length !== 4 || parts[0] !== 'privatePushSubscriptions' ||
    parts[2] !== 'conversationBindings' || parts[3] !== snapshot.id ||
    !HASH_PATTERN.test(subscriptionHash) || !HASH_PATTERN.test(snapshot.id) ||
    record.conversationId !== conversationId || !HASH_PATTERN.test(String(record.visitorTokenHash || '')) ||
    !['active', 'revoked', 'expired'].includes(String(record.status)) ||
    !Number.isSafeInteger(record.generation) || Number(record.generation) < 1 ||
    !Number.isFinite(epoch(record.expiresAt))) {
    throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
  }
  return {
    subscriptionHash,
    bindingHash: snapshot.id,
    conversationId,
    visitorTokenHash: String(record.visitorTokenHash),
    status: String(record.status),
    generation: Number(record.generation),
    expiresAt: record.expiresAt,
  };
}

function deliveryPath(jobId: string, deliveryId: string): string {
  if (!JOB_ID_PATTERN.test(jobId) || !HASH_PATTERN.test(deliveryId)) {
    throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
  }
  return `privatePushOutbox/${jobId}/deliveries/${deliveryId}`;
}

function createRepository(firestore: VisitorPushOutboxFirestorePort) {
  const jobRef = (jobId: string) => {
    if (!JOB_ID_PATTERN.test(jobId)) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
    return firestore.doc(`privatePushOutbox/${jobId}`);
  };

  return {
    async listDue(now: Date, limit = 1): Promise<PrivatePushOutboxJob[]> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 5) {
        throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      }
      const timestamp = Timestamp.fromDate(now);
      try {
        const [pending, expiredLeases] = await Promise.all([
          firestore.collection('privatePushOutbox')
            .where('status', '==', 'pending').where('nextAttemptAt', '<=', timestamp)
            .orderBy('nextAttemptAt', 'asc').limit(limit).get(),
          firestore.collection('privatePushOutbox')
            .where('status', '==', 'leased').where('leaseExpiresAt', '<=', timestamp)
            .orderBy('leaseExpiresAt', 'asc').limit(limit).get(),
        ]);
        const seen = new Set<string>();
        return [...pending.docs, ...expiredLeases.docs]
          .filter((document) => !seen.has(document.id) && Boolean(seen.add(document.id)))
          .map(requireJob)
          .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
          .slice(0, limit);
      } catch (error) {
        if (error instanceof VisitorPushOutboxRepositoryError) throw error;
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async claim(jobId: string, workerId: string, now: Date, leaseMs: number): Promise<PrivatePushOutboxJob | null> {
      const reference = jobRef(jobId);
      try {
        return await firestore.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(reference);
          if (!snapshot.exists) return null;
          const job = requireJob(snapshot);
          if (job.expiresAt <= now.getTime()) {
            transaction.update(reference, { status: 'expired', leaseOwner: FieldValue.delete(), leaseExpiresAt: FieldValue.delete() });
            return null;
          }
          const due = job.status === 'pending' && job.nextAttemptAt <= now.getTime();
          const recoverable = job.status === 'leased' && (job.leaseExpiresAt || 0) <= now.getTime();
          if (!due && !recoverable) return null;
          const leaseExpiresAt = new Date(now.getTime() + leaseMs);
          transaction.update(reference, {
            status: 'leased',
            leaseOwner: workerId,
            leaseExpiresAt: Timestamp.fromDate(leaseExpiresAt),
            attemptCount: job.attemptCount + 1,
          });
          return { ...job, status: 'leased', leaseOwner: workerId,
            leaseExpiresAt: leaseExpiresAt.getTime(), attemptCount: job.attemptCount + 1 };
        });
      } catch (error) {
        if (error instanceof VisitorPushOutboxRepositoryError) throw error;
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async getMessage(conversationId: string, messageId: string): Promise<Record<string, unknown> | null> {
      if (!ID_PATTERN.test(conversationId) || !ID_PATTERN.test(messageId)) {
        throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      }
      try {
        const snapshot = await firestore.get(firestore.doc(`conversations/${conversationId}/messages/${messageId}`));
        const data = snapshot.data();
        return snapshot.exists && isRecord(data) ? data : null;
      } catch {
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async getConversation(conversationId: string): Promise<Record<string, unknown> | null> {
      if (!ID_PATTERN.test(conversationId)) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      try {
        const snapshot = await firestore.get(firestore.doc(`conversations/${conversationId}`));
        const data = snapshot.data();
        return snapshot.exists && isRecord(data) ? data : null;
      } catch {
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async listConversationBindings(conversationId: string, cursorPath?: string): Promise<{
      bindings: PrivatePushBindingCandidate[];
      hasMore: boolean;
      nextCursorPath?: string;
    }> {
      if (!ID_PATTERN.test(conversationId)) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      try {
        let query = firestore.collectionGroup('conversationBindings')
          .where('conversationId', '==', conversationId)
          .orderBy(FieldPath.documentId(), 'asc');
        if (cursorPath) {
          if (!/^privatePushSubscriptions\/[a-f0-9]{64}\/conversationBindings\/[a-f0-9]{64}$/.test(cursorPath)) {
            throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
          }
          const cursorSnapshot = await firestore.get(firestore.doc(cursorPath));
          if (!cursorSnapshot.exists) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
          query = query.startAfter(cursorSnapshot);
        }
        const result = await query.limit(PAGE_SIZE + 1).get();
        const hasMore = result.docs.length > PAGE_SIZE;
        const page = result.docs.slice(0, PAGE_SIZE);
        const bindings = page.map((snapshot) => bindingFromSnapshot(snapshot, conversationId));
        return {
          bindings,
          hasMore,
          ...(hasMore && page.length ? { nextCursorPath: page[page.length - 1].ref?.path } : {}),
        };
      } catch (error) {
        if (error instanceof VisitorPushOutboxRepositoryError) throw error;
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async getSubscription(subscriptionHash: string): Promise<Record<string, unknown> | null> {
      if (!HASH_PATTERN.test(subscriptionHash)) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      try {
        const snapshot = await firestore.get(firestore.doc(`privatePushSubscriptions/${subscriptionHash}`));
        const data = snapshot.data();
        return snapshot.exists && isRecord(data) ? data : null;
      } catch {
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async getDelivery(jobId: string, id: string): Promise<Record<string, unknown> | null> {
      try {
        const snapshot = await firestore.get(firestore.doc(deliveryPath(jobId, id)));
        const data = snapshot.data();
        return snapshot.exists && isRecord(data) ? data : null;
      } catch {
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async saveDelivery(input: {
      jobId: string; workerId: string; deliveryId: string; subscriptionHash: string;
      bindingHash: string; status: OutboxDeliveryStatus; attemptCount: number;
      now: Date; expiresAt: number; nextAttemptAt?: number; acceptedAt?: number; category?: string;
    }): Promise<void> {
      const parent = jobRef(input.jobId);
      const child = firestore.doc(deliveryPath(input.jobId, input.deliveryId));
      if (!HASH_PATTERN.test(input.subscriptionHash) || !HASH_PATTERN.test(input.bindingHash) ||
        !Number.isSafeInteger(input.attemptCount) || input.attemptCount < 0 ||
        (input.category && !/^[a-z_]{1,40}$/.test(input.category))) {
        throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      }
      try {
        await firestore.runTransaction(async (transaction) => {
          const [jobSnapshot, deliverySnapshot] = await Promise.all([
            transaction.get(parent), transaction.get(child),
          ]);
          const job = requireJob(jobSnapshot);
          if (job.status !== 'leased' || job.leaseOwner !== input.workerId) {
            throw new VisitorPushOutboxRepositoryError('LEASE_LOST');
          }
          const previous = deliverySnapshot.exists ? deliverySnapshot.data() : null;
          if (previous !== null && !isRecord(previous)) throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
          if (isRecord(previous) && ['accepted', 'gone', 'permanent', 'skipped'].includes(String(previous.status))) return;
          const record: Record<string, unknown> = {
            deliveryId: input.deliveryId,
            subscriptionHash: input.subscriptionHash,
            bindingHash: input.bindingHash,
            status: input.status,
            attemptCount: input.attemptCount,
            expiresAt: Timestamp.fromMillis(input.expiresAt),
            updatedAt: Timestamp.fromDate(input.now),
            ...(input.nextAttemptAt !== undefined ? { nextAttemptAt: Timestamp.fromMillis(input.nextAttemptAt) } : {}),
            ...(input.acceptedAt !== undefined ? { acceptedAt: Timestamp.fromMillis(input.acceptedAt) } : {}),
            ...(input.category ? { category: input.category } : {}),
          };
          if (deliverySnapshot.exists) transaction.update(child, record);
          else transaction.create(child, { ...record, createdAt: Timestamp.fromDate(input.now) });
        });
      } catch (error) {
        if (error instanceof VisitorPushOutboxRepositoryError) throw error;
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },

    async finishPage(input: {
      jobId: string; workerId: string; now: Date; status: 'pending' | 'complete' | 'failed' | 'expired';
      nextAttemptAt?: number; cursorPath?: string; failureCategory?: string; resetAttempts?: boolean;
    }): Promise<void> {
      const reference = jobRef(input.jobId);
      if (input.cursorPath && !/^privatePushSubscriptions\/[a-f0-9]{64}\/conversationBindings\/[a-f0-9]{64}$/.test(input.cursorPath)) {
        throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      }
      if (input.failureCategory && !/^[a-z_]{1,40}$/.test(input.failureCategory)) {
        throw new VisitorPushOutboxRepositoryError('INVALID_RECORD');
      }
      try {
        await firestore.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(reference);
          const job = requireJob(snapshot);
          if (job.status !== 'leased' || job.leaseOwner !== input.workerId) {
            throw new VisitorPushOutboxRepositoryError('LEASE_LOST');
          }
          transaction.update(reference, {
            status: input.status,
            updatedAt: Timestamp.fromDate(input.now),
            ...(input.nextAttemptAt !== undefined ? { nextAttemptAt: Timestamp.fromMillis(input.nextAttemptAt) } : {}),
            ...(input.cursorPath !== undefined ? { cursorPath: input.cursorPath } : {}),
            ...(input.failureCategory ? { lastFailureCategory: input.failureCategory } : {}),
            ...(input.status === 'complete' || input.status === 'failed' || input.status === 'expired'
              ? { completedAt: Timestamp.fromDate(input.now) } : {}),
            ...(input.resetAttempts ? { attemptCount: 0 } : {}),
            leaseOwner: FieldValue.delete(),
            leaseExpiresAt: FieldValue.delete(),
          });
        });
      } catch (error) {
        if (error instanceof VisitorPushOutboxRepositoryError) throw error;
        throw new VisitorPushOutboxRepositoryError('STORAGE_UNAVAILABLE');
      }
    },
  };
}

export function createVisitorPushOutboxRepository(db: Firestore) {
  const port: VisitorPushOutboxFirestorePort = {
    doc: (path) => db.doc(path),
    collection: (path) => db.collection(path) as unknown as QueryPort,
    collectionGroup: (name) => db.collectionGroup(name) as unknown as QueryPort,
    get: (reference) => (reference as DocumentReference).get(),
    runTransaction: (work) => db.runTransaction((transaction) => work(transaction as unknown as TransactionPort)),
  };
  return createRepository(port);
}

export function createVisitorPushOutboxRepositoryForTesting(port: VisitorPushOutboxFirestorePort) {
  return createRepository(port);
}
