import { sanitizeText } from './securityService.ts';

export interface CreateMessageInput {
  text: string;
  /** Normalized hexadecimal key; omitted for compatibility with older clients. */
  idempotencyKey?: string;
}

export type MessageValidationErrorCode = 'INVALID_MESSAGE_BODY' | 'INVALID_IDEMPOTENCY_KEY';

export class MessageValidationError extends Error {
  constructor(readonly code: MessageValidationErrorCode) {
    super(code);
    this.name = 'MessageValidationError';
  }
}

const ALLOWED_FIELDS = new Set(['message', 'idempotencyKey']);
const IDEMPOTENCY_KEY_PATTERN = /^[a-fA-F0-9]{32,128}$/;

export function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new MessageValidationError('INVALID_IDEMPOTENCY_KEY');
  }
  return value.toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Validates the existing visitor request field (`message`) and returns canonical
 * normalized `text`. Unknown fields are rejected so identity/provider metadata
 * cannot be smuggled through this contract.
 */
export function validateCreateMessageInput(input: unknown): CreateMessageInput {
  if (!isPlainObject(input) || Object.keys(input).some((key) => !ALLOWED_FIELDS.has(key))) {
    throw new MessageValidationError('INVALID_MESSAGE_BODY');
  }

  const rawMessage = input.message;
  if (typeof rawMessage !== 'string') {
    throw new MessageValidationError('INVALID_MESSAGE_BODY');
  }

  // Match sanitizeText's existing character removal and trim behavior, but do
  // not use its truncation: oversized input must be rejected, not shortened.
  const text = sanitizeText(rawMessage, Number.MAX_SAFE_INTEGER);
  if (!text || text.length > 1000) {
    throw new MessageValidationError('INVALID_MESSAGE_BODY');
  }

  const rawKey = input.idempotencyKey;
  if (rawKey === undefined) return { text };
  return { text, idempotencyKey: normalizeIdempotencyKey(rawKey) };
}
