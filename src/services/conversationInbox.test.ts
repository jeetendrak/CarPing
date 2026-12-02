import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchOwnerConversations,
  getConversationInboxViewState,
  selectInboxConversation,
  type ConversationInboxItem,
} from './conversationInbox.ts';

const conversation: ConversationInboxItem = {
  conversationId: 'conv_owner_1',
  status: 'waiting_for_owner',
  alertId: 'alt_1',
};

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
    const result = await fetchOwnerConversations(user, dependencies(
      new Response(JSON.stringify({ conversations: [conversation] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      calls,
    ));

    assert.equal(tokenRequested, true);
    assert.equal(calls[0].path, '/api/conversations');
    assert.deepEqual(calls[0].init.headers, { Authorization: 'Bearer test-id-token' });
    assert.deepEqual(result, [conversation]);
  }
});

test('owner inbox surfaces safe API errors instead of treating them as an empty list', async () => {
  await assert.rejects(
    fetchOwnerConversations(
      { getIdToken: async () => 'test-id-token' },
      dependencies(new Response(JSON.stringify({ error: 'Messaging request failed.' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })),
    ),
    /Messaging request failed\./,
  );

  await assert.rejects(
    fetchOwnerConversations(
      { getIdToken: async () => 'test-id-token' },
      dependencies(new Response('<html>Unavailable</html>', { status: 503 })),
    ),
    /Conversation service unavailable\./,
  );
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
