import { sha256Hex } from './securityService.ts';

export type ConversationStatus =
  | 'new'
  | 'active'
  | 'waiting_for_owner'
  | 'waiting_for_visitor'
  | 'resolved'
  | 'closed'
  | 'expired'
  | 'suspended';

export type ConversationAccessIntent = 'history_read' | 'message_send';

export interface PublicConversationCapability {
  conversationId: string;
}

export interface AuthorizableConversation {
  conversationId: string;
  ownerId: string;
  status: ConversationStatus;
  /** Retained as data only; WP1.2 deliberately applies no time-based expiry. */
  expiresAt?: unknown;
}

export interface ConversationAuthorizationLookups {
  findPublicCapabilityByHash(
    visitorTokenHash: string
  ): Promise<PublicConversationCapability | null>;
  findConversationById(
    conversationId: string
  ): Promise<AuthorizableConversation | null>;
}

export interface VisitorConversationAuthorization {
  conversationId: string;
  status: ConversationStatus;
  actor: { kind: 'visitor' };
}

/** Server-internal authorization result. Never serialize this shape to a browser. */
export interface VisitorConversationCapabilityAuthorization extends VisitorConversationAuthorization {
  visitorTokenHash: string;
}

export interface OwnerConversationAuthorization {
  conversationId: string;
  status: ConversationStatus;
  actor: { kind: 'owner'; ownerUid: string };
}

export type ConversationAuthorizationErrorCode =
  | 'INVALID_VISITOR_CAPABILITY'
  | 'CONVERSATION_UNAVAILABLE'
  | 'OWNER_CONVERSATION_UNAVAILABLE'
  | 'TERMINAL_CONVERSATION';

export class ConversationAuthorizationError extends Error {
  constructor(readonly code: ConversationAuthorizationErrorCode) {
    super(code);
    this.name = 'ConversationAuthorizationError';
  }
}

const TERMINAL_SEND_STATUSES = new Set<ConversationStatus>([
  'resolved',
  'closed',
  'expired',
  'suspended',
]);

const VALID_STATUSES = new Set<ConversationStatus>([
  'new',
  'active',
  'waiting_for_owner',
  'waiting_for_visitor',
  'resolved',
  'closed',
  'expired',
  'suspended',
]);

function normalizeVisitorToken(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-fA-F0-9]{48}$/.test(input)) {
    throw new ConversationAuthorizationError('INVALID_VISITOR_CAPABILITY');
  }
  return input.toLowerCase();
}

function isConversationStatus(value: unknown): value is ConversationStatus {
  return typeof value === 'string' && VALID_STATUSES.has(value as ConversationStatus);
}

export function assertConversationSendAllowed(status: ConversationStatus): void {
  if (TERMINAL_SEND_STATUSES.has(status)) {
    throw new ConversationAuthorizationError('TERMINAL_CONVERSATION');
  }
}

/** Validates a raw visitor token and returns only the server-side hash with its authorization. */
export async function authorizeVisitorConversationWithCapabilityHash(
  rawSecureToken: unknown,
  intent: ConversationAccessIntent,
  lookups: ConversationAuthorizationLookups
): Promise<VisitorConversationCapabilityAuthorization> {
  const token = normalizeVisitorToken(rawSecureToken);
  const capabilityHash = sha256Hex(token);
  const capability = await lookups.findPublicCapabilityByHash(capabilityHash);
  if (!capability || typeof capability.conversationId !== 'string' || !capability.conversationId) {
    throw new ConversationAuthorizationError('INVALID_VISITOR_CAPABILITY');
  }

  const conversation = await lookups.findConversationById(capability.conversationId);
  if (
    !conversation ||
    conversation.conversationId !== capability.conversationId ||
    !isConversationStatus(conversation.status)
  ) {
    throw new ConversationAuthorizationError('CONVERSATION_UNAVAILABLE');
  }

  if (intent === 'message_send') assertConversationSendAllowed(conversation.status);

  return {
    conversationId: conversation.conversationId,
    status: conversation.status,
    actor: { kind: 'visitor' },
    visitorTokenHash: capabilityHash,
  };
}

/** Validates a raw visitor token, resolves its capability, and authorizes the requested action. */
export async function authorizeVisitorConversation(
  rawSecureToken: unknown,
  intent: ConversationAccessIntent,
  lookups: ConversationAuthorizationLookups
): Promise<VisitorConversationAuthorization> {
  const { visitorTokenHash: _visitorTokenHash, ...authorization } =
    await authorizeVisitorConversationWithCapabilityHash(rawSecureToken, intent, lookups);
  return authorization;
}

/** Owner mismatch and missing conversation intentionally share one safe error category. */
export async function authorizeOwnerConversation(
  conversationId: string,
  verifiedOwnerUid: string,
  intent: ConversationAccessIntent,
  lookups: Pick<ConversationAuthorizationLookups, 'findConversationById'>
): Promise<OwnerConversationAuthorization> {
  if (!conversationId || !verifiedOwnerUid) {
    throw new ConversationAuthorizationError('OWNER_CONVERSATION_UNAVAILABLE');
  }

  const conversation = await lookups.findConversationById(conversationId);
  if (
    !conversation ||
    conversation.conversationId !== conversationId ||
    conversation.ownerId !== verifiedOwnerUid ||
    !isConversationStatus(conversation.status)
  ) {
    throw new ConversationAuthorizationError('OWNER_CONVERSATION_UNAVAILABLE');
  }

  if (intent === 'message_send') assertConversationSendAllowed(conversation.status);

  return {
    conversationId: conversation.conversationId,
    status: conversation.status,
    actor: { kind: 'owner', ownerUid: verifiedOwnerUid },
  };
}
