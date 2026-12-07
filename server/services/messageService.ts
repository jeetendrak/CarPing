import { FieldValue } from 'firebase-admin/firestore';
import { generateId, sha256Hex } from './securityService.ts';
import {
  authorizeOwnerConversation,
  authorizeVisitorConversation,
  assertConversationSendAllowed,
  ConversationAuthorizationError,
  type AuthorizableConversation,
  type PublicConversationCapability,
} from './conversationAuthorization.ts';
import { validateCreateMessageInput } from './messageValidation.ts';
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
}

export interface MessageHistoryResult {
  conversation: ConversationApiProjection;
  messages: MessageApiProjection[];
  nextCursor?: string;
  legacyConflicts?: string[];
  conflictMessageIds?: string[];
}

function actorScopeHash(kind: 'visitor' | 'owner', identity: string): string {
  return sha256Hex(`carping:message-idempotency:scope:v1\0${kind}\0${identity}`);
}

function requestFingerprint(params: {
  conversationId: string;
  senderType: 'visitor' | 'owner';
  text: string;
}): string {
  return sha256Hex(JSON.stringify([
    'carping:message-request:v1',
    params.conversationId,
    params.senderType,
    'web',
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
  dependencies: { isPushEnabled?: () => boolean; now?: () => Date } = {},
) {
  const isPushEnabled = dependencies.isPushEnabled ?? (() => getPublicVisitorPushConfiguration().enabled);
  const now = dependencies.now ?? (() => new Date());
  return {
    async getOwnerConversations(verifiedUid: string): Promise<ConversationApiProjection[]> {
      const conversations = await repository.getOwnerConversations(verifiedUid);
      return conversations.map((conversation) => projectConversation(conversation));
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
        const finalMessageId = messageId;
        tx.createMessage(authorization.conversationId, {
          messageId: finalMessageId,
          conversationId: authorization.conversationId,
          senderType: 'visitor',
          text: validated.text,
          channel: 'web',
          createdAt: FieldValue.serverTimestamp(),
          schemaVersion: 1,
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
        tx.updateConversation(authorization.conversationId, { status: 'waiting_for_owner' });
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

    async sendOwnerMessage(conversationId: string, verifiedUid: string, input: unknown) {
      const validated = validateCreateMessageInput(input);
      const scopeHash = actorScopeHash('owner', verifiedUid);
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
        tx.createMessage(authorization.conversationId, {
          messageId,
          conversationId: authorization.conversationId,
          senderType: 'owner',
          senderId: authorization.actor.ownerUid,
          text: validated.text,
          channel: 'web',
          createdAt: FieldValue.serverTimestamp(),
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
        tx.updateConversation(authorization.conversationId, { status: 'waiting_for_visitor' });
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

    async createInitialConversation(bundle: InitialConversationBundle) {
      await repository.runMessageTransaction(async (tx) => {
        tx.createInitialConversation(bundle);
      });
    },
  };
}
