/** Generate a request-only idempotency key; callers must not persist or log it. */
export function createMessageIdempotencyKey(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure message retry keys are unavailable in this browser.');
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
