import assert from 'node:assert/strict';
import test from 'node:test';
import { projectConversationStatusToAlert } from './conversationStatusProjection.ts';

test('maps conversation states to existing coarse alert lifecycle values', () => {
  assert.equal(projectConversationStatusToAlert('new'), 'new');
  assert.equal(projectConversationStatusToAlert('active'), 'new');
  assert.equal(projectConversationStatusToAlert('waiting_for_owner'), 'new');
  assert.equal(projectConversationStatusToAlert('waiting_for_visitor'), 'new');
  assert.equal(projectConversationStatusToAlert('resolved'), 'resolved');
  assert.equal(projectConversationStatusToAlert('closed'), 'closed');
  assert.equal(projectConversationStatusToAlert('expired'), 'closed');
  assert.equal(projectConversationStatusToAlert('suspended'), 'closed');
});

test('rejects an invalid runtime conversation status instead of returning undefined', () => {
  assert.throws(
    () => projectConversationStatusToAlert('unexpected' as never),
    { message: 'INVALID_CONVERSATION_STATUS' },
  );
});
