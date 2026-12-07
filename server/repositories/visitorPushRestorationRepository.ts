import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { createVisitorPushBindingHash, isVisitorPushSubscriptionActive } from '../services/visitorPushService.ts';

const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;
const GRANT_MAX_LIFETIME_MS = 10 * 60 * 1000;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const ELIGIBLE_STATUSES = new Set([
  'new', 'active', 'waiting_for_owner', 'waiting_for_visitor',
]);

export type VisitorPushRestorationErrorCode =
  | 'EVENT_UNAVAILABLE'
  | 'INVALID_RECORD'
  | 'STORAGE_UNAVAILABLE';

export class VisitorPushRestorationRepositoryError extends Error {
  constructor(readonly code: VisitorPushRestorationErrorCode) {
    super(code);
    this.name = 'VisitorPushRestorationRepositoryError';
  }
}

export interface VisitorRestorationGrantClaims {
  version: 1;
  scope: 'conversation:history:read';
  conversationId: string;
  subscriptionHash: string;
  eventHash: string;
  grantId: string;
  keyVersion: number;
  issuedAt: number;
  expiresAt: number;
}

export interface VisitorRestorationExchangeResult {
  conversationId: string;
  visitorTokenHash: string;
  grantId: string;
  keyVersion: number;
  issuedAt: number;
  expiresAt: number;
}

interface SnapshotPort {
  exists: boolean;
  data(): unknown;
}

interface TransactionPort {
  get(reference: unknown): Promise<SnapshotPort>;
  create(reference: unknown, data: Record<string, unknown>): unknown;
  update(reference: unknown, data: Record<string, unknown>): unknown;
}

export interface VisitorPushRestorationFirestorePort {
  doc(path: string): unknown;
  runTransaction<T>(work: (transaction: TransactionPort) => Promise<T>): Promise<T>;
}

interface RestorationRecordInput {
  eventHash: string;
  subscriptionHash: string;
  conversationId: string;
  bindingHash: string;
  now: Date;
}

interface StoredProof {
  subscription: Record<string, unknown>;
  binding: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function epoch(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value &&
    typeof value.toMillis === 'function') {
    const result = value.toMillis();
    return Number.isFinite(result) ? result : null;
  }
  return null;
}

function requireNow(value: Date): number {
  const result = value.getTime();
  if (!Number.isFinite(result)) throw new VisitorPushRestorationRepositoryError('INVALID_RECORD');
  return result;
}

function validateInput(input: RestorationRecordInput): void {
  if (
    !HASH_PATTERN.test(input.eventHash) ||
    !HASH_PATTERN.test(input.subscriptionHash) ||
    !HASH_PATTERN.test(input.bindingHash) ||
    !ID_PATTERN.test(input.conversationId)
  ) throw new VisitorPushRestorationRepositoryError('INVALID_RECORD');
}

function isEligibleConversation(value: Record<string, unknown>, conversationId: string): boolean {
  return value.conversationId === conversationId &&
    ID_PATTERN.test(conversationId) &&
    typeof value.ownerId === 'string' && value.ownerId.length > 0 &&
    typeof value.status === 'string' && ELIGIBLE_STATUSES.has(value.status);
}

function isEventValid(
  event: Record<string, unknown>,
  input: RestorationRecordInput,
): boolean {
  const now = requireNow(input.now);
  const createdAt = epoch(event.createdAt);
  const expiresAt = epoch(event.expiresAt);
  return event.subscriptionHash === input.subscriptionHash &&
    event.conversationId === input.conversationId &&
    event.bindingHash === input.bindingHash &&
    event.eventType === 'owner_reply' &&
    typeof event.status === 'string' && ['active', 'exchanged'].includes(event.status) &&
    createdAt !== null && createdAt <= now &&
    expiresAt !== null && expiresAt > now &&
    expiresAt <= createdAt + EVENT_RETENTION_MS;
}

export function createVisitorPushRestorationRepository(
  db: Firestore,
) {
  const port: VisitorPushRestorationFirestorePort = {
    doc: (path) => db.doc(path),
    runTransaction: (work) => db.runTransaction((transaction) => work({
      get: (reference) => transaction.get(reference as FirebaseFirestore.DocumentReference),
      create: (reference, data) => transaction.create(
        reference as FirebaseFirestore.DocumentReference,
        data,
      ),
      update: (reference, data) => transaction.update(
        reference as FirebaseFirestore.DocumentReference,
        data,
      ),
    })),
  };
  return createVisitorPushRestorationRepositoryForTesting(port);
}

export function createVisitorPushRestorationRepositoryForTesting(
  firestore: VisitorPushRestorationFirestorePort,
) {
  const eventPath = (hash: string) => `privatePushRestorationEvents/${hash}`;
  const subscriptionPath = (hash: string) => `privatePushSubscriptions/${hash}`;
  const bindingPath = (subscriptionHash: string, bindingHash: string) =>
    `${subscriptionPath(subscriptionHash)}/conversationBindings/${bindingHash}`;

  return {
    async createOwnerReplyEvent(input: RestorationRecordInput & { expiresAt: Date }): Promise<void> {
      validateInput(input);
      const now = requireNow(input.now);
      const expiresAt = input.expiresAt.getTime();
      if (expiresAt <= now || expiresAt > now + EVENT_RETENTION_MS) {
        throw new VisitorPushRestorationRepositoryError('INVALID_RECORD');
      }
      const eventRef = firestore.doc(eventPath(input.eventHash));
      const subscriptionRef = firestore.doc(subscriptionPath(input.subscriptionHash));
      const bindingRef = firestore.doc(bindingPath(input.subscriptionHash, input.bindingHash));
      const conversationRef = firestore.doc(`conversations/${input.conversationId}`);
      await firestore.runTransaction(async (transaction) => {
        const [subscriptionSnapshot, bindingSnapshot, conversationSnapshot, eventSnapshot] = await Promise.all([
          transaction.get(subscriptionRef),
          transaction.get(bindingRef),
          transaction.get(conversationRef),
          transaction.get(eventRef),
        ]);
        if (!subscriptionSnapshot.exists || !bindingSnapshot.exists || !conversationSnapshot.exists) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const subscription = subscriptionSnapshot.data();
        const binding = bindingSnapshot.data();
        const conversation = conversationSnapshot.data();
        if (!isRecord(subscription) || !isRecord(binding) || !isRecord(conversation) ||
          binding.conversationId !== input.conversationId ||
          typeof binding.visitorTokenHash !== 'string' ||
          createVisitorPushBindingHash(input.conversationId, binding.visitorTokenHash) !== input.bindingHash ||
          !isVisitorPushSubscriptionActive(subscription, binding, now) ||
          !isEligibleConversation(conversation, input.conversationId)) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const capabilitySnapshot = await transaction.get(
          firestore.doc(`publicConversations/${binding.visitorTokenHash}`),
        );
        const capability = capabilitySnapshot.data();
        if (!capabilitySnapshot.exists || !isRecord(capability) ||
          capability.conversationId !== input.conversationId) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        if (eventSnapshot.exists) {
          const existingEvent = eventSnapshot.data();
          if (!isRecord(existingEvent) || !isEventValid(existingEvent, input)) {
            throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
          }
          return;
        }
        transaction.create(eventRef, {
          subscriptionHash: input.subscriptionHash,
          conversationId: input.conversationId,
          bindingHash: input.bindingHash,
          eventType: 'owner_reply',
          createdAt: Timestamp.fromDate(input.now),
          expiresAt: Timestamp.fromDate(input.expiresAt),
          status: 'active',
        });
      });
    },

    async exchangeEvent(input: Pick<RestorationRecordInput, 'eventHash' | 'subscriptionHash' | 'now'> & {
      candidateGrantId: string;
      candidateKeyVersion: number;
      verifyStoredSubscription: (proof: StoredProof) => Promise<boolean>;
    }): Promise<VisitorRestorationExchangeResult> {
      if (!HASH_PATTERN.test(input.eventHash) || !HASH_PATTERN.test(input.subscriptionHash)) {
        throw new VisitorPushRestorationRepositoryError('INVALID_RECORD');
      }
      if (!/^[A-Za-z0-9_-]{22,64}$/.test(input.candidateGrantId) ||
        !Number.isSafeInteger(input.candidateKeyVersion) || input.candidateKeyVersion < 1) {
        throw new VisitorPushRestorationRepositoryError('INVALID_RECORD');
      }
      const now = requireNow(input.now);
      const eventRef = firestore.doc(eventPath(input.eventHash));
      const result = await firestore.runTransaction(async (transaction) => {
        const eventSnapshot = await transaction.get(eventRef);
        if (!eventSnapshot.exists || !isRecord(eventSnapshot.data())) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const event = eventSnapshot.data() as Record<string, unknown>;
        const conversationId = event.conversationId;
        const bindingHash = event.bindingHash;
        if (typeof conversationId !== 'string' || !ID_PATTERN.test(conversationId) ||
          typeof bindingHash !== 'string' || !HASH_PATTERN.test(bindingHash)) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const recordInput: RestorationRecordInput = {
          eventHash: input.eventHash,
          subscriptionHash: input.subscriptionHash,
          conversationId,
          bindingHash,
          now: input.now,
        };
        if (!isEventValid(event, recordInput)) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const subscriptionRef = firestore.doc(subscriptionPath(input.subscriptionHash));
        const bindingRef = firestore.doc(bindingPath(input.subscriptionHash, bindingHash));
        const conversationRef = firestore.doc(`conversations/${conversationId}`);
        const [subscriptionSnapshot, bindingSnapshot, conversationSnapshot] = await Promise.all([
          transaction.get(subscriptionRef),
          transaction.get(bindingRef),
          transaction.get(conversationRef),
        ]);
        if (!subscriptionSnapshot.exists || !bindingSnapshot.exists || !conversationSnapshot.exists) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const subscription = subscriptionSnapshot.data();
        const binding = bindingSnapshot.data();
        const conversation = conversationSnapshot.data();
        if (!isRecord(subscription) || !isRecord(binding) || !isRecord(conversation) ||
          binding.conversationId !== conversationId ||
          typeof binding.visitorTokenHash !== 'string' ||
          !HASH_PATTERN.test(binding.visitorTokenHash) ||
          createVisitorPushBindingHash(conversationId, binding.visitorTokenHash) !== bindingHash ||
          !isVisitorPushSubscriptionActive(subscription, binding, now) ||
          !isEligibleConversation(conversation, conversationId)) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const capabilitySnapshot = await transaction.get(
          firestore.doc(`publicConversations/${binding.visitorTokenHash}`),
        );
        const capability = capabilitySnapshot.data();
        if (!capabilitySnapshot.exists || !isRecord(capability) ||
          capability.conversationId !== conversationId) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        if (!await input.verifyStoredSubscription({ subscription, binding })) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }

        if (event.status === 'exchanged') {
          const issuedAt = epoch(event.exchangeIssuedAt);
          const expiresAt = epoch(event.exchangeExpiresAt);
          const grantId = event.exchangeGrantId;
          const keyVersion = event.exchangeKeyVersion;
          if (
            event.exchangeSubscriptionHash !== input.subscriptionHash ||
            typeof grantId !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(grantId) ||
            !Number.isSafeInteger(keyVersion) ||
            issuedAt === null || expiresAt === null || expiresAt <= now ||
            expiresAt > issuedAt + GRANT_MAX_LIFETIME_MS
          ) throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
          return {
            conversationId,
            visitorTokenHash: binding.visitorTokenHash,
            grantId,
            keyVersion: keyVersion as number,
            issuedAt,
            expiresAt,
          };
        }

        const eventExpiresAt = epoch(event.expiresAt)!;
        const expiresAt = Math.min(now + GRANT_MAX_LIFETIME_MS, eventExpiresAt);
        transaction.update(eventRef, {
          status: 'exchanged',
          exchangeSubscriptionHash: input.subscriptionHash,
          exchangeGrantId: input.candidateGrantId,
          exchangeKeyVersion: input.candidateKeyVersion,
          exchangeIssuedAt: Timestamp.fromDate(input.now),
          exchangeExpiresAt: Timestamp.fromDate(new Date(expiresAt)),
        });
        return {
          conversationId,
          visitorTokenHash: binding.visitorTokenHash,
          grantId: input.candidateGrantId,
          keyVersion: input.candidateKeyVersion,
          issuedAt: now,
          expiresAt,
        };
      });
      return result;
    },

    async authorizeHistory(claims: VisitorRestorationGrantClaims, now: Date) {
      const input: RestorationRecordInput = {
        eventHash: claims.eventHash,
        subscriptionHash: claims.subscriptionHash,
        conversationId: claims.conversationId,
        bindingHash: '',
        now,
      };
      if (!HASH_PATTERN.test(input.eventHash) || !HASH_PATTERN.test(input.subscriptionHash) ||
        !ID_PATTERN.test(input.conversationId) || !Number.isFinite(requireNow(now))) {
        throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
      }
      return firestore.runTransaction(async (transaction) => {
        const eventSnapshot = await transaction.get(firestore.doc(eventPath(input.eventHash)));
        if (!eventSnapshot.exists || !isRecord(eventSnapshot.data())) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const event = eventSnapshot.data() as Record<string, unknown>;
        const bindingHash = event.bindingHash;
        if (typeof bindingHash !== 'string' || !HASH_PATTERN.test(bindingHash) ||
          !isEventValid(event, { ...input, bindingHash })) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const [subscriptionSnapshot, bindingSnapshot, conversationSnapshot] = await Promise.all([
          transaction.get(firestore.doc(subscriptionPath(input.subscriptionHash))),
          transaction.get(firestore.doc(bindingPath(input.subscriptionHash, bindingHash))),
          transaction.get(firestore.doc(`conversations/${input.conversationId}`)),
        ]);
        if (!subscriptionSnapshot.exists || !bindingSnapshot.exists || !conversationSnapshot.exists) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const subscription = subscriptionSnapshot.data();
        const binding = bindingSnapshot.data();
        const conversation = conversationSnapshot.data();
        if (!isRecord(subscription) || !isRecord(binding) || !isRecord(conversation) ||
          event.status !== 'exchanged' ||
          event.exchangeSubscriptionHash !== input.subscriptionHash ||
          event.exchangeGrantId !== claims.grantId ||
          event.exchangeKeyVersion !== claims.keyVersion ||
          epoch(event.exchangeIssuedAt) !== claims.issuedAt ||
          epoch(event.exchangeExpiresAt) !== claims.expiresAt ||
          claims.expiresAt <= requireNow(now) ||
          claims.expiresAt > claims.issuedAt + GRANT_MAX_LIFETIME_MS ||
          claims.expiresAt > epoch(event.expiresAt)! ||
          binding.conversationId !== input.conversationId ||
          typeof binding.visitorTokenHash !== 'string' ||
          !HASH_PATTERN.test(binding.visitorTokenHash) ||
          createVisitorPushBindingHash(input.conversationId, binding.visitorTokenHash) !== bindingHash ||
          !isVisitorPushSubscriptionActive(subscription, binding, requireNow(now)) ||
          !isEligibleConversation(conversation, input.conversationId)) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        const capabilitySnapshot = await transaction.get(
          firestore.doc(`publicConversations/${binding.visitorTokenHash}`),
        );
        const capability = capabilitySnapshot.data();
        if (!capabilitySnapshot.exists || !isRecord(capability) ||
          capability.conversationId !== input.conversationId) {
          throw new VisitorPushRestorationRepositoryError('EVENT_UNAVAILABLE');
        }
        return {
          conversation: {
            conversationId: input.conversationId,
            status: String(conversation.status),
            ...(typeof capability.vehicleLabel === 'string'
              ? { vehicleLabel: capability.vehicleLabel }
              : {}),
            ...(typeof capability.issueCategory === 'string'
              ? { issueCategory: capability.issueCategory }
              : {}),
          },
          visitorTokenHash: binding.visitorTokenHash,
        };
      });
    },
  };
}
