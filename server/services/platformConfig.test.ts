import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_FEATURE_FLAGS,
  FeatureFlagsUnavailableError,
  loadFeatureFlags,
} from './platformConfig.ts';

test('feature configuration preserves enabled and disabled stored flags', async () => {
  const enabled = await loadFeatureFlags(async () => ({ flags: { anonymousChat: true } }));
  assert.equal(enabled.anonymousChat, true);
  const disabled = await loadFeatureFlags(async () => ({ flags: { anonymousChat: false } }));
  assert.equal(disabled.anonymousChat, false);
});

test('a missing feature configuration document uses first-time defaults', async () => {
  const flags = await loadFeatureFlags(async () => null);
  assert.deepEqual(flags, DEFAULT_FEATURE_FLAGS);
});

test('Firestore outage and permission errors fail closed instead of using defaults', async () => {
  for (const message of ['Firestore unavailable', 'permission denied']) {
    await assert.rejects(
      loadFeatureFlags(async () => { throw new Error(message); }),
      FeatureFlagsUnavailableError
    );
  }
});
