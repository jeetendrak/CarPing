import {
  FieldPath,
  FieldValue,
  Timestamp,
  type Firestore,
} from 'firebase-admin/firestore';
import { ConversationAuthorizationError } from '../services/conversationAuthorization.ts';
import { MessageValidationError } from '../services/messageValidation.ts';
import {
  projectConversationStatusToAlert,
  type AlertProjectionStatus,
} from '../services/conversationStatusProjection.ts';
import type {
  CanonicalMessage,
  LegacyMessageRecord,
  MessageSenderType,
} from '../../src/types/index.ts';

export type ConversationStatus =
  | 'new'
  | 'active'
  | 'waiting_for_owner'
  | 'waiting_for_visitor'
  | 'resolved'
  | 'closed'
  | 'expired'
  | 'suspended';

export type MessageRepositoryErrorCode =
  | 'TRANSACTION_UNAVAILABLE'
  | 'INVALID_ARGUMENT'
  | 'TRANSACTION_FAILED'
  | 'MESSAGE_CONFLICT'
  | 'TRANSACTION_FACADE_CLOSED'
  | 'READ_AFTER_WRITE'
  | 'READS_PENDING';

export class MessageRepositoryError extends Error {
  constructor(
    readonly code: MessageRepositoryErrorCode,
    readonly diagnosticCode?: string,
  ) {
    super(code);
    this.name = 'MessageRepositoryError';
  }
}

export class TransactionUnavailableError extends MessageRepositoryError {
  constructor() {
    super('TRANSACTION_UNAVAILABLE');
    this.name = 'TransactionUnavailableError';
  }
}

export interface ServerConversationSnapshot {
  conversationId: string;
  ownerId: string;
  status: ConversationStatus;
  alertId?: string;
  visitorTokenHash?: string;
  vehicleLabel?: string;
  issueCategory?: string;
  updatedAt?: unknown;
}

export interface PublicCapabilitySnapshot {
  conversationId: string;
  alertId?: string;
  status?: ConversationStatus;
  updatedAt?: unknown;
  vehicleLabel?: string;
  issueCategory?: string;
}

export interface IdempotencySnapshot {
  conversationId: string;
  messageId: string;
  actorScopeHash: string;
  requestFingerprint: string;
  createdAt?: unknown;
}

/** Private WP1.4 storage contract; the repository does not compute these hashes. */
export interface PrivateIdempotencyRecord extends IdempotencySnapshot {}

export interface PrivatePushOutboxJobInput {
  jobId: string;
  conversationId: string;
  messageId: string;
  expiresAt: Date;
}

export interface ConversationMessageSummaryUpdate {
  status: ConversationStatus;
}

export interface InitialConversationBundle {
  alertId: string;
  alert: Record<string, unknown>;
  conversationId: string;
  conversation: Record<string, unknown>;
  visitorTokenHash: string;
  capability: Record<string, unknown>;
  message: CanonicalMessage;
}

export interface MessageCursor {
  createdAt: Timestamp;
  documentId: string;
}

export type StoredMessagePageRecord = CanonicalMessage | LegacyMessageRecord;

export interface MessagePage {
  /** Newest first, ordered by createdAt and then Firestore document ID, both descending. */
  messages: StoredMessagePageRecord[];
  /** Opaque cursor for the next (older) page. */
  nextCursor?: string;
  /** IDs whose canonical and legacy copies disagree; never expose message details. */
  conflictMessageIds?: string[];
}

export interface MessageTransaction {
  getConversation(conversationId: string): Promise<ServerConversationSnapshot | null>;
  getPublicCapability(visitorTokenHash: string): Promise<PublicCapabilitySnapshot | null>;
  getIdempotencyRecord(id: string): Promise<IdempotencySnapshot | null>;
  createInitialConversation(bundle: InitialConversationBundle): void;
  createMessage(conversationId: string, message: CanonicalMessage): void;
  createIdempotencyRecord(id: string, record: PrivateIdempotencyRecord): void;
  createPrivatePushOutboxJob(job: PrivatePushOutboxJobInput): void;
  updateConversation(conversationId: string, update: ConversationMessageSummaryUpdate): void;
  updatePublicCapability(visitorTokenHash: string, update: ConversationMessageSummaryUpdate): void;
  updateAlertStatus(alertId: string, status: AlertProjectionStatus): void;
}

export interface MessageRepository {
  runMessageTransaction<T>(work: (tx: MessageTransaction) => Promise<T>): Promise<T>;
  getCanonicalMessagePage(params: {
    conversationId: string;
    limit: number;
    cursor?: string;
  }): Promise<MessagePage>;
  getCompatibleMessagePage(params: {
    conversationId: string;
    visitorTokenHash: string;
    limit: number;
    cursor?: string;
  }): Promise<MessagePage>;
  getOwnerConversations(ownerUid: string): Promise<ServerConversationSnapshot[]>;
}

interface SnapshotLike {
  exists: boolean;
  data(): unknown;
}

interface TransactionAdapter {
  get(reference: unknown): Promise<SnapshotLike>;
  create(reference: unknown, data: Record<string, unknown>): unknown;
  update(reference: unknown, data: Record<string, unknown>): unknown;
}

interface PageQueryAdapter {
  where(field: string, operator: '==', value: unknown): PageQueryAdapter;
  orderBy(field: FieldPath | string, direction?: 'asc' | 'desc'): PageQueryAdapter;
  startAfter(...values: unknown[]): PageQueryAdapter;
  limit(value: number): PageQueryAdapter;
  get(): Promise<{ docs: Array<{ id: string; data(): unknown }> }>;
}

interface FirestoreAdapter {
  doc(path: string): unknown;
  collection(path: string): PageQueryAdapter;
  runTransaction<T>(work: (transaction: TransactionAdapter) => Promise<T>): Promise<T>;
}

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const IDEMPOTENCY_DOCUMENT_ID_PATTERN = /^idem_[a-f0-9]{64}$/;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;
const MAX_PAGE_SIZE = 100;
const MAX_TRANSACTION_READS = 10;
const MAX_TRANSACTION_WRITES = 10;
const IDEMPOTENCY_COLLECTION = 'privateMessageIdempotency';
const FIRESTORE_MIN_SECONDS = -62_135_596_800;
const FIRESTORE_MAX_SECONDS = 253_402_300_799;

export type RepositoryRuntimeMode = 'server' | 'local_emulator' | 'test_emulator';

/** Validate explicit environment intent before importing Firebase configuration. */
export function assertSafeRepositoryEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): RepositoryRuntimeMode {
  if (!['production', 'staging'].includes(environment.CARPING_ENV || '')) {
    throw new TransactionUnavailableError();
  }

  const firestoreHost = (environment.FIRESTORE_EMULATOR_HOST || '').trim();
  const authHost = (environment.FIREBASE_AUTH_EMULATOR_HOST || '').trim();
  const isLoopback = (host: string) =>
    /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host);

  if (environment.NODE_ENV === 'production') {
    if (firestoreHost || authHost) throw new TransactionUnavailableError();
    return 'server';
  }

  if (!isLoopback(firestoreHost)) throw new TransactionUnavailableError();
  if (authHost && !isLoopback(authHost)) throw new TransactionUnavailableError();

  if (environment.NODE_ENV === 'test') {
    const projectId = environment.GCLOUD_PROJECT || environment.GOOGLE_CLOUD_PROJECT || '';
    if (environment.CARPING_ENV !== 'staging' || !projectId.startsWith('demo-')) {
      throw new TransactionUnavailableError();
    }
    return 'test_emulator';
  }

  if (environment.CARPING_ENV !== 'staging' || !isLoopback(authHost)) {
    throw new TransactionUnavailableError();
  }
  return 'local_emulator';
}

function invalidArgument(): never {
  throw new MessageRepositoryError('INVALID_ARGUMENT');
}

function validateId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) invalidArgument();
}

function validateVisitorTokenHash(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) invalidArgument();
}

function validateIdempotencyDocumentId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !IDEMPOTENCY_DOCUMENT_ID_PATTERN.test(value)) invalidArgument();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeCapabilitySnapshot(snapshot: SnapshotLike): PublicCapabilitySnapshot | null {
  if (!snapshot.exists) return null;
  const value = snapshot.data();
  if (!isPlainObject(value)) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_DOCUMENT_SHAPE');
  }
  if (typeof value.conversationId !== 'string') {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_CAPABILITY_DOCUMENT');
  }
  validateId(value.conversationId);
  if (
    value.status !== undefined &&
    (typeof value.status !== 'string' ||
      !['new', 'active', 'waiting_for_owner', 'waiting_for_visitor', 'resolved', 'closed', 'expired', 'suspended'].includes(value.status))
  ) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_CAPABILITY_DOCUMENT');
  }
  return {
    conversationId: value.conversationId,
    ...(typeof value.alertId === 'string' ? { alertId: value.alertId } : {}),
    ...(typeof value.status === 'string' ? { status: value.status as ConversationStatus } : {}),
    ...(value.updatedAt !== undefined ? { updatedAt: value.updatedAt } : {}),
    ...(typeof value.vehicleLabel === 'string' ? { vehicleLabel: value.vehicleLabel } : {}),
    ...(typeof value.issueCategory === 'string' ? { issueCategory: value.issueCategory } : {}),
  };
}

function safeConversationSnapshot(snapshot: SnapshotLike): ServerConversationSnapshot | null {
  if (!snapshot.exists) return null;
  const value = snapshot.data();
  if (!isPlainObject(value)) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_DOCUMENT_SHAPE');
  }
  if (
    typeof value.conversationId !== 'string' ||
    typeof value.ownerId !== 'string' ||
    typeof value.status !== 'string'
  ) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_CONVERSATION_DOCUMENT');
  }
  validateId(value.conversationId);
  if (!['new', 'active', 'waiting_for_owner', 'waiting_for_visitor', 'resolved', 'closed', 'expired', 'suspended'].includes(value.status)) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_CONVERSATION_DOCUMENT');
  }
  return {
    conversationId: value.conversationId,
    ownerId: value.ownerId,
    status: value.status as ConversationStatus,
    ...(typeof value.alertId === 'string' ? { alertId: value.alertId } : {}),
    ...(typeof value.visitorTokenHash === 'string' ? { visitorTokenHash: value.visitorTokenHash } : {}),
    ...(typeof value.vehicleLabel === 'string' ? { vehicleLabel: value.vehicleLabel } : {}),
    ...(typeof value.issueCategory === 'string' ? { issueCategory: value.issueCategory } : {}),
    ...(value.updatedAt !== undefined ? { updatedAt: value.updatedAt } : {}),
  };
}

function safeIdempotencySnapshot(snapshot: SnapshotLike): IdempotencySnapshot | null {
  if (!snapshot.exists) return null;
  const value = snapshot.data();
  if (
    !isPlainObject(value) ||
    typeof value.conversationId !== 'string' ||
    typeof value.messageId !== 'string' ||
    typeof value.actorScopeHash !== 'string' ||
    !HASH_PATTERN.test(value.actorScopeHash) ||
    typeof value.requestFingerprint !== 'string' ||
    !HASH_PATTERN.test(value.requestFingerprint)
  ) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_IDEMPOTENCY_DOCUMENT');
  }
  validateId(value.conversationId);
  validateId(value.messageId);
  return {
    conversationId: value.conversationId,
    messageId: value.messageId,
    actorScopeHash: value.actorScopeHash,
    requestFingerprint: value.requestFingerprint,
    ...(value.createdAt !== undefined ? { createdAt: value.createdAt } : {}),
  };
}

function validateCanonicalMessage(
  conversationId: string,
  message: CanonicalMessage,
): Record<string, unknown> {
  validateId(conversationId);
  if (!isPlainObject(message) || message.conversationId !== conversationId) invalidArgument();
  validateId(message.messageId);

  const commonKeys = [
    'messageId', 'conversationId', 'text', 'channel', 'createdAt', 'schemaVersion', 'senderType',
  ];
  const allowedKeys = message.senderType === 'owner'
    ? [...commonKeys, 'senderId']
    : commonKeys;
  if (Object.keys(message).some((key) => !allowedKeys.includes(key))) invalidArgument();
  if (
    typeof message.text !== 'string' ||
    message.text.trim().length === 0 ||
    message.text.length > 1000 ||
    !['web', 'whatsapp'].includes(message.channel) ||
    message.schemaVersion !== 1 ||
    message.createdAt === undefined ||
    !['visitor', 'owner', 'system'].includes(message.senderType)
  ) {
    invalidArgument();
  }
  if (message.senderType === 'owner') {
    if (typeof message.senderId !== 'string' || !message.senderId || message.senderId.length > 128) {
      invalidArgument();
    }
  } else if ('senderId' in message) {
    invalidArgument();
  }

  return { ...message };
}

function validateIdempotencyRecord(
  id: string,
  record: PrivateIdempotencyRecord,
): Record<string, unknown> {
  validateIdempotencyDocumentId(id);
  if (
    !isPlainObject(record) ||
    typeof record.conversationId !== 'string' ||
    typeof record.messageId !== 'string' ||
    typeof record.actorScopeHash !== 'string' ||
    !HASH_PATTERN.test(record.actorScopeHash) ||
    typeof record.requestFingerprint !== 'string' ||
    !HASH_PATTERN.test(record.requestFingerprint) ||
    record.createdAt === undefined
  ) {
    invalidArgument();
  }
  validateId(record.conversationId);
  validateId(record.messageId);
  const allowedKeys = new Set([
    'conversationId', 'messageId', 'actorScopeHash', 'requestFingerprint', 'createdAt',
  ]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) invalidArgument();
  return { ...record };
}

function validateConversationUpdate(update: ConversationMessageSummaryUpdate): void {
  if (
    !isPlainObject(update) ||
    Object.keys(update).length !== 1 ||
    !('status' in update) ||
    ![
      'new', 'active', 'waiting_for_owner', 'waiting_for_visitor',
      'resolved', 'closed', 'expired', 'suspended',
    ].includes(update.status as string)
  ) {
    invalidArgument();
  }
}

function validTimestampParts(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const parts = value as { seconds?: unknown; nanoseconds?: unknown };
  return Number.isInteger(parts.seconds) &&
    (parts.seconds as number) >= FIRESTORE_MIN_SECONDS &&
    (parts.seconds as number) <= FIRESTORE_MAX_SECONDS &&
    Number.isInteger(parts.nanoseconds) &&
    (parts.nanoseconds as number) >= 0 &&
    (parts.nanoseconds as number) <= 999_999_999;
}

export function encodeMessageCursor(cursor: MessageCursor): string {
  if (!validTimestampParts(cursor?.createdAt) || typeof cursor.documentId !== 'string') {
    invalidArgument();
  }
  validateId(cursor.documentId);
  return Buffer.from(JSON.stringify({
    seconds: cursor.createdAt.seconds,
    nanoseconds: cursor.createdAt.nanoseconds,
    documentId: cursor.documentId,
  })).toString('base64url');
}

export function decodeMessageCursor(value: unknown): MessageCursor {
  if (typeof value !== 'string' || !CURSOR_PATTERN.test(value)) invalidArgument();
  try {
    const decoded = Buffer.from(value, 'base64url').toString('utf8');
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== value) invalidArgument();
    const parsed: unknown = JSON.parse(decoded);
    if (
      !isPlainObject(parsed) ||
      Object.keys(parsed).length !== 3 ||
      !validTimestampParts(parsed) ||
      typeof parsed.documentId !== 'string'
    ) {
      invalidArgument();
    }
    validateId(parsed.documentId);
    return {
      createdAt: new Timestamp(parsed.seconds as number, parsed.nanoseconds as number),
      documentId: parsed.documentId,
    };
  } catch (error) {
    if (error instanceof MessageRepositoryError) throw error;
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
}

function isTimestampLike(value: unknown): value is { seconds: number; nanoseconds: number } {
  return validTimestampParts(value);
}

function toStoredMessage(
  requestedConversationId: string,
  documentId: string,
  value: unknown,
): StoredMessagePageRecord {
  validateId(documentId);
  if (!isPlainObject(value)) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_MESSAGE_DOCUMENT');
  }

  if (
    value.messageId !== documentId ||
    typeof value.conversationId !== 'string' ||
    value.conversationId !== requestedConversationId ||
    typeof value.senderType !== 'string' ||
    !['visitor', 'owner', 'system'].includes(value.senderType)
  ) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_MESSAGE_DOCUMENT');
  }

  if ('schemaVersion' in value) {
    if (
      value.schemaVersion !== 1 ||
      typeof value.text !== 'string' ||
      value.text.trim().length === 0 ||
      value.text.length > 1000 ||
      !['web', 'whatsapp'].includes(String(value.channel)) ||
      !isTimestampLike(value.createdAt) ||
      (value.senderType === 'owner'
        ? typeof value.senderId !== 'string' || !value.senderId
        : 'senderId' in value)
    ) {
      throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_MESSAGE_DOCUMENT');
    }
    return {
      messageId: documentId,
      conversationId: value.conversationId,
      senderType: value.senderType,
      ...(value.senderType === 'owner' ? { senderId: value.senderId } : {}),
      text: value.text as string,
      channel: value.channel as CanonicalMessage['channel'],
      createdAt: value.createdAt,
      schemaVersion: 1,
    } as CanonicalMessage;
  }

  if (
    !isTimestampLike(value.createdAt) ||
    typeof value.message !== 'string' ||
    value.message.trim().length === 0 ||
    value.message.length > 1000
  ) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_MESSAGE_DOCUMENT');
  }
  return {
    messageId: documentId,
    conversationId: value.conversationId,
    senderType: value.senderType as MessageSenderType,
    message: value.message,
    ...(typeof value.deliveryStatus === 'string' ? { deliveryStatus: value.deliveryStatus } : {}),
    createdAt: value.createdAt,
  };
}

function firebaseDiagnosticCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'number' && Number.isInteger(code)) return `FIRESTORE_${code}`;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(code)) return code;
  return undefined;
}

function isAlreadyExists(error: unknown): boolean {
  const code = firebaseDiagnosticCode(error);
  return code === 'FIRESTORE_6' || code === '6' || code === 'already-exists' || code === 'ALREADY_EXISTS';
}

function toFirestoreAdapter(db: Firestore): FirestoreAdapter {
  return {
    doc: (path) => db.doc(path),
    collection: (path) => db.collection(path) as unknown as PageQueryAdapter,
    runTransaction: (work) => db.runTransaction(
      (transaction) => work(transaction as unknown as TransactionAdapter),
    ),
  };
}

async function readOrderedMessageDocuments(
  db: FirestoreAdapter,
  collectionPath: string,
  limit: number,
  cursor?: MessageCursor,
): Promise<Array<{ id: string; data(): unknown }>> {
  let query = db.collection(collectionPath)
    .orderBy('createdAt', 'desc')
    .orderBy(FieldPath.documentId(), 'desc');
  if (cursor) query = query.startAfter(cursor.createdAt, cursor.documentId);
  const snapshot = await query.limit(limit + 1).get();
  return snapshot.docs;
}

function messageText(record: StoredMessagePageRecord): string {
  return 'text' in record ? record.text : record.message;
}

function sameLegacyAndCanonicalContent(
  left: StoredMessagePageRecord,
  right: StoredMessagePageRecord,
): boolean {
  const leftTime = left.createdAt as { seconds?: number; nanoseconds?: number } | undefined;
  const rightTime = right.createdAt as { seconds?: number; nanoseconds?: number } | undefined;
  return left.conversationId === right.conversationId &&
    left.senderType === right.senderType &&
    messageText(left) === messageText(right) &&
    leftTime?.seconds === rightTime?.seconds &&
    leftTime?.nanoseconds === rightTime?.nanoseconds;
}

function createRepository(
  getDb: () => Firestore | null | Promise<Firestore | null>,
): MessageRepository {
  async function requireDb(): Promise<FirestoreAdapter> {
    let db: Firestore | null;
    try {
      db = await getDb();
    } catch (error) {
      if (error instanceof TransactionUnavailableError) throw error;
      throw new TransactionUnavailableError();
    }
    if (!db) throw new TransactionUnavailableError();
    return toFirestoreAdapter(db);
  }

  return {
    async runMessageTransaction<T>(work: (tx: MessageTransaction) => Promise<T>): Promise<T> {
      if (typeof work !== 'function') invalidArgument();
      const db = await requireDb();

      try {
        return await db.runTransaction(async (transaction) => {
          let active = true;
          let writeStarted = false;
          let pendingReads = 0;
          let readCount = 0;
          let writeCount = 0;
          const writtenPaths = new Set<string>();
          const ensureActive = () => {
            if (!active) throw new MessageRepositoryError('TRANSACTION_FACADE_CLOSED');
          };
          const ensureCanRead = () => {
            ensureActive();
            if (writeStarted) throw new MessageRepositoryError('READ_AFTER_WRITE');
            readCount += 1;
            if (readCount > MAX_TRANSACTION_READS) invalidArgument();
          };
          const read = async <T>(operation: () => Promise<T>): Promise<T> => {
            ensureCanRead();
            pendingReads += 1;
            try {
              return await operation();
            } finally {
              pendingReads -= 1;
            }
          };
          const beginWrite = (path: string) => {
            ensureActive();
            if (pendingReads > 0) throw new MessageRepositoryError('READS_PENDING');
            if (writtenPaths.has(path)) {
              throw new MessageRepositoryError('MESSAGE_CONFLICT');
            }
            writeCount += 1;
            if (writeCount > MAX_TRANSACTION_WRITES) invalidArgument();
            writeStarted = true;
            writtenPaths.add(path);
          };

          const facade: MessageTransaction = {
            async getConversation(conversationId) {
              validateId(conversationId);
              return read(async () => {
                const snapshot = await transaction.get(db.doc(`conversations/${conversationId}`));
                return safeConversationSnapshot(snapshot);
              });
            },
            async getPublicCapability(visitorTokenHash) {
              validateVisitorTokenHash(visitorTokenHash);
              return read(async () => {
                const snapshot = await transaction.get(
                  db.doc(`publicConversations/${visitorTokenHash}`),
                );
                return safeCapabilitySnapshot(snapshot);
              });
            },
            async getIdempotencyRecord(id) {
              validateIdempotencyDocumentId(id);
              return read(async () => {
                const snapshot = await transaction.get(db.doc(`${IDEMPOTENCY_COLLECTION}/${id}`));
                return safeIdempotencySnapshot(snapshot);
              });
            },
            createInitialConversation(bundle) {
              ensureActive();
              validateId(bundle.alertId);
              validateId(bundle.conversationId);
              validateVisitorTokenHash(bundle.visitorTokenHash);
              if (
                !isPlainObject(bundle.alert) ||
                !isPlainObject(bundle.conversation) ||
                !isPlainObject(bundle.capability) ||
                bundle.alert.alertId !== bundle.alertId ||
                bundle.alert.conversationId !== bundle.conversationId ||
                bundle.alert.ownerId !== bundle.conversation.ownerId ||
                bundle.conversation.conversationId !== bundle.conversationId ||
                bundle.conversation.alertId !== bundle.alertId ||
                bundle.conversation.visitorTokenHash !== bundle.visitorTokenHash ||
                bundle.capability.visitorTokenHash !== bundle.visitorTokenHash ||
                bundle.capability.conversationId !== bundle.conversationId ||
                bundle.capability.alertId !== bundle.alertId ||
                typeof bundle.conversation.status !== 'string' ||
                !['new', 'active', 'waiting_for_owner', 'waiting_for_visitor', 'resolved', 'closed', 'expired', 'suspended'].includes(bundle.conversation.status) ||
                bundle.capability.status !== bundle.conversation.status ||
                bundle.alert.status !== projectConversationStatusToAlert(bundle.conversation.status as ConversationStatus) ||
                bundle.message.senderType !== 'visitor'
              ) invalidArgument();
              const alertPath = `alerts/${bundle.alertId}`;
              const conversationPath = `conversations/${bundle.conversationId}`;
              const capabilityPath = `publicConversations/${bundle.visitorTokenHash}`;
              const message = validateCanonicalMessage(bundle.conversationId, bundle.message);
              const messagePath = `${conversationPath}/messages/${bundle.message.messageId}`;
              for (const [path, payload] of [
                [alertPath, bundle.alert],
                [conversationPath, bundle.conversation],
                [capabilityPath, bundle.capability],
                [messagePath, message],
              ] as Array<[string, Record<string, unknown>]>) {
                beginWrite(path);
                transaction.create(db.doc(path), payload);
              }
            },
            createMessage(conversationId, message) {
              ensureActive();
              validateId(conversationId);
              const payload = validateCanonicalMessage(conversationId, message);
              const path = `conversations/${conversationId}/messages/${message.messageId}`;
              beginWrite(path);
              transaction.create(db.doc(path), payload);
            },
            createIdempotencyRecord(id, record) {
              ensureActive();
              const payload = validateIdempotencyRecord(id, record);
              const path = `${IDEMPOTENCY_COLLECTION}/${id}`;
              beginWrite(path);
              transaction.create(db.doc(path), payload);
            },
            createPrivatePushOutboxJob(job) {
              ensureActive();
              validateId(job.conversationId);
              validateId(job.messageId);
              if (!/^push_[a-f0-9]{64}$/.test(job.jobId) ||
                !(job.expiresAt instanceof Date) || !Number.isFinite(job.expiresAt.getTime())) {
                invalidArgument();
              }
              const path = `privatePushOutbox/${job.jobId}`;
              beginWrite(path);
              transaction.create(db.doc(path), {
                jobId: job.jobId,
                conversationId: job.conversationId,
                messageId: job.messageId,
                status: 'pending',
                createdAt: FieldValue.serverTimestamp(),
                expiresAt: Timestamp.fromDate(job.expiresAt),
                attemptCount: 0,
                nextAttemptAt: FieldValue.serverTimestamp(),
              });
            },
            updateConversation(conversationId, update) {
              ensureActive();
              validateId(conversationId);
              validateConversationUpdate(update);
              const path = `conversations/${conversationId}`;
              beginWrite(path);
              transaction.update(db.doc(path), {
                status: update.status,
                updatedAt: FieldValue.serverTimestamp(),
              });
            },
            updatePublicCapability(visitorTokenHash, update) {
              ensureActive();
              validateVisitorTokenHash(visitorTokenHash);
              validateConversationUpdate(update);
              const path = `publicConversations/${visitorTokenHash}`;
              beginWrite(path);
              transaction.update(db.doc(path), {
                status: update.status,
                updatedAt: FieldValue.serverTimestamp(),
              });
            },
            updateAlertStatus(alertId, status) {
              ensureActive();
              validateId(alertId);
              if (!['new', 'acknowledged', 'in_progress', 'resolved', 'closed'].includes(status)) invalidArgument();
              const path = `alerts/${alertId}`;
              beginWrite(path);
              transaction.update(db.doc(path), {
                status,
                ...(status === 'resolved' ? { resolvedAt: FieldValue.serverTimestamp() } : {}),
                updatedAt: FieldValue.serverTimestamp(),
              });
            },
          };

          try {
            return await work(facade);
          } finally {
            active = false;
          }
        });
      } catch (error) {
        if (
          error instanceof MessageRepositoryError ||
          error instanceof ConversationAuthorizationError ||
          error instanceof MessageValidationError
        ) throw error;
        if (isAlreadyExists(error)) {
          throw new MessageRepositoryError('MESSAGE_CONFLICT', firebaseDiagnosticCode(error));
        }
        throw new MessageRepositoryError('TRANSACTION_FAILED', firebaseDiagnosticCode(error));
      }
    },

    async getCanonicalMessagePage({ conversationId, limit, cursor }): Promise<MessagePage> {
      validateId(conversationId);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) invalidArgument();
      const decodedCursor = cursor === undefined ? undefined : decodeMessageCursor(cursor);
      const db = await requireDb();

      try {
        const docs = await readOrderedMessageDocuments(
          db, `conversations/${conversationId}/messages`, limit, decodedCursor,
        );
        const hasMore = docs.length > limit;
        const pageDocs = docs.slice(0, limit);
        const messages = pageDocs.map((document) =>
          toStoredMessage(conversationId, document.id, document.data())
        );
        const last = pageDocs.at(-1);
        const lastData = last ? last.data() : undefined;
        const nextCursor = hasMore && last && isPlainObject(lastData) && isTimestampLike(lastData.createdAt)
          ? encodeMessageCursor({
            createdAt: new Timestamp(lastData.createdAt.seconds, lastData.createdAt.nanoseconds),
            documentId: last.id,
          })
          : undefined;
        return { messages, ...(nextCursor ? { nextCursor } : {}) };
      } catch (error) {
        if (error instanceof MessageRepositoryError) throw error;
        throw new MessageRepositoryError('TRANSACTION_FAILED', firebaseDiagnosticCode(error));
      }
    },

    async getCompatibleMessagePage({ conversationId, visitorTokenHash, limit, cursor }): Promise<MessagePage> {
      validateId(conversationId);
      validateVisitorTokenHash(visitorTokenHash);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) invalidArgument();
      const decodedCursor = cursor === undefined ? undefined : decodeMessageCursor(cursor);
      const db = await requireDb();
      try {
        const [canonicalDocs, legacyDocs] = await Promise.all([
          readOrderedMessageDocuments(
            db, `conversations/${conversationId}/messages`, limit, decodedCursor,
          ),
          readOrderedMessageDocuments(
            db, `publicConversations/${visitorTokenHash}/messages`, limit, decodedCursor,
          ),
        ]);
        const canonical = canonicalDocs.map((document) => ({
          record: toStoredMessage(conversationId, document.id, document.data()),
          source: 'canonical' as const,
        }));
        const legacy = legacyDocs.map((document) => ({
          record: toStoredMessage(conversationId, document.id, document.data()),
          source: 'legacy' as const,
        }));
        const byId = new Map(canonical.map((entry) => [entry.record.messageId, entry.record]));
        const conflicts: string[] = [];
        for (const entry of legacy) {
          const current = byId.get(entry.record.messageId);
          if (!current) byId.set(entry.record.messageId, entry.record);
          else if (!sameLegacyAndCanonicalContent(current, entry.record)) {
            conflicts.push(entry.record.messageId);
          }
        }
        const records = [...byId.values()].sort((left, right) => {
          const leftTime = left.createdAt as { seconds: number; nanoseconds: number };
          const rightTime = right.createdAt as { seconds: number; nanoseconds: number };
          return rightTime.seconds - leftTime.seconds ||
            rightTime.nanoseconds - leftTime.nanoseconds ||
            right.messageId.localeCompare(left.messageId);
        });
        const hasMore = records.length > limit;
        const messages = records.slice(0, limit);
        const last = messages.at(-1);
        const lastTime = last?.createdAt as { seconds: number; nanoseconds: number } | undefined;
        const nextCursor = hasMore && last && lastTime
          ? encodeMessageCursor({
            createdAt: new Timestamp(lastTime.seconds, lastTime.nanoseconds),
            documentId: last.messageId,
          })
          : undefined;
        return {
          messages,
          ...(nextCursor ? { nextCursor } : {}),
          ...(conflicts.length ? { conflictMessageIds: conflicts } : {}),
        };
      } catch (error) {
        if (error instanceof MessageRepositoryError) throw error;
        throw new MessageRepositoryError('TRANSACTION_FAILED', firebaseDiagnosticCode(error));
      }
    },

    async getOwnerConversations(ownerUid: string): Promise<ServerConversationSnapshot[]> {
      validateId(ownerUid);
      const db = await requireDb();
      try {
        const snapshot = await db.collection('conversations')
          .where('ownerId', '==', ownerUid)
          .orderBy('updatedAt', 'desc')
          .limit(100)
          .get();
        return snapshot.docs.map((document) => {
          const conversation = safeConversationSnapshot({
            exists: true,
            data: () => document.data(),
          });
          if (!conversation || conversation.ownerId !== ownerUid) {
            throw new MessageRepositoryError('TRANSACTION_FAILED', 'OWNER_QUERY_MISMATCH');
          }
          return conversation;
        });
      } catch (error) {
        if (error instanceof MessageRepositoryError) throw error;
        throw new MessageRepositoryError('TRANSACTION_FAILED', firebaseDiagnosticCode(error));
      }
    },
  };
}

async function getProductionAdminDb(): Promise<Firestore | null> {
  const runtimeMode = assertSafeRepositoryEnvironment();
  const [configuration, appSdk] = await Promise.all([
    import('../configuration/firebaseConfig.ts'),
    import('firebase-admin/app'),
  ]);
  const db = configuration.getAdminDb();
  if (!db) return null;

  const intendedStaging = process.env.CARPING_ENV === 'staging';
  const expectedProjectId = runtimeMode === 'test_emulator'
    ? process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || ''
    : configuration.firebaseConfig.projectId;
  const expectedDatabaseId = runtimeMode === 'test_emulator'
    ? configuration.SINGLE_FIRESTORE_DATABASE_ID
    : configuration.ACTIVE_FIRESTORE_DATABASE_ID;

  if (
    typeof expectedProjectId !== 'string' ||
    !expectedProjectId ||
    configuration.IS_STAGING_ENVIRONMENT !== intendedStaging ||
    configuration.firebaseConfig.projectId !== expectedProjectId
  ) {
    throw new TransactionUnavailableError();
  }

  const isEmulator = runtimeMode !== 'server';
  const expectedAppName = isEmulator
    ? process.env.NODE_ENV === 'test'
      ? 'carping-firestore-emulator-test'
      : 'carping-local-firestore-emulator'
    : undefined;
  const adminApp = expectedAppName
    ? appSdk.getApps().find((app) => app.name === expectedAppName)
    : appSdk.getApps()[0];

  if (
    !adminApp ||
    adminApp.options.projectId !== configuration.firebaseConfig.projectId ||
    db.databaseId !== expectedDatabaseId ||
    !configuration.getAdminSdkStatus().projectMatch
  ) {
    throw new TransactionUnavailableError();
  }
  return db;
}

/** Production repository. It obtains Admin Firestore lazily and fails closed if unavailable. */
export const messageRepository: MessageRepository = {
  runMessageTransaction: (work) => createRepository(getProductionAdminDb)
    .runMessageTransaction(work),
  getCanonicalMessagePage: (params) => createRepository(getProductionAdminDb)
    .getCanonicalMessagePage(params),
  getCompatibleMessagePage: (params) => createRepository(getProductionAdminDb)
    .getCompatibleMessagePage(params),
  getOwnerConversations: (ownerUid) => createRepository(getProductionAdminDb)
    .getOwnerConversations(ownerUid),
};

/** Explicit dependency seam for unit tests; production code must use messageRepository. */
export function createMessageRepositoryForTesting(
  getDb: () => Firestore | null,
): MessageRepository {
  return createRepository(getDb);
}
