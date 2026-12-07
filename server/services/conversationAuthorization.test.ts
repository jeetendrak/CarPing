import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256Hex } from './securityService.ts';
import {
  authorizeOwnerConversation,
  authorizeVisitorConversation,
  ConversationAuthorizationError,
  type AuthorizableConversation,
  type ConversationAuthorizationLookups,
  type PublicConversationCapability,
} from './conversationAuthorization.ts';

const token = 'ab'.repeat(24);

function conversation(
  overrides: Partial<AuthorizableConversation> = {}
): AuthorizableConversation {
  return {
    conversationId: 'conv_test_01',
    ownerId: 'owner_01',
    status: 'waiting_for_owner',
    ...overrides,
  };
}

function lookups(options: {
  capability?: PublicConversationCapability | null;
  parent?: AuthorizableConversation | null;
  onCapabilityHash?: (hash: string) => void;
} = {}): ConversationAuthorizationLookups {
  return {
    async findPublicCapabilityByHash(hash) {
      options.onCapabilityHash?.(hash);
      return options.capability === undefined
        ? { conversationId: 'conv_test_01' }
        : options.capability;
    },
    async findConversationById() {
      return options.parent === undefined ? conversation() : options.parent;
    },
  };
}

test('valid visitor token is hashed and only its hash reaches capability lookup', async () => {
  let lookedUpHash = '';
  const result = await authorizeVisitorConversation(token, 'history_read', lookups({
    onCapabilityHash: (hash) => { lookedUpHash = hash; },
  }));

  assert.equal(lookedUpHash, sha256Hex(token));
  assert.notEqual(lookedUpHash, token);
  assert.deepEqual(result.actor, { kind: 'visitor' });
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.equal(JSON.stringify(result).includes(lookedUpHash), false);
});

test('hexadecimal capability case is normalized before hashing', async () => {
  const uppercaseToken = token.toUpperCase();
  let lookedUpHash = '';
  await authorizeVisitorConversation(uppercaseToken, 'history_read', lookups({
    onCapabilityHash: (hash) => { lookedUpHash = hash; },
  }));
  assert.equal(lookedUpHash, sha256Hex(token));
});

test('visitor token must be exactly 48 hexadecimal characters with no surrounding content', async () => {
  const invalidTokens: unknown[] = [
    'a'.repeat(47),
    'a'.repeat(49),
    'g'.repeat(48),
    ` ${token}`,
    `${token} `,
    `<${token}>`,
    'a'.repeat(129),
  ];

  for (const input of invalidTokens) {
    await assert.rejects(
      authorizeVisitorConversation(input, 'history_read', lookups()),
      (error: unknown) => error instanceof ConversationAuthorizationError &&
        error.code === 'INVALID_VISITOR_CAPABILITY'
    );
  }
});

test('missing and non-string visitor tokens fail with a safe capability error', async () => {
  for (const input of ['', null, undefined, 123]) {
    await assert.rejects(
      authorizeVisitorConversation(input, 'history_read', lookups()),
      (error: unknown) => error instanceof ConversationAuthorizationError &&
        error.code === 'INVALID_VISITOR_CAPABILITY'
    );
  }
});

test('unknown capability and missing parent fail safely', async () => {
  await assert.rejects(
    authorizeVisitorConversation(token, 'history_read', lookups({ capability: null })),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'INVALID_VISITOR_CAPABILITY'
  );
  await assert.rejects(
    authorizeVisitorConversation(token, 'history_read', lookups({ parent: null })),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'CONVERSATION_UNAVAILABLE'
  );
});

test('capability must point to the loaded parent conversation', async () => {
  await assert.rejects(
    authorizeVisitorConversation(token, 'history_read', lookups({
      capability: { conversationId: 'conv_other' },
      parent: conversation(),
    })),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'CONVERSATION_UNAVAILABLE'
  );
});

test('closed history is readable while all terminal visitor send states are rejected', async () => {
  const closedLookups = lookups({ parent: conversation({ status: 'closed' }) });
  const read = await authorizeVisitorConversation(token, 'history_read', closedLookups);
  assert.equal(read.status, 'closed');

  for (const status of ['resolved', 'closed', 'expired', 'suspended'] as const) {
    await assert.rejects(
      authorizeVisitorConversation(token, 'message_send', lookups({
        parent: conversation({ status }),
      })),
      (error: unknown) => error instanceof ConversationAuthorizationError &&
        error.code === 'TERMINAL_CONVERSATION'
    );
  }
});

test('explicit expired status blocks send but expiresAt alone does not expire a conversation', async () => {
  const result = await authorizeVisitorConversation(token, 'message_send', lookups({
    parent: conversation({ expiresAt: new Date(0) }),
  }));
  assert.equal(result.status, 'waiting_for_owner');
});

test('owner authorization derives sender UID from verified input and hides missing/mismatch equally', async () => {
  const result = await authorizeOwnerConversation(
    'conv_test_01', 'owner_01', 'history_read',
    { findConversationById: async () => conversation({ status: 'closed' }) }
  );
  assert.deepEqual(result.actor, { kind: 'owner', ownerUid: 'owner_01' });
  assert.equal(result.status, 'closed');

  const wrongOwner = authorizeOwnerConversation(
    'conv_test_01', 'attacker', 'history_read',
    { findConversationById: async () => conversation() }
  );
  const missing = authorizeOwnerConversation(
    'conv_test_01', 'owner_01', 'history_read',
    { findConversationById: async () => null }
  );
  await assert.rejects(wrongOwner, (error: unknown) =>
    error instanceof ConversationAuthorizationError && error.code === 'OWNER_CONVERSATION_UNAVAILABLE'
  );
  await assert.rejects(missing, (error: unknown) =>
    error instanceof ConversationAuthorizationError && error.code === 'OWNER_CONVERSATION_UNAVAILABLE'
  );
});

test('owner send rejects terminal status', async () => {
  await assert.rejects(
    authorizeOwnerConversation(
      'conv_test_01', 'owner_01', 'message_send',
      { findConversationById: async () => conversation({ status: 'resolved' }) }
    ),
    (error: unknown) => error instanceof ConversationAuthorizationError &&
      error.code === 'TERMINAL_CONVERSATION'
  );
});
