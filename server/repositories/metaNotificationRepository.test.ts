import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  metaNotificationCallbackEventId,
  metaNotificationProviderMapId,
} from './metaNotificationRepository.ts';

test('Meta repository IDs retain the existing generic Meta Firestore contract', () => {
  const providerId = 'wamid.test-message-id';
  const identity = `${providerId}:delivered:1764590400`;
  const hash = (input: string) => crypto.createHash('sha256').update(input).digest('hex');
  assert.equal(metaNotificationProviderMapId(providerId), hash(`meta:${providerId}`));
  assert.equal(metaNotificationCallbackEventId(identity), hash(`meta:${identity}`));
});
