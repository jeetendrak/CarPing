import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MessageValidationError,
  validateCreateMessageInput,
  normalizeIdempotencyKey,
} from './messageValidation.ts';

test('valid message is normalized using current sanitation conventions', () => {
  assert.deepEqual(validateCreateMessageInput({ message: '  <Please move>  ' }), {
    text: 'Please move',
  });
});

test('empty and whitespace-only messages are rejected', () => {
  for (const message of ['', '   ', '<>']) {
    assert.throws(
      () => validateCreateMessageInput({ message }),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_MESSAGE_BODY'
    );
  }
});

test('exactly 1,000 normalized characters are accepted and oversized text is rejected', () => {
  assert.equal(validateCreateMessageInput({ message: 'x'.repeat(1000) }).text.length, 1000);
  assert.throws(
    () => validateCreateMessageInput({ message: 'x'.repeat(1001) }),
    (error: unknown) => error instanceof MessageValidationError &&
      error.code === 'INVALID_MESSAGE_BODY'
  );
  // Removed angle brackets do not count toward normalized length.
  assert.equal(validateCreateMessageInput({ message: `<${'x'.repeat(1000)}>` }).text.length, 1000);
});

test('missing idempotency key is accepted during compatibility', () => {
  assert.deepEqual(validateCreateMessageInput({ message: 'Hello' }), { text: 'Hello' });
});

test('32–128 hexadecimal character keys are accepted and normalized', () => {
  assert.equal(
    validateCreateMessageInput({ message: 'Hello', idempotencyKey: 'A'.repeat(32) }).idempotencyKey,
    'a'.repeat(32)
  );
  assert.equal(
    validateCreateMessageInput({ message: 'Hello', idempotencyKey: 'f'.repeat(128) }).idempotencyKey,
    'f'.repeat(128)
  );
});

test('malformed, short, and long idempotency keys are rejected', () => {
  for (const idempotencyKey of ['a'.repeat(31), 'g'.repeat(32), 'f'.repeat(129), '']) {
    assert.throws(
      () => validateCreateMessageInput({ message: 'Hello', idempotencyKey }),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_IDEMPOTENCY_KEY'
    );
  }
});

test('required idempotency keys are validated and normalized', () => {
  assert.equal(normalizeIdempotencyKey('A'.repeat(64)), 'a'.repeat(64));
  for (const idempotencyKey of [undefined, null, '', 'z'.repeat(64), 'a'.repeat(31)]) {
    assert.throws(
      () => normalizeIdempotencyKey(idempotencyKey),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_IDEMPOTENCY_KEY',
    );
  }
});

test('body must be a plain object with only supported fields', () => {
  for (const input of [null, [], 'hello', new Date(), { message: 'hi', extra: true }]) {
    assert.throws(
      () => validateCreateMessageInput(input),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_MESSAGE_BODY'
    );
  }
});

test('identity, channel, timestamp, delivery, provider, and dedupe spoofing fields are rejected', () => {
  const forbiddenFields = [
    'senderType',
    'senderId',
    'ownerId',
    'channel',
    'createdAt',
    'schemaVersion',
    'deliveryStatus',
    'provider',
    'providerMessageId',
    'deliveryState',
    'dedupeKey',
    'privateMetadata',
  ];

  for (const field of forbiddenFields) {
    assert.throws(
      () => validateCreateMessageInput({ message: 'Hello', [field]: 'spoofed' }),
      (error: unknown) => error instanceof MessageValidationError &&
        error.code === 'INVALID_MESSAGE_BODY',
      `${field} should not be accepted from request input`
    );
  }
});
