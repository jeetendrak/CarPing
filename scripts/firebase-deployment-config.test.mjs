import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Firebase CLI production config maps rules and indexes to the runtime named database', () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
  assert.deepEqual(config.firestore, [{
    database: 'ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b',
    rules: 'firestore.rules',
    indexes: 'firestore.indexes.json',
  }]);
});

test('Firebase CLI staging config retains the default database mapping', () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'firebase.staging.json'), 'utf8'));
  assert.deepEqual(config.firestore, [{
    database: '(default)',
    rules: 'firestore.rules',
    indexes: 'firestore.indexes.json',
  }]);
});

test('Firebase project aliases have no production default and name staging explicitly', () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, '.firebaserc'), 'utf8'));
  assert.deepEqual(config.projects, { staging: 'carping-staging' });
  assert.equal(Object.hasOwn(config, 'default'), false);
});

test('Render production requires Redis while staging keeps explicit local limits until KV is enabled', () => {
  const production = readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
  const staging = readFileSync(path.join(ROOT, 'render.staging.yaml'), 'utf8');
  assert.match(production, /- key: CARPING_ENV\s+value: production/);
  assert.match(staging, /- key: CARPING_ENV\s+value: staging/);
  assert.match(production, /- key: CARPING_RATE_LIMIT_STORE\s+value: redis/);
  assert.match(production, /- key: REDIS_URL\s+sync: false/);
  assert.match(staging, /- key: CARPING_RATE_LIMIT_STORE\s+value: local/);
});

test('emulator configuration remains separate and loopback-only', () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'firebase.emulator.json'), 'utf8'));
  assert.equal(config.firestore.rules, 'firestore.rules');
  assert.equal(config.firestore.indexes, undefined);
  assert.equal(config.emulators.firestore.host, '127.0.0.1');
  assert.equal(config.emulators.auth.host, '127.0.0.1');
});
