import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFirestoreRulesEmulatorHost } from './firestoreRulesEmulatorGuard.ts';

test('Firestore rules test host accepts IPv4 loopback', () => {
  assert.deepEqual(parseFirestoreRulesEmulatorHost('127.0.0.1:18080'), {
    host: '127.0.0.1',
    port: 18080,
  });
});

test('Firestore rules test host accepts localhost and IPv6 loopback', () => {
  assert.deepEqual(parseFirestoreRulesEmulatorHost('localhost:8080'), {
    host: 'localhost',
    port: 8080,
  });
  assert.deepEqual(parseFirestoreRulesEmulatorHost('[::1]:8080'), {
    host: '::1',
    port: 8080,
  });
});

test('Firestore rules test host requires an emulator address', () => {
  assert.throws(() => parseFirestoreRulesEmulatorHost(undefined), /must point to the local Firestore emulator/);
  assert.throws(() => parseFirestoreRulesEmulatorHost('   '), /must point to the local Firestore emulator/);
});

test('Firestore rules test host rejects remote IPs, hostnames, and non-loopback addresses', () => {
  for (const address of [
    '8.8.8.8:8080',
    'firestore.googleapis.com:8080',
    '192.168.1.10:8080',
    '127.0.0.2:8080',
    '[::ffff:127.0.0.1]:8080',
  ]) {
    assert.throws(() => parseFirestoreRulesEmulatorHost(address), /must use loopback/);
  }
});

test('Firestore rules test host rejects invalid ports', () => {
  assert.throws(() => parseFirestoreRulesEmulatorHost('127.0.0.1:0'), /valid port/);
  assert.throws(() => parseFirestoreRulesEmulatorHost('127.0.0.1:65536'), /valid port/);
});
