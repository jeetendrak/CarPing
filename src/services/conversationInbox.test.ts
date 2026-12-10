import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  fetchOwnerConversationSnapshot,
  getConversationInboxViewState,
  selectInboxConversation,
  type ConversationInboxItem,
} from './conversationInbox.ts';

const conversation: ConversationInboxItem = {
  conversationId: 'conv_owner_1',
  status: 'waiting_for_owner',
  alertId: 'alt_1',
};

const emptyDelta = { messages: [], cursor: 'cursor_1', hasMore: false, reset: false };
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function dependencies(response: Response, calls: Array<{ path: string; init: RequestInit }> = []) {
  return {
    request: async (path: string, init: RequestInit) => {
      calls.push({ path, init });
      return response;
    },
    isJsonResponse: (candidate: Response) =>
      candidate.headers.get('content-type')?.includes('application/json') || false,
    parseJsonResponse: async <T>(candidate: Response) => await candidate.json() as T,
  };
}

test('owner inbox starts in a loading state and distinguishes empty results from failures', () => {
  assert.equal(getConversationInboxViewState({ loading: true, error: '', count: 0 }), 'loading');
  assert.equal(getConversationInboxViewState({ loading: false, error: '', count: 0 }), 'empty');
  assert.equal(getConversationInboxViewState({ loading: false, error: 'API unavailable', count: 0 }), 'error');
  assert.equal(getConversationInboxViewState({ loading: false, error: '', count: 1 }), 'ready');
});

test('authenticated owner and superadmin sessions both request the owner-scoped conversation endpoint', async () => {
  for (const role of ['owner', 'superadmin'] as const) {
    const calls: Array<{ path: string; init: RequestInit }> = [];
    let tokenRequested = false;
    const user = {
      role,
      getIdToken: async () => {
        tokenRequested = true;
        return 'test-id-token';
      },
    };
    const result = await fetchOwnerConversationSnapshot(user, dependencies(
      new Response(JSON.stringify({ conversations: [conversation], messageDelta: emptyDelta }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      calls,
    ));

    assert.equal(tokenRequested, true);
    assert.equal(calls[0].path, '/api/conversations');
    assert.deepEqual(calls[0].init.headers, { Authorization: 'Bearer test-id-token' });
    assert.deepEqual(result.conversations, [conversation]);
    assert.deepEqual(result.messageDelta, emptyDelta);
  }
});

test('notification polling carries the stable delta cursor and receives every returned event', async () => {
  const events = ['msg_1', 'msg_2', 'msg_3'].map((messageId) => ({
    messageId,
    conversationId: conversation.conversationId,
    senderType: 'visitor' as const,
    text: messageId,
  }));
  const calls: Array<{ path: string; init: RequestInit }> = [];
  const result = await fetchOwnerConversationSnapshot(
    { getIdToken: async () => 'verified-owner-token' },
    dependencies(new Response(JSON.stringify({
      conversations: [conversation],
      messageDelta: { messages: events, cursor: 'next_cursor', hasMore: true, reset: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } }), calls),
    undefined,
    'cursor+previous',
  );
  assert.equal(calls[0].path, '/api/conversations?messageCursor=cursor%2Bprevious');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer verified-owner-token');
  assert.deepEqual(result.messageDelta.messages.map((message) => message.messageId), ['msg_1', 'msg_2', 'msg_3']);
  assert.equal(result.messageDelta.hasMore, true);
  assert.equal(result.messageDelta.cursor, 'next_cursor');
});

test('owner inbox surfaces safe API errors instead of treating them as an empty list', async () => {
  await assert.rejects(
    fetchOwnerConversationSnapshot(
      { getIdToken: async () => 'test-id-token' },
      dependencies(new Response(JSON.stringify({ error: 'Messaging request failed.' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })),
    ),
    /Messaging request failed\./,
  );

  await assert.rejects(
    fetchOwnerConversationSnapshot(
      { getIdToken: async () => 'test-id-token' },
      dependencies(new Response('<html>Unavailable</html>', { status: 503 })),
    ),
    /Conversation service unavailable\./,
  );
});

test('owner conversation requests pass cancellation through and ignore an already-aborted request', async () => {
  const controller = new AbortController();
  const calls: Array<{ path: string; init: RequestInit }> = [];
  await fetchOwnerConversationSnapshot(
    { getIdToken: async () => 'test-id-token' },
    dependencies(new Response(JSON.stringify({ conversations: [], messageDelta: emptyDelta }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }), calls),
    controller.signal,
  );
  assert.equal(calls[0].init.signal, controller.signal);

  const aborted = new AbortController();
  aborted.abort();
  let requestStarted = false;
  await assert.rejects(
    fetchOwnerConversationSnapshot(
      { getIdToken: async () => 'test-id-token' },
      {
        ...dependencies(new Response('{}')),
        request: async () => { requestStarted = true; return new Response('{}'); },
      },
      aborted.signal,
    ),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
  assert.equal(requestStarted, false);
});

test('Inbox and notification components never read or subscribe to protected Firestore conversations directly', () => {
  for (const relativePath of [
    'src/contexts/NotificationContext.tsx',
    'src/pages/dashboard/AlertsAndMessagesPage.tsx',
  ]) {
    const source = readFileSync(path.join(sourceRoot, relativePath), 'utf8');
    assert.doesNotMatch(source, /\b(?:collection|collectionGroup|doc)\s*\(\s*db\s*,\s*['"]conversations/);
  }
});

test('Open Chat selects the requested conversation and reports absent targets without choosing another thread', () => {
  assert.deepEqual(selectInboxConversation({
    conversations: [conversation],
    targetConversationId: conversation.conversationId,
    previousConversationId: null,
  }), { selected: conversation, targetMissing: false });

  assert.deepEqual(selectInboxConversation({
    conversations: [conversation],
    targetConversationId: 'conv_missing',
    previousConversationId: conversation.conversationId,
  }), { selected: null, targetMissing: true });
});

test('owner list selection preserves a previous thread when no deep link is present', () => {
  assert.deepEqual(selectInboxConversation({
    conversations: [conversation],
    targetConversationId: null,
    previousConversationId: conversation.conversationId,
  }), { selected: conversation, targetMissing: false });
});
