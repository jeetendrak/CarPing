import { FieldValue } from 'firebase-admin/firestore';
import crypto from 'node:crypto';
import { generateId, sha256Hex, LEGACY_ACTIVATION_PIN_PEPPER } from './securityService.ts';
import {
  authorizeOwnerConversation,
  authorizeVisitorConversation,
  assertConversationSendAllowed,
  ConversationAuthorizationError,
  type AuthorizableConversation,
  type PublicConversationCapability,
} from './conversationAuthorization.ts';
import {
  MessageValidationError,
  normalizeIdempotencyKey,
  validateCreateMessageInput,
} from './messageValidation.ts';
import { projectConversationStatusToAlert } from './conversationStatusProjection.ts';
import {
  MessageRepositoryError,
  type MessageRepository,
  type MessageTransaction,
  type InitialConversationBundle,
  type PublicCapabilitySnapshot,
  type ServerConversationSnapshot,
  type StoredMessagePageRecord,
} from '../repositories/messageRepository.ts';
import type { MessageSenderType } from '../../src/types/index.ts';
import { getPublicVisitorPushConfiguration } from './visitorPushService.ts';

export interface MessageApiProjection {
  messageId: string;
  conversationId: string;
  senderType: MessageSenderType;
  senderId?: string;
  text: string;
  channel: 'web' | 'whatsapp';
  createdAt: unknown;
  schemaVersion?: 1;
  /** True marks old owner-role records whose sender identity cannot be verified. */
  legacyIdentityVerified?: false;
}

export interface ConversationApiProjection {
  conversationId: string;
  status: string;
  alertId?: string;
  vehicleLabel?: string;
  issueCategory?: string;
  lastMessage?: {
    messageId: string;
    senderType: 'visitor' | 'owner';
    text: string;
  };
}

export interface MessageHistoryResult {
  conversation: ConversationApiProjection;
  messages: MessageApiProjection[];
  nextCursor?: string;
  legacyConflicts?: string[];
  conflictMessageIds?: string[];
}

export interface OwnerMessageDeltaResult {
  messages: Array<Pick<MessageApiProjection, 'messageId' | 'conversationId' | 'senderType' | 'text'> & {
    alertId?: string;
    vehicleLabel?: string;
    issueCategory?: string;
  }>;
  cursor: string;
  hasMore: boolean;
  reset: boolean;
}

export interface OwnerConversationSnapshotResult {
  conversations: ConversationApiProjection[];
  messageDelta: OwnerMessageDeltaResult;
}

interface OwnerMessageDeltaCursor {
  version: 2;
  ownerUid: string;
  expiresAt: number;
  sequence: number;
}

const OWNER_DELTA_CURSOR_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OWNER_DELTA_CURSOR_MAX_LENGTH = 1024;

function ownerDeltaCursorKey(secretOverride?: string): Buffer {
  if (secretOverride) {
    return crypto.createHmac('sha256', secretOverride)
      .update('carping:owner-message-delta-cursor:v1')
      .digest();
  }
  const configuredPepper = process.env.CARPING_PIN_PEPPER;
  if (configuredPepper && Buffer.byteLength(configuredPepper, 'utf8') < 32) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'INVALID_CURSOR_SIGNING_CONFIGURATION');
  }
  if (!configuredPepper && (process.env.NODE_ENV === 'production' || process.env.CARPING_ENV === 'production')) {
    throw new MessageRepositoryError('TRANSACTION_FAILED', 'MISSING_CURSOR_SIGNING_CONFIGURATION');
  }
  return crypto.createHmac('sha256', configuredPepper || LEGACY_ACTIVATION_PIN_PEPPER)
    .update('carping:owner-message-delta-cursor:v1')
    .digest();
}

function encodeOwnerMessageDeltaCursor(cursor: OwnerMessageDeltaCursor, secretOverride?: string): string {
  const payload = Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', ownerDeltaCursorKey(secretOverride)).update(payload).digest('base64url');
  const encoded = `${payload}.${signature}`;
  if (encoded.length > OWNER_DELTA_CURSOR_MAX_LENGTH) {
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
  return encoded;
}

function decodeOwnerMessageDeltaCursor(
  value: unknown,
  ownerUid: string,
  now: number,
  secretOverride?: string,
): OwnerMessageDeltaCursor | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length < 1 || value.length > OWNER_DELTA_CURSOR_MAX_LENGTH) {
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
  try {
    const [payload, signature, ...extra] = value.split('.');
    if (!payload || !signature || extra.length || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw new Error('bad cursor');
    const expectedSignature = crypto.createHmac('sha256', ownerDeltaCursorKey(secretOverride)).update(payload).digest();
    const suppliedSignature = Buffer.from(signature, 'base64url');
    if (suppliedSignature.length !== expectedSignature.length || !crypto.timingSafeEqual(suppliedSignature, expectedSignature)) {
      throw new Error('bad signature');
    }
    const json = Buffer.from(payload, 'base64url').toString('utf8');
    if (Buffer.from(json, 'utf8').toString('base64url') !== payload) throw new Error('bad cursor');
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad cursor');
    const candidate = parsed as Record<string, unknown>;
    if (
      Object.keys(candidate).length !== 4 ||
      candidate.version !== 2 ||
      candidate.ownerUid !== ownerUid ||
      !Number.isSafeInteger(candidate.expiresAt) ||
      !Number.isSafeInteger(candidate.sequence) ||
      (candidate.sequence as number) < 0
    ) throw new Error('bad cursor');
    if ((candidate.expiresAt as number) <= now) return null;
    return {
      version: 2,
      ownerUid,
      expiresAt: candidate.expiresAt as number,
      sequence: candidate.sequence as number,
    };
  } catch (error) {
    if (error instanceof MessageRepositoryError) throw error;
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
}

function actorScopeHash(kind: 'visitor' | 'owner', identity: string): string {
  return sha256Hex(`carping:message-idempotency:scope:v1\0${kind}\0${identity}`);
}

function requestFingerprint(params: {
  conversationId: string;
  senderType: 'visitor' | 'owner';
  channel?: 'web' | 'whatsapp';
  text: string;
}): string {
  return sha256Hex(JSON.stringify([
    'carping:message-request:v1',
    params.conversationId,
    params.senderType,
    params.channel || 'web',
    params.text,
  ]));
}

function idempotencyDocumentId(
  conversationId: string,
  scopeHash: string,
  key: string,
): string {
  return `idem_${sha256Hex(JSON.stringify([
    'carping:idempotency-document:v1', conversationId, scopeHash, key,
  ]))}`;
}

export function deriveInitialAlertVisitorToken(tagScope: string, rawIdempotencyKey: unknown): string {
  if (!/^[a-f0-9]{64}$/i.test(tagScope)) {
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
  const idempotencyKey = normalizeIdempotencyKey(rawIdempotencyKey);
  return crypto.createHmac('sha256', Buffer.from(idempotencyKey, 'hex'))
    .update(`carping:initial-alert-visitor-token:v1\0${tagScope.toLowerCase()}`)
    .digest('hex')
    .slice(0, 48);
}

function initialAlertRequestFingerprint(tagScope: string, bundle: InitialConversationBundle): string {
  const alert = bundle.alert;
  return sha256Hex(JSON.stringify([
    'carping:initial-alert-request:v1',
    tagScope,
    alert.tagId,
    alert.vehicleId,
    alert.ownerId,
    alert.organizationId,
    alert.vehicleLabel,
    alert.issueCategory,
    alert.message,
    alert.gateNumber,
    alert.parkingSlot,
    alert.locationDescription,
    alert.urgency,
  ]));
}

function projectMessage(record: StoredMessagePageRecord, includeOwnerUid = false): MessageApiProjection {
  if ('text' in record) {
    return {
      messageId: record.messageId,
      conversationId: record.conversationId,
      senderType: record.senderType,
      ...(includeOwnerUid && record.senderType === 'owner' ? { senderId: record.senderId } : {}),
      text: record.text,
      channel: record.channel,
      createdAt: record.createdAt,
      schemaVersion: 1,
    };
  }
  return {
    messageId: record.messageId,
    conversationId: record.conversationId,
    senderType: record.senderType,
    text: record.message,
    channel: 'web',
    createdAt: record.createdAt,
    ...(record.senderType === 'owner' ? { legacyIdentityVerified: false as const } : {}),
  };
}

function projectConversation(
  conversation: ServerConversationSnapshot,
  capability?: PublicCapabilitySnapshot | null,
): ConversationApiProjection {
  return {
    conversationId: conversation.conversationId,
    status: conversation.status,
    ...(conversation.alertId ? { alertId: conversation.alertId } : {}),
    ...(capability?.vehicleLabel || conversation.vehicleLabel
      ? { vehicleLabel: capability?.vehicleLabel || conversation.vehicleLabel }
      : {}),
    ...(capability?.issueCategory || conversation.issueCategory
      ? { issueCategory: capability?.issueCategory || conversation.issueCategory }
      : {}),
    ...(conversation.lastMessage ? {
      lastMessage: {
        messageId: conversation.lastMessage.messageId,
        senderType: conversation.lastMessage.senderType,
        text: conversation.lastMessage.text,
      },
    } : {}),
  };
}

async function authorizeVisitorInTransaction(
  token: unknown,
  intent: 'history_read' | 'message_send',
  tx: MessageTransaction,
) {
  const state: {
    capability: PublicCapabilitySnapshot | null;
    conversation: ServerConversationSnapshot | null;
    visitorTokenHash: string;
  } = { capability: null, conversation: null, visitorTokenHash: '' };
  const authorization = await authorizeVisitorConversation(token, intent, {
    async findPublicCapabilityByHash(hash): Promise<PublicConversationCapability | null> {
      state.visitorTokenHash = hash;
      state.capability = await tx.getPublicCapability(hash);
      return state.capability;
    },
    async findConversationById(id): Promise<AuthorizableConversation | null> {
      state.conversation = await tx.getConversation(id);
      return state.conversation;
    },
  });
  return { authorization, ...state };
}

async function authorizeOwnerInTransaction(
  conversationId: string,
  verifiedUid: string,
  intent: 'history_read' | 'message_send',
  tx: MessageTransaction,
) {
  const state: { conversation: ServerConversationSnapshot | null } = { conversation: null };
  const authorization = await authorizeOwnerConversation(conversationId, verifiedUid, intent, {
    async findConversationById(id) {
      state.conversation = await tx.getConversation(id);
      return state.conversation;
    },
  });
  return { authorization, ...state };
}

function pageLimit(input: unknown): number {
  if (input === undefined) return 50;
  const value = typeof input === 'string' && /^\d{1,3}$/.test(input) ? Number(input) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new MessageRepositoryError('INVALID_ARGUMENT');
  }
  return value;
}

export function createMessageService(
  repository: MessageRepository,
  dependencies: { isPushEnabled?: () => boolean; now?: () => Date; cursorSigningSecret?: string } = {},
) {
  const isPushEnabled = dependencies.isPushEnabled ?? (() => getPublicVisitorPushConfiguration().enabled);
  const now = dependencies.now ?? (() => new Date());
  return {
    async getOwnerConversations(verifiedUid: string): Promise<ConversationApiProjection[]> {
      const conversations = await repository.getOwnerConversations(verifiedUid);
      return conversations.map((conversation) => projectConversation(conversation));
    },

    async getOwnerConversationSnapshot(
      verifiedUid: string,
      rawCursor?: unknown,
      rawLimit?: unknown,
    ): Promise<OwnerConversationSnapshotResult> {
      const limit = pageLimit(rawLimit);
      const conversations = await repository.getOwnerConversations(verifiedUid);
      const nowMs = now().getTime();
      const decoded = decodeOwnerMessageDeltaCursor(
        rawCursor, verifiedUid, nowMs, dependencies.cursorSigningSecret,
      );
      const initial = rawCursor === undefined;
      const reset = decoded === null && !initial;

      // A first-time client drains the feed from its beginning so QR's initial
      // visitor message is delivered. Expired cursors rebaseline to avoid stale replay.
      const currentSequence = await repository.getOwnerNotificationSequence(verifiedUid);
      const afterSequence = initial ? 0 : reset ? currentSequence : decoded!.sequence;
      if (!initial && !reset && decoded!.sequence > currentSequence) {
        throw new MessageRepositoryError('INVALID_ARGUMENT');
      }
      const page = reset
        ? { events: [], hasMore: false }
        : await repository.getOwnerNotificationEvents({
          ownerUid: verifiedUid,
          afterSequence,
          limit,
        });
      const lastSequence = page.events.at(-1)?.sequence ?? afterSequence;

      return {
        conversations: conversations.map((conversation) => projectConversation(conversation)),
        messageDelta: {
          messages: page.events.map((event) => ({
            messageId: event.messageId,
            conversationId: event.conversationId,
            senderType: 'visitor' as const,
            text: event.text,
            ...(event.alertId ? { alertId: event.alertId } : {}),
            ...(event.vehicleLabel ? { vehicleLabel: event.vehicleLabel } : {}),
            ...(event.issueCategory ? { issueCategory: event.issueCategory } : {}),
          })),
          cursor: encodeOwnerMessageDeltaCursor({
            version: 2,
            ownerUid: verifiedUid,
            expiresAt: nowMs + OWNER_DELTA_CURSOR_TTL_MS,
            sequence: lastSequence,
          }, dependencies.cursorSigningSecret),
          hasMore: page.hasMore,
          reset,
        },
      };
    },

    async getVisitorHistory(token: unknown, cursor?: string, rawLimit?: unknown): Promise<MessageHistoryResult> {
      const limit = pageLimit(rawLimit);
      const authorized = await repository.runMessageTransaction(async (tx) =>
        authorizeVisitorInTransaction(token, 'history_read', tx));
      const { authorization, capability, conversation, visitorTokenHash } = authorized;
      if (!capability || !conversation) throw new ConversationAuthorizationError('CONVERSATION_UNAVAILABLE');
      const page = await repository.getCompatibleMessagePage({
        conversationId: authorization.conversationId,
        visitorTokenHash,
        limit,
        cursor,
      });
      return {
        conversation: projectConversation(conversation, capability),
        messages: page.messages.map((record) => projectMessage(record)),
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },

    async sendVisitorMessage(token: unknown, input: unknown) {
      const validated = validateCreateMessageInput(input);
      if (!validated.idempotencyKey) {
        throw new MessageValidationError('INVALID_IDEMPOTENCY_KEY');
      }
      const messageId = generateId('msg');
      return repository.runMessageTransaction(async (tx) => {
        const { authorization, visitorTokenHash, conversation } = await authorizeVisitorInTransaction(
          token, 'history_read', tx,
        );
        const scopeHash = actorScopeHash('visitor', visitorTokenHash);
        const actualFingerprint = requestFingerprint({
          conversationId: authorization.conversationId,
          senderType: 'visitor',
          text: validated.text,
        });
        const idempotencyId = validated.idempotencyKey
          ? idempotencyDocumentId(authorization.conversationId, scopeHash, validated.idempotencyKey)
          : undefined;
        if (idempotencyId) {
          const prior = await tx.getIdempotencyRecord(idempotencyId);
          if (prior) {
            if (
              prior.conversationId !== authorization.conversationId ||
              prior.actorScopeHash !== scopeHash ||
              prior.requestFingerprint !== actualFingerprint
            ) throw new MessageRepositoryError('MESSAGE_CONFLICT');
            return { messageId: prior.messageId, duplicate: true as const };
          }
        }
        assertConversationSendAllowed(authorization.status);
        if (!conversation?.ownerId) {
          throw new MessageRepositoryError('TRANSACTION_FAILED', 'MISSING_CONVERSATION_OWNER');
        }
        const ownerFeedSequence = await tx.getOwnerNotificationCounter(conversation.ownerId);
        const nextOwnerFeedSequence = ownerFeedSequence + 1;
        if (!Number.isSafeInteger(nextOwnerFeedSequence)) {
          throw new MessageRepositoryError('INVALID_ARGUMENT');
        }
        const sequence = (conversation.messageSequence ?? 0) + 1;
        if (!Number.isSafeInteger(sequence)) throw new MessageRepositoryError('INVALID_ARGUMENT');
        const finalMessageId = messageId;
        tx.createMessage(authorization.conversationId, {
          messageId: finalMessageId,
          conversationId: authorization.conversationId,
          senderType: 'visitor',
          text: validated.text,
          channel: 'web',
          createdAt: FieldValue.serverTimestamp(),
          sequence,
          schemaVersion: 1,
        });
        tx.createOwnerNotificationEvent(conversation.ownerId, {
          messageId: finalMessageId,
          conversationId: authorization.conversationId,
          sequence: nextOwnerFeedSequence,
          text: validated.text,
          ...(conversation.alertId ? { alertId: conversation.alertId } : {}),
          ...(conversation.vehicleLabel ? { vehicleLabel: conversation.vehicleLabel } : {}),
          ...(conversation.issueCategory ? { issueCategory: conversation.issueCategory } : {}),
        });
        if (idempotencyId) {
          tx.createIdempotencyRecord(idempotencyId, {
            conversationId: authorization.conversationId,
            messageId: finalMessageId,
            actorScopeHash: scopeHash,
            requestFingerprint: actualFingerprint,
            createdAt: FieldValue.serverTimestamp(),
          });
        }
        tx.updateConversation(authorization.conversationId, {
          status: 'waiting_for_owner',
          lastMessage: { messageId: finalMessageId, senderType: 'visitor', text: validated.text, sequence },
        });
        tx.updatePublicCapability(visitorTokenHash, { status: 'waiting_for_owner' });
        if (conversation?.alertId) {
          tx.updateAlertStatus(conversation.alertId, projectConversationStatusToAlert('waiting_for_owner'));
        }
        return { messageId: finalMessageId, duplicate: false as const };
      });
    },

    async getOwnerHistory(conversationId: string, verifiedUid: string, cursor?: string, rawLimit?: unknown): Promise<MessageHistoryResult> {
      const limit = pageLimit(rawLimit);
      const authorized = await repository.runMessageTransaction(async (tx) =>
        authorizeOwnerInTransaction(conversationId, verifiedUid, 'history_read', tx));
      const { conversation } = authorized;
      if (!conversation?.visitorTokenHash) throw new ConversationAuthorizationError('OWNER_CONVERSATION_UNAVAILABLE');
      const page = await repository.getCompatibleMessagePage({
        conversationId,
        visitorTokenHash: conversation.visitorTokenHash,
        limit,
        cursor,
      });
      return {
        conversation: projectConversation(conversation),
        messages: page.messages.map((record) => projectMessage(record, true)),
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        ...(page.conflictMessageIds?.length ? { legacyConflicts: page.conflictMessageIds } : {}),
      };
    },

    async sendOwnerMessage(
      conversationId: string,
      verifiedUid: string,
      input: unknown,
      channel: 'web' | 'whatsapp' = 'web',
    ) {
      const validated = validateCreateMessageInput(input);
      const scopeHash = actorScopeHash('owner', verifiedUid);
      if (!validated.idempotencyKey) {
        throw new MessageValidationError('INVALID_IDEMPOTENCY_KEY');
      }
      const messageId = generateId('msg');
      const pushEnabled = isPushEnabled();
      const pushJob = pushEnabled
        ? {
          jobId: `push_${sha256Hex(`carping:visitor-push:outbox:v1\0${conversationId}\0${messageId}`)}`,
          conversationId,
          messageId,
          expiresAt: new Date(now().getTime() + 7 * 24 * 60 * 60 * 1000),
        }
        : null;
      return repository.runMessageTransaction(async (tx) => {
        const { authorization, conversation } = await authorizeOwnerInTransaction(
          conversationId, verifiedUid, 'history_read', tx,
        );
        if (!conversation?.visitorTokenHash) {
          throw new ConversationAuthorizationError('OWNER_CONVERSATION_UNAVAILABLE');
        }
        const fingerprint = requestFingerprint({
          conversationId: authorization.conversationId,
          senderType: 'owner',
          channel,
          text: validated.text,
        });
        const idempotencyId = validated.idempotencyKey
          ? idempotencyDocumentId(authorization.conversationId, scopeHash, validated.idempotencyKey)
          : undefined;
        if (idempotencyId) {
          const prior = await tx.getIdempotencyRecord(idempotencyId);
          if (prior) {
            if (
              prior.conversationId !== authorization.conversationId ||
              prior.actorScopeHash !== scopeHash ||
              prior.requestFingerprint !== fingerprint
            ) throw new MessageRepositoryError('MESSAGE_CONFLICT');
            return { messageId: prior.messageId, duplicate: true as const };
          }
        }
        assertConversationSendAllowed(authorization.status);
        const sequence = (conversation.messageSequence ?? 0) + 1;
        if (!Number.isSafeInteger(sequence)) throw new MessageRepositoryError('INVALID_ARGUMENT');
        tx.createMessage(authorization.conversationId, {
          messageId,
          conversationId: authorization.conversationId,
          senderType: 'owner',
          senderId: authorization.actor.ownerUid,
          text: validated.text,
          channel,
          createdAt: FieldValue.serverTimestamp(),
          sequence,
          schemaVersion: 1,
        });
        if (pushJob) tx.createPrivatePushOutboxJob(pushJob);
        if (idempotencyId) {
          tx.createIdempotencyRecord(idempotencyId, {
            conversationId: authorization.conversationId,
            messageId,
            actorScopeHash: scopeHash,
            requestFingerprint: fingerprint,
            createdAt: FieldValue.serverTimestamp(),
          });
        }
        tx.updateConversation(authorization.conversationId, {
          status: 'waiting_for_visitor',
          lastMessage: { messageId, senderType: 'owner', text: validated.text, sequence },
        });
        tx.updatePublicCapability(conversation.visitorTokenHash, { status: 'waiting_for_visitor' });
        if (conversation.alertId) {
          tx.updateAlertStatus(conversation.alertId, projectConversationStatusToAlert('waiting_for_visitor'));
        }
        return { messageId, duplicate: false as const };
      });
    },

    async resolveConversation(conversationId: string, verifiedUid: string) {
      return repository.runMessageTransaction(async (tx) => {
        const { authorization, conversation } = await authorizeOwnerInTransaction(
          conversationId, verifiedUid, 'history_read', tx,
        );
        if (!conversation?.visitorTokenHash) {
          throw new ConversationAuthorizationError('OWNER_CONVERSATION_UNAVAILABLE');
        }
        if (authorization.status === 'resolved') {
          tx.updatePublicCapability(conversation.visitorTokenHash, { status: 'resolved' });
          if (conversation.alertId) {
            tx.updateAlertStatus(conversation.alertId, projectConversationStatusToAlert('resolved'));
          }
          return { resolved: true, duplicate: true };
        }
        if (['closed', 'expired', 'suspended'].includes(authorization.status)) {
          throw new ConversationAuthorizationError('TERMINAL_CONVERSATION');
        }
        tx.updateConversation(conversationId, { status: 'resolved' });
        tx.updatePublicCapability(conversation.visitorTokenHash, { status: 'resolved' });
        if (conversation.alertId) {
          tx.updateAlertStatus(conversation.alertId, projectConversationStatusToAlert('resolved'));
        }
        return { resolved: true, duplicate: false };
      });
    },

    async createInitialConversation(
      bundle: InitialConversationBundle,
      rawIdempotencyKey: unknown,
      rawTagScope: unknown,
    ) {
      const idempotencyKey = normalizeIdempotencyKey(rawIdempotencyKey);
      if (typeof rawTagScope !== 'string' || !/^[a-f0-9]{64}$/i.test(rawTagScope)) {
        throw new MessageRepositoryError('INVALID_ARGUMENT');
      }
      const tagScope = rawTagScope.toLowerCase();
      const scopeHash = sha256Hex(`carping:initial-alert-idempotency-scope:v1\0${tagScope}`);
      const idempotencyId = idempotencyDocumentId(`qr_${tagScope}`, scopeHash, idempotencyKey);
      const fingerprint = initialAlertRequestFingerprint(tagScope, bundle);
      const ownerUid = bundle.conversation.ownerId;
      if (typeof ownerUid !== 'string' || ownerUid.length === 0) {
        throw new MessageRepositoryError('INVALID_ARGUMENT');
      }
      const replayResult = (prior: NonNullable<Awaited<ReturnType<MessageTransaction['getIdempotencyRecord']>>>) => {
        if (
          !prior.alertId ||
          prior.actorScopeHash !== scopeHash ||
          prior.requestFingerprint !== fingerprint
        ) throw new MessageRepositoryError('MESSAGE_CONFLICT');
        return {
          alertId: prior.alertId,
          conversationId: prior.conversationId,
          messageId: prior.messageId,
          duplicate: true as const,
        };
      };
      try {
        return await repository.runMessageTransaction(async (tx) => {
          const prior = await tx.getIdempotencyRecord(idempotencyId);
          if (prior) return replayResult(prior);

          const ownerSequence = await tx.getOwnerNotificationCounter(ownerUid);
          tx.createInitialConversation(bundle);
          tx.createOwnerNotificationEvent(ownerUid, {
            messageId: bundle.message.messageId,
            conversationId: bundle.conversationId,
            sequence: ownerSequence + 1,
            text: bundle.message.text,
            ...(bundle.alertId ? { alertId: bundle.alertId } : {}),
            ...(typeof bundle.conversation.vehicleLabel === 'string'
              ? { vehicleLabel: bundle.conversation.vehicleLabel }
              : {}),
            ...(typeof bundle.conversation.issueCategory === 'string'
              ? { issueCategory: bundle.conversation.issueCategory }
              : {}),
          });
          tx.createIdempotencyRecord(idempotencyId, {
            alertId: bundle.alertId,
            conversationId: bundle.conversationId,
            messageId: bundle.message.messageId,
            actorScopeHash: scopeHash,
            requestFingerprint: fingerprint,
            createdAt: FieldValue.serverTimestamp(),
          });
          return {
            alertId: bundle.alertId,
            conversationId: bundle.conversationId,
            messageId: bundle.message.messageId,
            duplicate: false as const,
          };
        });
      } catch (error) {
        if (!(error instanceof MessageRepositoryError) || error.code !== 'MESSAGE_CONFLICT') {
          throw error;
        }
        return repository.runMessageTransaction(async (tx) => {
          const prior = await tx.getIdempotencyRecord(idempotencyId);
          if (!prior) throw error;
          const result = replayResult(prior);
          if (
            prior.alertId === bundle.alertId &&
            prior.conversationId === bundle.conversationId &&
            prior.messageId === bundle.message.messageId
          ) return { ...result, duplicate: false as const };
          return result;
        });
      }
    },
  };
}
