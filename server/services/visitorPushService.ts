import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { sha256Hex } from './securityService.ts';

const MAX_REQUEST_BYTES = 8 * 1024;
const MAX_ENDPOINT_LENGTH = 2048;
const SUBSCRIPTION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type VisitorPushErrorCode =
  | 'UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'SUBSCRIPTION_CONFLICT';

export class VisitorPushServiceError extends Error {
  constructor(readonly code: VisitorPushErrorCode) {
    super(code);
    this.name = 'VisitorPushServiceError';
  }
}

export interface NormalizedPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}

export interface EncryptedPushSubscription {
  algorithm: 'aes-256-gcm';
  keyVersion: number;
  iv: string;
  ciphertext: string;
  authTag: string;
}

export interface VisitorPushEncryptionContext {
  keys: ReadonlyMap<number, Buffer>;
  currentVersion: number;
}

export type PublicVisitorPushConfiguration =
  | { enabled: false }
  | { enabled: true; publicKey: string };

export interface VisitorPushDeliveryConfiguration {
  vapidDetails: { subject: string; publicKey: string; privateKey: string };
  encryptionKeys: ReadonlyMap<number, Buffer>;
  currentEncryptionKeyVersion: number;
}

export interface VisitorPushRepositoryPort {
  register(input: {
    subscriptionHash: string;
    subscriptionFingerprint: string;
    encryptedSubscription: EncryptedPushSubscription;
    conversationId: string;
    visitorTokenHash: string;
    now: Date;
    expiresAt: Date;
  }): Promise<void>;
  getBindingStatus(input: {
    subscriptionHash: string;
    bindingHash: string;
    now: Date;
  }): Promise<boolean>;
  revokeConversationBinding(input: {
    subscriptionHash: string;
    bindingHash: string;
    now: Date;
  }): Promise<void>;
  revokeSubscription(input: {
    subscriptionHash: string;
    bindingHash: string;
    conversationId: string;
    visitorTokenHash: string;
    now: Date;
  }): Promise<void>;
}

interface VisitorPushConfiguration {
  publicKey: string;
  privateKey: string;
  subject: string;
  encryptionKeys: ReadonlyMap<number, Buffer>;
  currentEncryptionKeyVersion: number;
}

interface ParsedEncryptionKeyRing {
  keys: Map<number, Buffer>;
  currentVersion: number;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

function parseEncryptionKeyRing(
  environment: NodeJS.ProcessEnv | Record<string, string | undefined>,
): ParsedEncryptionKeyRing | null {
  const keyRingText = environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEYRING;
  if (!keyRingText) {
    const legacyKey = decodeBase64Url(environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY || '');
    return legacyKey?.length === 32
      ? { keys: new Map([[1, legacyKey]]), currentVersion: 1 }
      : null;
  }
  if (keyRingText.length > 4096) return null;

  try {
    const value: unknown = JSON.parse(keyRingText);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length < 1 || entries.length > 8) return null;
    const keys = new Map<number, Buffer>();
    for (const [rawVersion, rawKey] of entries) {
      if (!/^[1-9][0-9]{0,5}$/.test(rawVersion) || typeof rawKey !== 'string') return null;
      const key = decodeBase64Url(rawKey);
      if (!key || key.length !== 32) return null;
      keys.set(Number(rawVersion), key);
    }
    const rawCurrentVersion = environment.WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION || '';
    if (!/^[1-9][0-9]{0,5}$/.test(rawCurrentVersion)) return null;
    const currentVersion = Number(rawCurrentVersion);
    if (!keys.has(currentVersion)) return null;
    return { keys, currentVersion };
  } catch {
    return null;
  }
}

function parseConfiguration(
  environment: NodeJS.ProcessEnv | Record<string, string | undefined>,
): VisitorPushConfiguration | null {
  if (environment.VISITOR_PUSH_ENABLED !== 'true') return null;
  const publicKey = environment.WEB_PUSH_VAPID_PUBLIC_KEY || '';
  const privateKey = environment.WEB_PUSH_VAPID_PRIVATE_KEY || '';
  const subject = environment.WEB_PUSH_VAPID_SUBJECT || '';
  const encryptionKeyRing = parseEncryptionKeyRing(environment);
  const publicBytes = decodeBase64Url(publicKey);
  const privateBytes = decodeBase64Url(privateKey);
  if (
    !publicBytes || publicBytes.length !== 65 || publicBytes[0] !== 4 ||
    !privateBytes || privateBytes.length !== 32 ||
    !encryptionKeyRing
  ) return null;

  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(privateBytes);
    if (!crypto.timingSafeEqual(ecdh.getPublicKey(), publicBytes)) return null;
  } catch {
    return null;
  }

  const validMailSubject = /^mailto:[^\s@]+@[^\s@]+$/.test(subject);
  let validHttpsSubject = false;
  try {
    const parsed = new URL(subject);
    validHttpsSubject = parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
      parsed.pathname === '/' && !parsed.search && !parsed.hash;
  } catch {
    validHttpsSubject = false;
  }
  if (!validMailSubject && !validHttpsSubject) return null;

  return {
    publicKey,
    privateKey,
    subject,
    encryptionKeys: encryptionKeyRing.keys,
    currentEncryptionKeyVersion: encryptionKeyRing.currentVersion,
  };
}

export function getPublicVisitorPushConfiguration(
  environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): PublicVisitorPushConfiguration {
  const configuration = parseConfiguration(environment);
  return configuration
    ? { enabled: true, publicKey: configuration.publicKey }
    : { enabled: false };
}

/** Server-only VAPID and encryption material for the private delivery worker. */
export function getVisitorPushDeliveryConfiguration(
  environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): VisitorPushDeliveryConfiguration | null {
  const configuration = parseConfiguration(environment);
  return configuration ? {
    vapidDetails: {
      subject: configuration.subject,
      publicKey: configuration.publicKey,
      privateKey: configuration.privateKey,
    },
    encryptionKeys: configuration.encryptionKeys,
    currentEncryptionKeyVersion: configuration.currentEncryptionKeyVersion,
  } : null;
}

/** Server-internal encryption material for short-lived restoration grants. */
export function getVisitorPushEncryptionContext(
  environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): VisitorPushEncryptionContext | null {
  const configuration = parseConfiguration(environment);
  return configuration
    ? {
      keys: configuration.encryptionKeys,
      currentVersion: configuration.currentEncryptionKeyVersion,
    }
    : null;
}

function invalidRequest(): never {
  throw new VisitorPushServiceError('INVALID_REQUEST');
}

function requireEndpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_ENDPOINT_LENGTH) {
    return invalidRequest();
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalidRequest();
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    parsed.protocol !== 'https:' ||
    !hostname ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.port && parsed.port !== '443' ||
    isIP(hostname) !== 0 ||
    !hostname.includes('.') ||
    hostname === 'localhost' ||
    /\.(localhost|local|lan|internal|home\.arpa|test|invalid)$/.test(hostname)
  ) return invalidRequest();
  return parsed.toString();
}

function decodeSubscriptionKey(value: unknown, expectedLength: number): string {
  if (typeof value !== 'string') return invalidRequest();
  const decoded = decodeBase64Url(value);
  if (!decoded || decoded.length !== expectedLength) return invalidRequest();
  return value;
}

export function normalizePushSubscription(input: unknown): NormalizedPushSubscription {
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return invalidRequest();
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_REQUEST_BYTES) {
    return invalidRequest();
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidRequest();
  const record = input as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['endpoint', 'expirationTime', 'keys'].includes(key))) {
    return invalidRequest();
  }
  if (
    record.expirationTime !== undefined &&
    record.expirationTime !== null &&
    (typeof record.expirationTime !== 'number' || !Number.isFinite(record.expirationTime) ||
      record.expirationTime < 0)
  ) return invalidRequest();
  if (!record.keys || typeof record.keys !== 'object' || Array.isArray(record.keys)) {
    return invalidRequest();
  }
  const keys = record.keys as Record<string, unknown>;
  if (Object.keys(keys).some((key) => !['p256dh', 'auth'].includes(key))) return invalidRequest();
  return {
    endpoint: requireEndpoint(record.endpoint),
    expirationTime: record.expirationTime === null || record.expirationTime === undefined
      ? null
      : record.expirationTime as number,
    keys: {
      p256dh: decodeSubscriptionKey(keys.p256dh, 65),
      auth: decodeSubscriptionKey(keys.auth, 16),
    },
  };
}

export function validateVisitorPushEndpoint(endpoint: unknown): string {
  return requireEndpoint(endpoint);
}

export function createVisitorPushSubscriptionHash(endpoint: string): string {
  return sha256Hex('carping:visitor-push:subscription:v1\0' + endpoint);
}

export function createVisitorPushSubscriptionFingerprint(
  subscription: Pick<NormalizedPushSubscription, 'endpoint' | 'keys'>,
): string {
  return sha256Hex(JSON.stringify([
    'carping:visitor-push:fingerprint:v1',
    subscription.endpoint,
    subscription.keys.p256dh,
    subscription.keys.auth,
  ]));
}

export function createVisitorPushBindingHash(
  conversationId: string,
  visitorTokenHash: string,
): string {
  return sha256Hex(
    'carping:visitor-push:binding:v1\0' + conversationId + '\0' + visitorTokenHash,
  );
}

function encryptionAdditionalData(subscriptionHash: string, keyVersion: number): Buffer {
  return Buffer.from(
    'carping:visitor-push:subscription:v1\0' + subscriptionHash + '\0' + keyVersion,
    'utf8',
  );
}

export function encryptPushSubscription(
  subscription: NormalizedPushSubscription,
  subscriptionHash: string,
  encryptionKey: Buffer,
  randomBytes: (size: number) => Buffer = crypto.randomBytes,
  keyVersion = 1,
): EncryptedPushSubscription {
  if (
    !/^[a-f0-9]{64}$/.test(subscriptionHash) || encryptionKey.length !== 32 ||
    !Number.isSafeInteger(keyVersion) || keyVersion < 1
  ) {
    return invalidRequest();
  }
  const iv = randomBytes(12);
  if (iv.length !== 12) return invalidRequest();
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  cipher.setAAD(encryptionAdditionalData(subscriptionHash, keyVersion));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(subscription), 'utf8'),
    cipher.final(),
  ]);
  return {
    algorithm: 'aes-256-gcm',
    keyVersion,
    iv: iv.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
    authTag: cipher.getAuthTag().toString('base64url'),
  };
}

export function decryptPushSubscription(
  encrypted: EncryptedPushSubscription,
  subscriptionHash: string,
  encryptionKeyRing: Buffer | ReadonlyMap<number, Buffer>,
): NormalizedPushSubscription {
  if (
    !encrypted || typeof encrypted !== 'object' ||
    encrypted.algorithm !== 'aes-256-gcm' ||
    !Number.isSafeInteger(encrypted.keyVersion) || encrypted.keyVersion < 1 ||
    !/^[a-f0-9]{64}$/.test(subscriptionHash)
  ) throw new VisitorPushServiceError('UNAVAILABLE');
  const encryptionKey = Buffer.isBuffer(encryptionKeyRing)
    ? (encrypted.keyVersion === 1 ? encryptionKeyRing : undefined)
    : encryptionKeyRing.get(encrypted.keyVersion);
  if (!encryptionKey || encryptionKey.length !== 32) {
    throw new VisitorPushServiceError('UNAVAILABLE');
  }
  try {
    const iv = decodeBase64Url(encrypted.iv);
    const ciphertext = decodeBase64Url(encrypted.ciphertext);
    const authTag = decodeBase64Url(encrypted.authTag);
    if (!iv || iv.length !== 12 || !ciphertext || !authTag || authTag.length !== 16) {
      throw new Error('Invalid encrypted subscription envelope.');
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      encryptionKey,
      iv,
    );
    decipher.setAAD(encryptionAdditionalData(subscriptionHash, encrypted.keyVersion));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
    return normalizePushSubscription(JSON.parse(plaintext));
  } catch {
    throw new VisitorPushServiceError('UNAVAILABLE');
  }
}

export function isVisitorPushSubscriptionActive(
  subscription: { status?: unknown; generation?: unknown; expiresAt?: unknown },
  binding: { status?: unknown; generation?: unknown; expiresAt?: unknown },
  now = Date.now(),
): boolean {
  const epoch = (value: unknown): number => {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object' && 'toMillis' in value &&
      typeof (value as { toMillis?: unknown }).toMillis === 'function') {
      return (value as { toMillis(): number }).toMillis();
    }
    return Number.NaN;
  };
  return subscription.status === 'active' &&
    binding.status === 'active' &&
    Number.isSafeInteger(subscription.generation) &&
    subscription.generation === binding.generation &&
    epoch(subscription.expiresAt) > now &&
    epoch(binding.expiresAt) > now;
}

export function createVisitorPushService(
  repository: VisitorPushRepositoryPort,
  environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date(),
) {
  return {
    getPublicConfiguration(): PublicVisitorPushConfiguration {
      return getPublicVisitorPushConfiguration(environment);
    },
    async register(input: {
      consent: unknown;
      subscription: unknown;
      conversationId: string;
      visitorTokenHash: string;
    }): Promise<{ enabled: true }> {
      const configuration = parseConfiguration(environment);
      if (!configuration) throw new VisitorPushServiceError('UNAVAILABLE');
      if (input.consent !== true) return invalidRequest();
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash)
      ) return invalidRequest();
      const subscription = normalizePushSubscription(input.subscription);
      const subscriptionHash = createVisitorPushSubscriptionHash(subscription.endpoint);
      const subscriptionFingerprint = createVisitorPushSubscriptionFingerprint(subscription);
      const timestamp = now();
      const encryptionKey = configuration.encryptionKeys.get(
        configuration.currentEncryptionKeyVersion,
      );
      if (!encryptionKey) throw new VisitorPushServiceError('UNAVAILABLE');
      await repository.register({
        subscriptionHash,
        subscriptionFingerprint,
        encryptedSubscription: encryptPushSubscription(
          subscription,
          subscriptionHash,
          encryptionKey,
          crypto.randomBytes,
          configuration.currentEncryptionKeyVersion,
        ),
        conversationId: input.conversationId,
        visitorTokenHash: input.visitorTokenHash,
        now: timestamp,
        expiresAt: new Date(timestamp.getTime() + SUBSCRIPTION_RETENTION_MS),
      });
      return { enabled: true };
    },
    async getBindingStatus(input: {
      endpoint: unknown;
      conversationId: string;
      visitorTokenHash: string;
    }): Promise<{ active: boolean }> {
      const endpoint = validateVisitorPushEndpoint(input.endpoint);
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash)
      ) return invalidRequest();
      return {
        active: await repository.getBindingStatus({
          subscriptionHash: createVisitorPushSubscriptionHash(endpoint),
          bindingHash: createVisitorPushBindingHash(
            input.conversationId,
            input.visitorTokenHash,
          ),
          now: now(),
        }),
      };
    },
    async revokeConversationBinding(input: {
      endpoint: unknown;
      conversationId: string;
      visitorTokenHash: string;
    }): Promise<{ revoked: true }> {
      const endpoint = validateVisitorPushEndpoint(input.endpoint);
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash)
      ) return invalidRequest();
      const subscriptionHash = createVisitorPushSubscriptionHash(endpoint);
      const bindingHash = createVisitorPushBindingHash(
        input.conversationId,
        input.visitorTokenHash,
      );
      await repository.revokeConversationBinding({
        subscriptionHash,
        bindingHash,
        now: now(),
      });
      return { revoked: true };
    },
    async revokeSubscription(input: {
      endpoint: unknown;
      conversationId: string;
      visitorTokenHash: string;
    }): Promise<{ revoked: true }> {
      const endpoint = validateVisitorPushEndpoint(input.endpoint);
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(input.conversationId) ||
        !/^[a-f0-9]{64}$/.test(input.visitorTokenHash)
      ) return invalidRequest();
      await repository.revokeSubscription({
        subscriptionHash: createVisitorPushSubscriptionHash(endpoint),
        bindingHash: createVisitorPushBindingHash(
          input.conversationId,
          input.visitorTokenHash,
        ),
        conversationId: input.conversationId,
        visitorTokenHash: input.visitorTokenHash,
        now: now(),
      });
      return { revoked: true };
    },
  };
}
