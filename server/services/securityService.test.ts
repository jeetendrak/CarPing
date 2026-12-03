import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ActivationPinPepperConfigurationError,
  createRateLimiter,
  createActivationPinCredentialHash,
  hasActivationPinAttemptsRemaining,
  hashActivationPin,
  isActivationCredentialPending,
  LEGACY_ACTIVATION_PIN_PEPPER,
  getActivationPinHashVersion,
  validateActivationPinPepperConfiguration,
  verifyActivationPinHash,
} from './securityService.ts';

const originalPepper = process.env.CARPING_PIN_PEPPER;
const originalNodeEnv = process.env.NODE_ENV;
const originalCarpingEnv = process.env.CARPING_ENV;
const testPepper = 'test-only-carping-pin-pepper-32-bytes-minimum';

afterEach(() => {
  if (originalPepper === undefined) {
    delete process.env.CARPING_PIN_PEPPER;
  } else {
    process.env.CARPING_PIN_PEPPER = originalPepper;
  }
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnv;
  }
  if (originalCarpingEnv === undefined) {
    delete process.env.CARPING_ENV;
  } else {
    process.env.CARPING_ENV = originalCarpingEnv;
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

test('development can still verify and create legacy version 1 credentials without a pepper', () => {
  process.env.NODE_ENV = 'test';
  delete process.env.CARPING_PIN_PEPPER;

  const credential = createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt');

  assert.equal(credential.pinHashVersion, 1);
  assert.equal(
    verifyActivationPinHash('ABCD2345EFGH', 'test-salt', credential.activationPinHash, 1),
    true
  );
});

test('production fails closed when the PIN pepper is missing or weak', () => {
  process.env.NODE_ENV = 'production';
  delete process.env.CARPING_PIN_PEPPER;
  assert.throws(() => validateActivationPinPepperConfiguration(), ActivationPinPepperConfigurationError);
  assert.throws(() => getActivationPinHashVersion(), ActivationPinPepperConfigurationError);
  assert.throws(() => createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt'), ActivationPinPepperConfigurationError);

  process.env.CARPING_PIN_PEPPER = 'too-short';
  assert.throws(() => validateActivationPinPepperConfiguration(), ActivationPinPepperConfigurationError);

  process.env.NODE_ENV = 'test';
  process.env.CARPING_ENV = 'production';
  delete process.env.CARPING_PIN_PEPPER;
  assert.throws(() => validateActivationPinPepperConfiguration(), ActivationPinPepperConfigurationError);
});

test('production accepts a strong configured pepper and creates version 2 hashes', () => {
  process.env.NODE_ENV = 'production';
  process.env.CARPING_PIN_PEPPER = testPepper;
  validateActivationPinPepperConfiguration();
  assert.equal(getActivationPinHashVersion(), 2);
  assert.equal(createActivationPinCredentialHash('ABCD2345EFGH', 'test-salt').pinHashVersion, 2);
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

test('rate limiter expires entries and fails closed on invalid parameters', () => {
  let now = 1_000;
  const limiter = createRateLimiter({ maxEntries: 3, now: () => now });
  assert.equal(limiter.check('capability-a', 1, 1_000).allowed, true);
  assert.equal(limiter.check('capability-a', 1, 1_000).allowed, false);
  now += 1_001;
  assert.equal(limiter.check('capability-a', 1, 1_000).allowed, true);
  assert.equal(limiter.check('', 1, 1_000).allowed, false);
  assert.equal(limiter.check('key', 0, 1_000).allowed, false);
});

test('rate limiter caps attacker-controlled key cardinality', () => {
  let now = 1_000;
  const limiter = createRateLimiter({ maxEntries: 2, now: () => now });
  limiter.check('attacker-key-1', 10, 10_000);
  limiter.check('attacker-key-2', 10, 10_000);
  assert.equal(limiter.check('attacker-key-3', 10, 10_000).allowed, false);
  assert.equal(limiter.size, 2);
  now += 10_001;
  assert.equal(limiter.check('attacker-key-3', 10, 10_000).allowed, true);
  assert.equal(limiter.size, 1);
});

test('concurrent rate checks enforce one process-local window atomically', async () => {
  const limiter = createRateLimiter({ now: () => 1_000 });
  const results = await Promise.all(Array.from({ length: 100 }, async () =>
    limiter.check('same-client', 10, 10_000)));
  assert.equal(results.filter((result) => result.allowed).length, 10);
});

test('separate limiter instances are independent and require shared edge enforcement', () => {
  const firstInstance = createRateLimiter({ now: () => 1_000 });
  const secondInstance = createRateLimiter({ now: () => 1_000 });
  for (let index = 0; index < 10; index += 1) {
    assert.equal(firstInstance.check('client', 10, 10_000).allowed, true);
  }
  assert.equal(firstInstance.check('client', 10, 10_000).allowed, false);
  assert.equal(secondInstance.check('client', 10, 10_000).allowed, true);
});
