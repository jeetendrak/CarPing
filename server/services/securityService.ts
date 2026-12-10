import crypto from 'node:crypto';

export const LEGACY_ACTIVATION_PIN_PEPPER =
  'carping-default-dev-pepper-change-in-production-32b';

export type ActivationPinHashVersion = 1 | 2;

export class ActivationPinPepperConfigurationError extends Error {
  constructor() {
    super('CARPING_PIN_PEPPER must be configured with a secret of at least 32 bytes.');
    this.name = 'ActivationPinPepperConfigurationError';
  }
}

function getConfiguredPinPepper(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pepper = env.CARPING_PIN_PEPPER;
  if (!pepper) return undefined;
  if (Buffer.byteLength(pepper, 'utf8') < 32) {
    throw new ActivationPinPepperConfigurationError();
  }
  return pepper;
}

export function validateActivationPinPepperConfiguration(
  env: NodeJS.ProcessEnv = process.env
): void {
  const pepper = getConfiguredPinPepper(env);
  if (env.NODE_ENV === 'production' && !pepper) {
    throw new ActivationPinPepperConfigurationError();
  }
}

export function isUsingDefaultPinPepper(): boolean {
  return !process.env.CARPING_PIN_PEPPER;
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

export function getActivationPinHashVersion(
  env: NodeJS.ProcessEnv = process.env
): ActivationPinHashVersion {
  validateActivationPinPepperConfiguration(env);
  return getConfiguredPinPepper(env) ? 2 : 1;
}

function getPinPepper(version: ActivationPinHashVersion): string {
  if (version === 1) return LEGACY_ACTIVATION_PIN_PEPPER;
  if (version === 2) {
    const pepper = getConfiguredPinPepper();
    if (!pepper) throw new ActivationPinPepperConfigurationError();
    return pepper;
  }
  throw new Error('Unsupported activation PIN hash version.');
}

export function hashActivationPin(
  pin: string,
  salt: string,
  version: ActivationPinHashVersion = getActivationPinHashVersion()
): string {
  if (process.env.NODE_ENV === 'production' && version === 1) {
    throw new Error('Legacy PIN hash version is verification-only in production.');
  }
  return hashActivationPinVersion(pin, salt, version);
}

function hashActivationPinVersion(
  pin: string,
  salt: string,
  version: ActivationPinHashVersion
): string {
  const normalized = normalizePin(pin);
  return crypto
    .createHmac('sha256', getPinPepper(version))
    .update(`${salt}:${normalized}`)
    .digest('hex');
}

export function createActivationPinCredentialHash(
  pin: string,
  salt: string
): { activationPinHash: string; pinHashVersion: ActivationPinHashVersion } {
  const pinHashVersion = getActivationPinHashVersion();
  return {
    activationPinHash: hashActivationPin(pin, salt, pinHashVersion),
    pinHashVersion,
  };
}

export function verifyActivationPinHash(
  pin: string,
  salt: string,
  expectedHash: string,
  version: ActivationPinHashVersion = 1
): boolean {
  const actualHash = hashActivationPinVersion(pin, salt, version);
  const a = Buffer.from(actualHash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hasActivationPinAttemptsRemaining(failedAttempts: unknown): boolean {
  return !(Number(failedAttempts || 0) >= 5);
}

export function isActivationCredentialPending(status: unknown): boolean {
  return status === 'pending';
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
