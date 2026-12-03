import crypto from 'node:crypto';

/** Compatibility key for verifying records created before mandatory pepper config. */
export const LEGACY_ACTIVATION_PIN_PEPPER =
  'carping-default-dev-pepper-change-in-production-32b';

export type ActivationPinHashVersion = 1 | 2;

export class ActivationPinPepperConfigurationError extends Error {
  constructor() {
    super('CARPING_PIN_PEPPER must be configured with a secret of at least 32 bytes.');
    this.name = 'ActivationPinPepperConfigurationError';
  }
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.CARPING_ENV === 'production';
}

function getConfiguredPinPepper(): string | undefined {
  const pepper = process.env.CARPING_PIN_PEPPER;
  if (!pepper) return undefined;
  if (Buffer.byteLength(pepper, 'utf8') < 32) {
    throw new ActivationPinPepperConfigurationError();
  }
  return pepper;
}

export function validateActivationPinPepperConfiguration(): void {
  const configured = getConfiguredPinPepper();
  if (isProductionRuntime() && !configured) {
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

export function getActivationPinHashVersion(): ActivationPinHashVersion {
  if (getConfiguredPinPepper()) return 2;
  if (isProductionRuntime()) {
    throw new ActivationPinPepperConfigurationError();
  }
  return 1;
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
  const actualHash = hashActivationPin(pin, salt, version);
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

export interface RateLimiterOptions {
  maxEntries?: number;
  now?: () => number;
}

/**
 * Bounded, per-process fixed-window limiter. Keys are hashed before storage so
 * capabilities and other caller identities are never retained in the map.
 * This is deliberately not described as cross-instance protection.
 */
export function createRateLimiter(options: RateLimiterOptions = {}) {
  const maxEntries = options.maxEntries ?? 20_000;
  const now = options.now ?? Date.now;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError('Rate limiter capacity must be a positive integer.');
  }
  const windows = new Map<string, { count: number; resetAt: number }>();
  let calls = 0;

  return {
    check(key: string, maxRequests: number, windowMs: number) {
      if (
        typeof key !== 'string' || key.length < 1 || key.length > 512 ||
        !Number.isInteger(maxRequests) || maxRequests < 1 ||
        !Number.isFinite(windowMs) || windowMs < 1
      ) {
        return { allowed: false, retryAfterSec: 60 };
      }

      const currentTime = now();
      calls += 1;
      // Bound cleanup work on hot paths while ensuring expired keys are
      // eventually removed even when their callers never return.
      if (calls % 64 === 0) {
        for (const [storedKey, entry] of windows) {
          if (entry.resetAt <= currentTime) windows.delete(storedKey);
        }
      }

      const storedKey = sha256Hex(key);
      const entry = windows.get(storedKey);
      if (entry && entry.resetAt > currentTime) {
        if (entry.count >= maxRequests) {
          return {
            allowed: false,
            retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000)),
          };
        }
        entry.count += 1;
        return { allowed: true, retryAfterSec: 0 };
      }

      if (entry) windows.delete(storedKey);
      if (windows.size >= maxEntries) {
        for (const [candidateKey, candidate] of windows) {
          if (candidate.resetAt <= currentTime) windows.delete(candidateKey);
        }
        // Preserve active callers' counters. When the bounded store is full,
        // reject unseen keys instead of evicting live windows and bypassing limits.
        if (windows.size >= maxEntries) {
          return { allowed: false, retryAfterSec: 60 };
        }
      }
      windows.set(storedKey, { count: 1, resetAt: currentTime + windowMs });
      return { allowed: true, retryAfterSec: 0 };
    },
    get size() {
      return windows.size;
    },
  };
}

export function sanitizeText(input: unknown, maxLength: number): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}
