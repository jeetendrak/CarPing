import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const envKeys = [
  'CARPING_ENV',
  'NODE_ENV',
  'FIREBASE_SERVICE_ACCOUNT_KEY',
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
] as const;
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

process.env.CARPING_ENV = 'staging';
process.env.NODE_ENV = 'test';
delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
globalThis.fetch = async () => {
  throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY=must-not-be-returned');
};

after(() => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const { checkSingleDatabaseHealth } = await import('./firebaseConfig.ts');

test('public Firebase health failure does not expose provider error details', async () => {
  const health = await checkSingleDatabaseHealth();
  assert.equal(health.firestoreConnected, false);
  assert.equal(health.firestoreError, 'Firestore connectivity check failed.');
  assert.equal(JSON.stringify(health).includes('must-not-be-returned'), false);
});
