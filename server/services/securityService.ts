import crypto from 'node:crypto';

const DEFAULT_DEV_PEPPER = 'carping-default-dev-pepper-change-in-production-32b';
const PIN_PEPPER = process.env.CARPING_PIN_PEPPER || DEFAULT_DEV_PEPPER;

export function isUsingDefaultPinPepper(): boolean {
  return !process.env.CARPING_PIN_PEPPER || PIN_PEPPER === DEFAULT_DEV_PEPPER;
}

// 32 unambiguous uppercase alphanumeric characters (excludes O, 0, I, 1)
const PIN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateId(prefix: string): string {
  const rand = crypto.randomBytes(8).toString('hex');
  return `${prefix}_${rand}`;
}

export function generateSecureToken(byteLength = 24): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateActivationPin(): { rawPin: string; formattedPin: string } {
  const bytes = crypto.randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += PIN_ALPHABET[bytes[i] % PIN_ALPHABET.length];
  }
  const formattedPin = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  return { rawPin: chars, formattedPin };
}

export function normalizePin(pinInput: string): string {
  return pinInput.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function hashActivationPin(pin: string, salt: string): string {
  const normalized = normalizePin(pin);
  return crypto
    .createHmac('sha256', PIN_PEPPER)
    .update(`${salt}:${normalized}`)
    .digest('hex');
}

export function verifyActivationPinHash(pin: string, salt: string, expectedHash: string): boolean {
  const actualHash = hashActivationPin(pin, salt);
  const a = Buffer.from(actualHash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// In-memory rate limiter for anonymous endpoints & failed PIN bursts
const rateWindows = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = rateWindows.get(key);
  if (!entry || entry.resetAt <= now) {
    rateWindows.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= maxRequests) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function sanitizeText(input: unknown, maxLength: number): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}
