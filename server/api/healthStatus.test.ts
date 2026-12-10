import assert from 'node:assert/strict';
import test from 'node:test';
import { getHealthHttpStatus } from './healthStatus.ts';

test('health endpoint is successful when Firestore is connected', () => {
  assert.equal(getHealthHttpStatus({ firestoreConnected: true }), 200);
});

test('health endpoint is unavailable when Firestore is disconnected', () => {
  assert.equal(getHealthHttpStatus({ firestoreConnected: false }), 503);
});
