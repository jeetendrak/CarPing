import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ActivationPinPepperConfigurationError,
  createActivationPinCredentialHash,
  hasActivationPinAttemptsRemaining,
  hashActivationPin,
  isActivationCredentialPending,
  LEGACY_ACTIVATION_PIN_PEPPER,
  verifyActivationPinHash,
} from './securityService.ts';

const originalPepper = process.env.CARPING_PIN_PEPPER;
const testPepper = 'test-only-carping-pin-pepper-32-bytes-minimum';

afterEach(() => {
  if (originalPepper === undefined) {
    delete process.env.CARPING_PIN_PEPPER;
  } else {
    process.env.CARPING_PIN_PEPPER = originalPepper;
  }
});

test('credentials without a hash version verify with the legacy pepper', () => {
  delete process.env.CARPING_PIN_PEPPER;
  const hash = hashActivationPin('ABCD2345EFGH', 'test-salt', 1);

  assert.equal(LEGACY_ACTIVATION_PIN_PEPPER, 'carping-default-dev-pepper-change-in-production-32b');
  assert.equal(verifyActivationPinHash('ABCD-2345-EFGH', 'test-salt', hash), true);
});

test('explicit version 1 credentials verify with the legacy pepper', () => {
  process.env.CARPING_PIN_PEPPER = testPepper;
  const hash = hashActivationPin('ABCD2345EFGH', 'test-salt', 1);

  assert.equal(verifyActivationPinHash('ABCD2345EFGH', 'test-salt', hash, 1), true);
});

test('new credentials use version 2 and the configured pepper when available', () => {
  process.env.CARPING_PIN_PEPPER = testPepper;

  const credential = createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt');

  assert.equal(credential.pinHashVersion, 2);
  assert.equal(
    verifyActivationPinHash('ABCD2345EFGH', 'test-salt', credential.activationPinHash, 2),
    true
  );
});

test('version 2 verification fails with a different configured pepper', () => {
  process.env.CARPING_PIN_PEPPER = testPepper;
  const hash = hashActivationPin('ABCD2345EFGH', 'test-salt', 2);
  process.env.CARPING_PIN_PEPPER = 'different-test-only-pepper-value-with-at-least-32-bytes';

  assert.equal(verifyActivationPinHash('ABCD2345EFGH', 'test-salt', hash, 2), false);
});

test('version 2 verification fails closed when the configured pepper is missing', () => {
  delete process.env.CARPING_PIN_PEPPER;

  assert.throws(
    () => verifyActivationPinHash('ABCD2345EFGH', 'test-salt', '0'.repeat(64), 2),
    ActivationPinPepperConfigurationError
  );
});

test('a version 1 hash does not verify as version 2', () => {
  process.env.CARPING_PIN_PEPPER = testPepper;
  const version1Hash = hashActivationPin('ABCD2345EFGH', 'test-salt', 1);

  assert.equal(verifyActivationPinHash('ABCD2345EFGH', 'test-salt', version1Hash, 2), false);
});

test('new credentials use version 1 only while the configured pepper is absent', () => {
  delete process.env.CARPING_PIN_PEPPER;

  const credential = createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt');

  assert.equal(credential.pinHashVersion, 1);
  assert.equal(
    verifyActivationPinHash('ABCD2345EFGH', 'test-salt', credential.activationPinHash, 1),
    true
  );
});

test('short configured peppers are rejected instead of silently falling back', () => {
  process.env.CARPING_PIN_PEPPER = 'too-short';

  assert.throws(
    () => createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt'),
    ActivationPinPepperConfigurationError
  );
});

test('activation lockout and pending-only single-use checks retain their thresholds', () => {
  assert.equal(hasActivationPinAttemptsRemaining(4), true);
  assert.equal(hasActivationPinAttemptsRemaining(5), false);
  assert.equal(isActivationCredentialPending('pending'), true);
  assert.equal(isActivationCredentialPending('used'), false);
});
