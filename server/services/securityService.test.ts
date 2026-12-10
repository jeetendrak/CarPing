import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ActivationPinPepperConfigurationError,
  createActivationPinCredentialHash,
  getActivationPinHashVersion,
  hashActivationPin,
  validateActivationPinPepperConfiguration,
  verifyActivationPinHash,
} from './securityService.ts';

const VALID_TEST_PEPPER = 'unit-test-only-pepper-with-at-least-32-bytes';

test('production PIN pepper validation requires a valid configured secret', () => {
  assert.throws(
    () => validateActivationPinPepperConfiguration({ NODE_ENV: 'production' }),
    ActivationPinPepperConfigurationError
  );
  assert.throws(
    () => validateActivationPinPepperConfiguration({
      NODE_ENV: 'production',
      CARPING_PIN_PEPPER: 'too-short',
    }),
    ActivationPinPepperConfigurationError
  );
  assert.doesNotThrow(() => validateActivationPinPepperConfiguration({
    NODE_ENV: 'production',
    CARPING_PIN_PEPPER: VALID_TEST_PEPPER,
  }));
  assert.equal(getActivationPinHashVersion({
    NODE_ENV: 'production',
    CARPING_PIN_PEPPER: VALID_TEST_PEPPER,
  }), 2);
});

test('local development and emulator mode retains legacy PIN compatibility', () => {
  for (const NODE_ENV of ['development', 'test']) {
    assert.doesNotThrow(() => validateActivationPinPepperConfiguration({ NODE_ENV }));
    assert.equal(getActivationPinHashVersion({ NODE_ENV }), 1);
  }
});

test('new credential hashes use v2 when a configured pepper is available', () => {
  const previousEnv = process.env.CARPING_PIN_PEPPER;
  process.env.CARPING_PIN_PEPPER = VALID_TEST_PEPPER;
  try {
    const credential = createActivationPinCredentialHash('ABCD1234EFGH', 'test-salt');
    assert.equal(credential.pinHashVersion, 2);
    assert.equal(
      verifyActivationPinHash('ABCD1234EFGH', 'test-salt', credential.activationPinHash, 2),
      true
    );
  } finally {
    if (previousEnv === undefined) delete process.env.CARPING_PIN_PEPPER;
    else process.env.CARPING_PIN_PEPPER = previousEnv;
  }
});

test('production refuses to generate new legacy v1 PIN hashes', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousPepper = process.env.CARPING_PIN_PEPPER;
  process.env.NODE_ENV = 'production';
  process.env.CARPING_PIN_PEPPER = VALID_TEST_PEPPER;
  try {
    assert.throws(
      () => hashActivationPin('ABCD1234EFGH', 'test-salt', 1),
      /verification-only in production/
    );
    assert.equal(getActivationPinHashVersion(), 2);
    assert.equal(createActivationPinCredentialHash('ABCD1234EFGH', 'test-salt').pinHashVersion, 2);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousPepper === undefined) delete process.env.CARPING_PIN_PEPPER;
    else process.env.CARPING_PIN_PEPPER = previousPepper;
  }
});

test('legacy v1 credentials remain verifiable and are not rewritten', () => {
  const existingHash = hashActivationPin('ABCD1234EFGH', 'existing-salt', 1);
  assert.equal(
    verifyActivationPinHash('ABCD1234EFGH', 'existing-salt', existingHash, 1),
    true
  );
  assert.equal(
    verifyActivationPinHash('ABCD1234EFGX', 'existing-salt', existingHash, 1),
    false
  );
});
