import crypto from 'node:crypto';

export type MetaDeliveryStatus = 'accepted' | 'sent' | 'delivered' | 'read' | 'failed' | 'unknown';

export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  signature: unknown,
  appSecret: string
): boolean {
  if (!appSecret || typeof signature !== 'string' || !signature.startsWith('sha256=')) {
    return false;
  }
  const suppliedHex = signature.slice('sha256='.length);
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  const supplied = Buffer.from(suppliedHex, 'hex');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

export function verifyMetaWebhookToken(supplied: unknown, expected: string): boolean {
  if (typeof supplied !== 'string' || !expected) return false;
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

export function normalizeMetaStatus(status: unknown): MetaDeliveryStatus {
  if (
    status === 'accepted' ||
    status === 'sent' ||
    status === 'delivered' ||
    status === 'read' ||
    status === 'failed'
  ) {
    return status;
  }
  return 'unknown';
}

export function hasMetaInboundMessages(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const messages = (value as Record<string, unknown>).messages;
  return Array.isArray(messages) && messages.length > 0;
}

export function sanitizeMetaText(input: unknown, maxLength: number): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[<>]/g, '').trim().slice(0, maxLength);
}
