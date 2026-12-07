import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import { createVisitorPushBindingHash } from '../services/visitorPushService.ts';
import {
  isVisitorPushSubscriptionActive,
  type EncryptedPushSubscription,
} from '../services/visitorPushService.ts';

const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_BINDINGS_TO_RECONCILE = 100;

export type VisitorPushRepositoryErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'INVALID_RECORD'
  | 'SUBSCRIPTION_CONFLICT';

export class VisitorPushRepositoryError extends Error {
  readonly code: VisitorPushRepositoryErrorCode;

  constructor(code: VisitorPushRepositoryErrorCode) {
    super(code);
    this.name = 'VisitorPushRepositoryError';
    this.code = code;
  }
}

interface SnapshotPort {
  exists: boolean;
  data(): unknown;
  docs?: SnapshotPort[];
}

interface TransactionPort {
  get(reference: unknown): Promise<SnapshotPort>;
  set(reference: unknown, data: Record<string, unknown>): unknown;
  update(reference: unknown, data: Record<string, unknown>): unknown;
  deleteField(): unknown;
}

interface CollectionQueryPort {
  where(field: string, operator: '==' | '>', value: unknown): CollectionQueryPort;
  limit(count: number): CollectionQueryPort;
}

export interface VisitorPushFirestorePort {
  doc(path: string): unknown;
  collection(path: string): CollectionQueryPort;
  get(reference: unknown): Promise<SnapshotPort>;
  runTransaction<T>(work: (transaction: TransactionPort) => Promise<T>): Promise<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readGeneration(value: unknown): number {
  if (value === undefined) return 1;
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new VisitorPushRepositoryError('INVALID_RECORD');
  }
  return value as number;
}

function asTimestamp(date: Date): Timestamp {
  if (!Number.isFinite(date.getTime())) throw new VisitorPushRepositoryError('INVALID_RECORD');
  return Timestamp.fromDate(date);
}

function timestampMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'toMillis' in value &&
    typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis(): number }).toMillis();
  }
  return Number.NaN;
}

function createRepository(
  firestore: VisitorPushFirestorePort,
) {
  return {
    async register(input: {
      subscriptionHash: string;
      subscriptionFingerprint: string;
      encryptedSubscription: EncryptedPushSubscription;
      conversationId: string;
      visitorTokenHash: string;
      now: Date;
      expiresAt: Date;
    }): Promise<void> {
      if (
        !/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !/^[a-f0-9]{64}$/.test(input.subscriptionFingerprint) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId)
      ) throw new VisitorPushRepositoryError('INVALID_RECORD');
      const timestamp = asTimestamp(input.now);
      const expiry = asTimestamp(input.expiresAt);
      const subscriptionRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash,
      );
      const bindingHash = createVisitorPushBindingHash(
        input.conversationId,
        input.visitorTokenHash,
      );
      const bindingRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash +
          '/conversationBindings/' + bindingHash,
      );
      const bindingsCollection = firestore.collection(
        'privatePushSubscriptions/' + input.subscriptionHash + '/conversationBindings',
      );

      await firestore.runTransaction(async (transaction) => {
        const subscriptionSnapshot = await transaction.get(subscriptionRef);
        const bindingSnapshot = await transaction.get(bindingRef);
        const existingSubscription = subscriptionSnapshot.exists
          ? subscriptionSnapshot.data()
          : null;
        const existingBinding = bindingSnapshot.exists ? bindingSnapshot.data() : null;
        if (
          existingSubscription !== null && !isRecord(existingSubscription) ||
          existingBinding !== null && !isRecord(existingBinding)
        ) throw new VisitorPushRepositoryError('INVALID_RECORD');
        const subscriptionRecord = isRecord(existingSubscription) ? existingSubscription : {};
        const bindingRecord = isRecord(existingBinding) ? existingBinding : {};
        const parentUnexpired = subscriptionRecord.status === 'active' &&
          timestampMillis(subscriptionRecord.expiresAt) > input.now.getTime();
        if (
          parentUnexpired &&
          subscriptionRecord.subscriptionFingerprint !== input.subscriptionFingerprint
        ) throw new VisitorPushRepositoryError('SUBSCRIPTION_CONFLICT');
        const generation = readGeneration(subscriptionRecord.generation);
        const bindingWasActive = isVisitorPushSubscriptionActive(
          subscriptionRecord,
          bindingRecord,
          input.now.getTime(),
        );
        const storedBindingCount = subscriptionRecord.activeBindingCount;
        let bindingCount = 0;
        if (subscriptionSnapshot.exists && parentUnexpired) {
          if (storedBindingCount === null || storedBindingCount === undefined) {
            // One-time compatibility read for Phase 2 records written before counts existed.
            const legacyBindings = await transaction.get(
              bindingsCollection
                .where('generation', '==', generation)
                .where('status', '==', 'active')
                .where('expiresAt', '>', asTimestamp(input.now))
                .limit(MAX_BINDINGS_TO_RECONCILE + 1),
            );
            if (!Array.isArray(legacyBindings.docs)) {
              throw new VisitorPushRepositoryError('INVALID_RECORD');
            }
            bindingCount = Math.min(MAX_BINDINGS_TO_RECONCILE, legacyBindings.docs.filter((snapshot) => {
              const record = snapshot.data();
              return isRecord(record) && isVisitorPushSubscriptionActive(
                subscriptionRecord,
                record,
                input.now.getTime(),
              );
            }).length);
          } else if (
            !Number.isSafeInteger(storedBindingCount) || (storedBindingCount as number) < 0
          ) {
            throw new VisitorPushRepositoryError('INVALID_RECORD');
          } else {
            bindingCount = storedBindingCount as number;
          }
        }

        transaction.set(subscriptionRef, {
          subscriptionHash: input.subscriptionHash,
          subscriptionFingerprint: input.subscriptionFingerprint,
          encryptedSubscription: input.encryptedSubscription,
          keyVersion: input.encryptedSubscription.keyVersion,
          status: 'active',
          generation,
          activeBindingCount: bindingCount + (bindingWasActive ? 0 : 1),
          createdAt: subscriptionRecord.createdAt || timestamp,
          updatedAt: timestamp,
          lastActivityAt: timestamp,
          expiresAt: expiry,
        });
        transaction.set(bindingRef, {
          conversationId: input.conversationId,
          visitorTokenHash: input.visitorTokenHash,
          status: 'active',
          generation,
          consentAt: timestamp,
          createdAt: bindingRecord.createdAt || timestamp,
          updatedAt: timestamp,
          expiresAt: expiry,
        });
      });
    },

    async getBindingStatus(input: {
      subscriptionHash: string;
      bindingHash: string;
      now: Date;
    }): Promise<boolean> {
      if (
        !/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !/^[a-f0-9]{64}$/.test(input.bindingHash)
      ) throw new VisitorPushRepositoryError('INVALID_RECORD');
      const subscriptionRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash,
      );
      const bindingRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash +
          '/conversationBindings/' + input.bindingHash,
      );
      const [subscriptionSnapshot, bindingSnapshot] = await Promise.all([
        firestore.get(subscriptionRef),
        firestore.get(bindingRef),
      ]);
      if (!subscriptionSnapshot.exists || !bindingSnapshot.exists) return false;
      const subscription = subscriptionSnapshot.data();
      const binding = bindingSnapshot.data();
      if (!isRecord(subscription) || !isRecord(binding)) return false;
      return isVisitorPushSubscriptionActive(
        subscription,
        binding,
        input.now.getTime(),
      );
    },

    async revokeConversationBinding(input: {
      subscriptionHash: string;
      bindingHash: string;
      now: Date;
    }): Promise<void> {
      if (
        !/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !/^[a-f0-9]{64}$/.test(input.bindingHash)
      ) throw new VisitorPushRepositoryError('INVALID_RECORD');
      const subscriptionRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash,
      );
      const bindingRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash +
          '/conversationBindings/' + input.bindingHash,
      );
      const bindingsCollection = firestore.collection(
        'privatePushSubscriptions/' + input.subscriptionHash + '/conversationBindings',
      );
      const timestamp = asTimestamp(input.now);
      await firestore.runTransaction(async (transaction) => {
        const subscriptionSnapshot = await transaction.get(subscriptionRef);
        const bindingSnapshot = await transaction.get(bindingRef);
        if (!subscriptionSnapshot.exists || !bindingSnapshot.exists) return;
        const parent = subscriptionSnapshot.data();
        const binding = bindingSnapshot.data();
        if (!isRecord(parent) || !isRecord(binding)) {
          throw new VisitorPushRepositoryError('INVALID_RECORD');
        }
        const bindingIsActive = isVisitorPushSubscriptionActive(
          parent,
          binding,
          input.now.getTime(),
        );
        if (!bindingIsActive) return;
        // Counts can become stale when sibling bindings expire without a write.
        // Reconcile inside the transaction before deciding whether to erase the
        // shared encrypted endpoint, so an expired sibling cannot keep it alive.
        const bindingSnapshotSet = await transaction.get(
          bindingsCollection
            .where('generation', '==', readGeneration(parent.generation))
            .where('status', '==', 'active')
            .where('expiresAt', '>', asTimestamp(input.now))
            .limit(MAX_BINDINGS_TO_RECONCILE + 1),
        );
        if (!Array.isArray(bindingSnapshotSet.docs)) {
          throw new VisitorPushRepositoryError('INVALID_RECORD');
        }
        const activeBindingCount = Math.min(MAX_BINDINGS_TO_RECONCILE + 1,
          bindingSnapshotSet.docs.reduce((count, snapshot) => {
          const record = snapshot.data();
          if (!isRecord(record)) throw new VisitorPushRepositoryError('INVALID_RECORD');
          return count + Number(isVisitorPushSubscriptionActive(
            parent,
            record,
            input.now.getTime(),
          ));
          }, 0));
        if (activeBindingCount < 1) throw new VisitorPushRepositoryError('INVALID_RECORD');
        const tombstoneExpiry = asTimestamp(
          new Date(input.now.getTime() + TOMBSTONE_RETENTION_MS),
        );
        transaction.update(bindingRef, {
          status: 'revoked',
          updatedAt: timestamp,
          expiresAt: tombstoneExpiry,
        });
        const remainingBindings = Math.min(MAX_BINDINGS_TO_RECONCILE, activeBindingCount - 1);
        if (remainingBindings === 0) {
          transaction.update(subscriptionRef, {
            status: 'revoked',
            generation: readGeneration(parent.generation) + 1,
            activeBindingCount: 0,
            updatedAt: timestamp,
            revokedAt: timestamp,
            expiresAt: tombstoneExpiry,
            encryptedSubscription: transaction.deleteField(),
            subscriptionFingerprint: transaction.deleteField(),
            lastActivityAt: transaction.deleteField(),
          });
        } else {
          transaction.update(subscriptionRef, {
            activeBindingCount: remainingBindings,
            updatedAt: timestamp,
          });
        }
      });
    },

    async revokeSubscription(input: {
      subscriptionHash: string;
      bindingHash: string;
      conversationId: string;
      visitorTokenHash: string;
      now: Date;
    }): Promise<void> {
      if (
        !/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !/^[a-f0-9]{64}$/.test(input.bindingHash) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId)
      ) {
        throw new VisitorPushRepositoryError('INVALID_RECORD');
      }
      const subscriptionRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash,
      );
      const bindingRef = firestore.doc(
        'privatePushSubscriptions/' + input.subscriptionHash +
          '/conversationBindings/' + input.bindingHash,
      );
      const timestamp = asTimestamp(input.now);
      await firestore.runTransaction(async (transaction) => {
        const subscriptionSnapshot = await transaction.get(subscriptionRef);
        const bindingSnapshot = await transaction.get(bindingRef);
        if (!subscriptionSnapshot.exists || !bindingSnapshot.exists) return;
        const record = subscriptionSnapshot.data();
        const binding = bindingSnapshot.data();
        if (!isRecord(record) || !isRecord(binding)) {
          throw new VisitorPushRepositoryError('INVALID_RECORD');
        }
        const generation = readGeneration(record.generation);
        if (
          record.status !== 'active' ||
          binding.conversationId !== input.conversationId ||
          binding.visitorTokenHash !== input.visitorTokenHash
        ) return;
        transaction.update(subscriptionRef, {
          status: 'revoked',
          generation: generation + 1,
          activeBindingCount: 0,
          updatedAt: timestamp,
          revokedAt: timestamp,
          expiresAt: asTimestamp(new Date(input.now.getTime() + TOMBSTONE_RETENTION_MS)),
          encryptedSubscription: transaction.deleteField(),
          subscriptionFingerprint: transaction.deleteField(),
          lastActivityAt: transaction.deleteField(),
        });
      });
    },

    async deactivateSubscription(input: {
      subscriptionHash: string;
      expectedGeneration: number;
      now: Date;
    }): Promise<void> {
      if (!/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 1) {
        throw new VisitorPushRepositoryError('INVALID_RECORD');
      }
      const subscriptionRef = firestore.doc(`privatePushSubscriptions/${input.subscriptionHash}`);
      const timestamp = asTimestamp(input.now);
      await firestore.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(subscriptionRef);
        if (!snapshot.exists) return;
        const record = snapshot.data();
        if (!isRecord(record)) throw new VisitorPushRepositoryError('INVALID_RECORD');
        if (record.status !== 'active' || record.generation !== input.expectedGeneration) return;
        const tombstoneExpiry = asTimestamp(new Date(input.now.getTime() + TOMBSTONE_RETENTION_MS));
        transaction.update(subscriptionRef, {
          status: 'revoked',
          generation: input.expectedGeneration + 1,
          activeBindingCount: 0,
          updatedAt: timestamp,
          revokedAt: timestamp,
          expiresAt: tombstoneExpiry,
          encryptedSubscription: transaction.deleteField(),
          subscriptionFingerprint: transaction.deleteField(),
          lastActivityAt: transaction.deleteField(),
        });
      });
    },
  };
}

export function createVisitorPushRepository(db: Firestore) {
  const port: VisitorPushFirestorePort = {
    doc: (path) => db.doc(path),
    collection: (path) => db.collection(path),
    get: (reference) => (reference as DocumentReference).get(),
    runTransaction: (work) => db.runTransaction((transaction) => work({
      get: (reference) => transaction.get(reference as DocumentReference),
      set: (reference, data) => transaction.set(reference as DocumentReference, data),
      update: (reference, data) => transaction.update(reference as DocumentReference, data),
      deleteField: () => FieldValue.delete(),
    })),
  };
  return createRepository(port);
}

/** Explicit adapter seam for unit tests; production routes use createVisitorPushRepository. */
export function createVisitorPushRepositoryForTesting(
  firestore: VisitorPushFirestorePort,
) {
  return createRepository(firestore);
}
