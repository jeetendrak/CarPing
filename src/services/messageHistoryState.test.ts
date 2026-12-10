import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVisitorConversationResetState,
  isCurrentHistoryRequest,
  isVisitorConversationStateCurrent,
  mergeConversationConflicts,
  resetMessageSnapshotState,
  trackMessageSnapshot,
} from './messageHistoryState.ts';

const ownerReply = { messageId: 'owner_1', senderType: 'owner' as const, createdAt: 200 };

test('initial history completes before the first poll without notifying historical owner messages', () => {
  const initial = trackMessageSnapshot(new Set(), false, [{ ...ownerReply, createdAt: 90 }], 'initial', 100);
  assert.equal(initial.baselineEstablished, true);
  assert.deepEqual(initial.newOwnerMessages, []);
  const nextReply = { ...ownerReply, messageId: 'owner_2', createdAt: 110 };
  const poll = trackMessageSnapshot(initial.knownIds, initial.baselineEstablished, [nextReply], 'live', 100);
  assert.deepEqual(poll.newOwnerMessages, [nextReply]);
  const empty = trackMessageSnapshot(new Set(), false, [], 'initial', 100);
  assert.equal(empty.baselineEstablished, true);
});

test('first poll can win the initial-history race and still notify a reply created after loading began', () => {
  const duringLoad = { ...ownerReply, createdAt: 110 };
  const firstPoll = trackMessageSnapshot(new Set(), false, [duringLoad], 'live', 100);
  assert.equal(firstPoll.baselineEstablished, true);
  assert.deepEqual(firstPoll.newOwnerMessages, [duringLoad]);

  const lateInitial = trackMessageSnapshot(firstPoll.knownIds, firstPoll.baselineEstablished,
    [duringLoad], 'initial', 100);
  assert.deepEqual(lateInitial.newOwnerMessages, []);
});

test('owner reply included while initial history is loading is notified once', () => {
  const duringLoad = { ...ownerReply, createdAt: 110 };
  const initial = trackMessageSnapshot(new Set(), false, [duringLoad], 'initial', 100);
  assert.deepEqual(initial.newOwnerMessages, [duringLoad]);
  const poll = trackMessageSnapshot(initial.knownIds, initial.baselineEstablished,
    [duringLoad], 'live', 100);
  assert.deepEqual(poll.newOwnerMessages, []);
});

test('older history never creates notifications and seeds IDs against later duplicates', () => {
  const older = trackMessageSnapshot(new Set(), true, [ownerReply], 'older', 100);
  const laterPoll = trackMessageSnapshot(older.knownIds, true, [ownerReply], 'live', 100);
  assert.deepEqual(older.newOwnerMessages, []);
  assert.deepEqual(laterPoll.newOwnerMessages, []);
});

test('new live owner reply notifies once while unchanged polls and duplicate IDs do not', () => {
  const first = trackMessageSnapshot(new Set(['baseline']), true, [ownerReply], 'live', 100);
  assert.deepEqual(first.newOwnerMessages, [ownerReply]);
  const repeat = trackMessageSnapshot(first.knownIds, true, [ownerReply], 'live', 100);
  assert.deepEqual(repeat.newOwnerMessages, []);
  const unchanged = trackMessageSnapshot(repeat.knownIds, true, [], 'live');
  assert.deepEqual(unchanged.newOwnerMessages, []);
});

test('switching visitor tokens clears prior metadata, messages, pagination and notification baseline', () => {
  const prior = {
    conversation: { conversationId: 'conv_a' },
    messages: [{ messageId: 'msg_a', senderType: 'owner' as const }],
    nextCursor: 'cursor_a',
    error: 'old error',
    loading: false,
  };
  assert.equal(isVisitorConversationStateCurrent('token_a', 'token_b'), false);

  const reset = createVisitorConversationResetState<typeof prior.conversation, typeof prior.messages[number]>();
  assert.deepEqual(reset, {
    conversation: null,
    messages: [],
    nextCursor: undefined,
    error: '',
    loading: true,
  });
  const tracking = resetMessageSnapshotState();
  assert.deepEqual([...tracking.knownIds], []);
  assert.equal(tracking.baselineEstablished, false);

  const tokenBHistory = [{ messageId: 'msg_b', senderType: 'owner' as const }];
  const bSnapshot = trackMessageSnapshot(tracking.knownIds, tracking.baselineEstablished,
    tokenBHistory, 'initial');
  const displayed = [...reset.messages, ...tokenBHistory];
  assert.equal(isVisitorConversationStateCurrent('token_b', 'token_b'), true);
  assert.deepEqual(displayed.map((message) => message.messageId), ['msg_b']);
  assert.equal(displayed.some((message) => message.messageId === 'msg_a'), false);
  assert.equal(isCurrentHistoryRequest({
    requestConversationId: 'token_a',
    selectedConversationId: 'token_b',
    requestGeneration: 1,
    currentGeneration: 2,
  }), false);
  assert.deepEqual(bSnapshot.newOwnerMessages, []);
});

test('conflict IDs accumulate across pages, deduplicate, and reset on conversation change', () => {
  const firstPage = mergeConversationConflicts({ conversationId: null, messageIds: [] }, 'conv_a', ['m1']);
  const olderPage = mergeConversationConflicts(firstPage, 'conv_a', ['m2', 'm1']);
  assert.deepEqual(olderPage.messageIds, ['m1', 'm2']);
  const switched = mergeConversationConflicts(olderPage, 'conv_b', ['m3']);
  assert.deepEqual(switched.messageIds, ['m3']);
});

test('history request guard rejects stale selection, generation and older-page responses', () => {
  const current = { requestConversationId: 'conv_b', selectedConversationId: 'conv_b',
    requestGeneration: 4, currentGeneration: 4 };
  assert.equal(isCurrentHistoryRequest(current), true);
  assert.equal(isCurrentHistoryRequest({ ...current, requestConversationId: 'conv_a' }), false);
  assert.equal(isCurrentHistoryRequest({ ...current, requestGeneration: 3 }), false);
});
