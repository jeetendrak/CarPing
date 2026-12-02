import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  normalizeMetaStatus,
  verifyMetaWebhookSignature,
  verifyMetaWebhookToken,
} from './metaWebhookAdapter.ts';

test('Meta webhook signature verification authenticates exact raw bytes', () => {
  const body = Buffer.from('{"entry":[]}');
  const secret = 'unit-test-meta-secret';
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal(verifyMetaWebhookSignature(body, signature, secret), true);
  assert.equal(verifyMetaWebhookSignature(Buffer.from('{"entry": []}'), signature, secret), false);
  assert.equal(verifyMetaWebhookSignature(body, signature, ''), false);
  assert.equal(verifyMetaWebhookSignature(body, 'sha256=bad', secret), false);
});

test('Meta webhook verification token comparison and status normalization are constrained', () => {
  assert.equal(verifyMetaWebhookToken('test-token', 'test-token'), true);
  assert.equal(verifyMetaWebhookToken('wrong-token', 'test-token'), false);
  assert.equal(verifyMetaWebhookToken('test-token', ''), false);
  assert.equal(normalizeMetaStatus('delivered'), 'delivered');
  assert.equal(normalizeMetaStatus('read'), 'unknown');
});
