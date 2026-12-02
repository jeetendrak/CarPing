import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyLegacyMessageCandidates } from './legacyMessageReconciliation.ts';

const timestamp = { seconds: 1_700_000_000, nanoseconds: 0 };
const visitor = (overrides: Record<string, unknown> = {}) => ({
  conversationId: 'conv_1', messageId: 'msg_1', senderType: 'visitor',
  message: 'Please move the car', createdAt: timestamp, ...overrides,
});

test('classifies identical legacy copies as duplicates without mutating source records', () => {
  const first = visitor();
  const second = visitor();
  const result = classifyLegacyMessageCandidates([
    { source: 'canonical', record: first },
    { source: 'public', record: second },
  ]);
  assert.deepEqual(result, [{
    conversationId: 'conv_1', messageId: 'msg_1', classification: 'duplicate',
    reason: 'identical_copies', sources: ['canonical', 'public'],
  }]);
  assert.deepEqual(first, visitor());
  assert.deepEqual(second, visitor());
});

test('classifies same-ID conflicting content for manual review', () => {
  const result = classifyLegacyMessageCandidates([
    { source: 'canonical', record: visitor() },
    { source: 'public', record: visitor({ message: 'Different text' }) },
  ]);
  assert.equal(result[0].classification, 'manual_review');
  assert.equal(result[0].reason, 'conflicting_copies');
});

test('never trusts legacy owner senderType without independent identity evidence', () => {
  const result = classifyLegacyMessageCandidates([
    { source: 'public', record: visitor({ senderType: 'owner' }) },
  ]);
  assert.equal(result[0].classification, 'manual_review');
  assert.equal(result[0].reason, 'untrusted_owner_identity');
});

test('classifies missing or invalid timestamps and malformed records for review', () => {
  const result = classifyLegacyMessageCandidates([
    { source: 'public', record: visitor({ createdAt: undefined }) },
    { source: 'canonical', record: { conversationId: 'conv_1', messageId: 'msg_2' } },
  ]);
  assert.equal(result[0].reason, 'missing_timestamp');
  assert.equal(result[1].reason, 'invalid_message_content');
});

test('rejects empty, whitespace-only, and unsupported sender records as ineligible', () => {
  const empty = classifyLegacyMessageCandidates([
    { source: 'public', record: visitor({ message: '' }) },
  ]);
  const whitespace = classifyLegacyMessageCandidates([
    { source: 'public', record: visitor({ message: '  \n ' }) },
  ]);
  const unsupported = classifyLegacyMessageCandidates([
    { source: 'public', record: visitor({ senderType: 'operator' }) },
  ]);
  assert.equal(empty[0].reason, 'invalid_message_content');
  assert.equal(whitespace[0].reason, 'invalid_message_content');
  assert.equal(unsupported[0].reason, 'unsupported_sender_type');
  assert.equal(empty[0].classification, 'manual_review');
  assert.equal(unsupported[0].classification, 'manual_review');
});

test('accepts valid visitor and canonical-compatible text without mutating records', () => {
  const legacy = visitor();
  const canonical = {
    conversationId: 'conv_1', messageId: 'msg_2', senderType: 'visitor',
    text: 'Canonical visitor message', channel: 'web', createdAt: timestamp, schemaVersion: 1,
  };
  const result = classifyLegacyMessageCandidates([
    { source: 'public', record: legacy },
    { source: 'canonical', record: canonical },
  ]);
  assert.equal(result[0].classification, 'eligible');
  assert.equal(result[1].classification, 'eligible');
  assert.deepEqual(legacy, visitor());
  assert.equal(canonical.text, 'Canonical visitor message');
});

test('never treats alert business text as an eligible message candidate', () => {
  const result = classifyLegacyMessageCandidates([
    { source: 'alert', record: visitor({ message: 'Alert business message' }) },
  ]);
  assert.equal(result[0].classification, 'manual_review');
  assert.equal(result[0].reason, 'alert_source_not_message');
});
