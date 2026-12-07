import crypto from 'node:crypto';
import type { MessageRepository, StoredMessagePageRecord } from '../repositories/messageRepository.ts';
import {
  createVisitorPushSubscriptionFingerprint,
  createVisitorPushSubscriptionHash,
  decryptPushSubscription,
  getVisitorPushEncryptionContext,
  normalizePushSubscription,
  type EncryptedPushSubscription,
  type NormalizedPushSubscription,
  VisitorPushServiceError,
} from './visitorPushService.ts';
import { sha256Hex } from './securityService.ts';
import type { VisitorRestorationGrantClaims } from '../repositories/visitorPushRestorationRepository.ts';

const EVENT_REFERENCE_BYTES = 32;
const EVENT_REFERENCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const GRANT_MAX_LIFETIME_MS = 10 * 60 * 1000;
const GRANT_MAX_BYTES = 2048;
const GRANT_SCOPE = 'conversation:history:read' as const;
const GRANT_DOMAIN = 'carping:visitor-push:restoration-grant:v1\0';
const EVENT_DOMAIN = 'carping:visitor-push:restoration-event:v1\0';

export type VisitorRestorationErrorCode =
  | 'UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'EVENT_UNAVAILABLE';

export class VisitorRestorationError extends Error {
  constructor(readonly code: VisitorRestorationErrorCode) {
    super(code);
    this.name = 'VisitorRestorationError';
  }
}

interface RestorationRepositoryPort {
  createOwnerReplyEvent(input: {
    eventHash: string;
    subscriptionHash: string;
    conversationId: string;
    bindingHash: string;
    now: Date;
    expiresAt: Date;
  }): Promise<void>;
  exchangeEvent(input: {
    eventHash: string;
    subscriptionHash: string;
    now: Date;
    candidateGrantId: string;
    candidateKeyVersion: number;
    verifyStoredSubscription(proof: {
      subscription: Record<string, unknown>;
      binding: Record<string, unknown>;
    }): Promise<boolean>;
  }): Promise<{
    conversationId: string;
    visitorTokenHash: string;
    grantId: string;
    keyVersion: number;
    issuedAt: number;
    expiresAt: number;
  }>;
  authorizeHistory(claims: VisitorRestorationGrantClaims, now: Date): Promise<{
    conversation: {
      conversationId: string;
      status: string;
      vehicleLabel?: string;
      issueCategory?: string;
    };
    visitorTokenHash: string;
  }>;
}

interface VisitorMessageProjection {
  messageId: string;
  conversationId: string;
  senderType: 'visitor' | 'owner' | 'system';
  text: string;
  channel: 'web' | 'whatsapp';
  createdAt: unknown;
  schemaVersion?: 1;
  legacyIdentityVerified?: false;
}

function invalidRequest(): never {
  throw new VisitorRestorationError('INVALID_REQUEST');
}

function unavailable(): never {
  throw new VisitorRestorationError('UNAVAILABLE');
}

function eventHash(reference: string): string {
  return sha256Hex(EVENT_DOMAIN + reference);
}

function randomBase64Url(randomBytes: (size: number) => Buffer, size: number): string {
  const bytes = randomBytes(size);
  if (!Buffer.isBuffer(bytes) || bytes.length !== size) return unavailable();
  return bytes.toString('base64url');
}

function deriveGrantKey(encryptionKey: Buffer, version: number): Buffer {
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    encryptionKey,
    Buffer.from('carping:visitor-push:restoration:v1'),
    Buffer.from(`${GRANT_DOMAIN}${version}`),
    32,
  ));
}

function signGrant(claims: VisitorRestorationGrantClaims, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', deriveGrantKey(key, claims.keyVersion))
    .update(payload, 'utf8')
    .digest('base64url');
  return `${payload}.${signature}`;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

function isExactClaims(value: unknown): value is VisitorRestorationGrantClaims {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = [
    'version', 'scope', 'conversationId', 'subscriptionHash', 'eventHash',
    'grantId', 'keyVersion', 'issuedAt', 'expiresAt',
  ];
  return Object.keys(record).length === keys.length &&
    Object.keys(record).every((key) => keys.includes(key)) &&
    record.version === 1 && record.scope === GRANT_SCOPE &&
    typeof record.conversationId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(record.conversationId) &&
    typeof record.subscriptionHash === 'string' && /^[a-f0-9]{64}$/.test(record.subscriptionHash) &&
    typeof record.eventHash === 'string' && /^[a-f0-9]{64}$/.test(record.eventHash) &&
    typeof record.grantId === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(record.grantId) &&
    Number.isSafeInteger(record.keyVersion) && Number(record.keyVersion) > 0 &&
    Number.isSafeInteger(record.issuedAt) && Number(record.issuedAt) >= 0 &&
    Number.isSafeInteger(record.expiresAt) && Number(record.expiresAt) > Number(record.issuedAt) &&
    Number(record.expiresAt) - Number(record.issuedAt) <= GRANT_MAX_LIFETIME_MS;
}

function verifyGrant(
  token: unknown,
  keys: ReadonlyMap<number, Buffer>,
  now: number,
): VisitorRestorationGrantClaims {
  if (typeof token !== 'string' || token.length < 80 || token.length > GRANT_MAX_BYTES) {
    throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  }
  const parts = token.split('.');
  if (parts.length !== 2) throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  const payloadBytes = decodeBase64Url(parts[0]);
  const signatureBytes = decodeBase64Url(parts[1]);
  if (!payloadBytes || !signatureBytes || signatureBytes.length !== 32) {
    throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  }
  if (!isExactClaims(parsed)) throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  const key = keys.get(parsed.keyVersion);
  if (!key || key.length !== 32) throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  const expected = crypto.createHmac('sha256', deriveGrantKey(key, parsed.keyVersion))
    .update(parts[0], 'utf8')
    .digest();
  if (!crypto.timingSafeEqual(expected, signatureBytes) || parsed.expiresAt <= now ||
    parsed.issuedAt > now + 30_000) {
    throw new VisitorRestorationError('EVENT_UNAVAILABLE');
  }
  return parsed;
}

function equalHash(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function projectMessage(record: StoredMessagePageRecord): VisitorMessageProjection {
  if ('text' in record) {
    return {
      messageId: record.messageId,
      conversationId: record.conversationId,
      senderType: record.senderType,
      text: record.text,
      channel: record.channel,
      createdAt: record.createdAt,
      schemaVersion: 1,
    };
  }
  return {
    messageId: record.messageId,
    conversationId: record.conversationId,
    senderType: record.senderType,
    text: record.message,
    channel: 'web',
    createdAt: record.createdAt,
    ...(record.senderType === 'owner' ? { legacyIdentityVerified: false as const } : {}),
  };
}

function readPageLimit(input: unknown): number {
  if (input === undefined) return 50;
  const value = typeof input === 'string' && /^\d{1,3}$/.test(input) ? Number(input) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > 100) return invalidRequest();
  return value;
}

export function createVisitorPushRestorationService(
  repository: RestorationRepositoryPort,
  messages: MessageRepository,
  environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date(),
  randomBytes: (size: number) => Buffer = crypto.randomBytes,
) {
  function requireEncryptionContext() {
    const context = getVisitorPushEncryptionContext(environment);
    if (!context) return unavailable();
    return context;
  }

  return {
    async createOwnerReplyEvent(input: {
      subscriptionHash: string;
      bindingHash: string;
      conversationId: string;
      /** Hash-only internal association used to make worker retries reuse one opaque event. */
      deliveryKey?: string;
      keyVersion?: number;
    }): Promise<{ eventReference: string }> {
      const context = requireEncryptionContext();
      if (!/^[a-f0-9]{64}$/.test(input.subscriptionHash) ||
        !/^[a-f0-9]{64}$/.test(input.bindingHash) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.conversationId) ||
        (input.deliveryKey !== undefined && !/^[a-f0-9]{64}$/.test(input.deliveryKey)) ||
        (input.deliveryKey !== undefined &&
          (!Number.isSafeInteger(input.keyVersion) || !context.keys.has(input.keyVersion!)))) return invalidRequest();
      const timestamp = now();
      let reference: string;
      if (input.deliveryKey) {
        const key = context.keys.get(input.keyVersion!)!;
        const derivedKey = crypto.createHmac('sha256', key)
          .update('carping:visitor-push:event-reference-key:v1\0')
          .digest();
        reference = crypto.createHmac('sha256', derivedKey)
          .update(EVENT_DOMAIN)
          .update(input.deliveryKey)
          .update('\0')
          .update(input.subscriptionHash)
          .update('\0')
          .update(input.bindingHash)
          .digest('base64url');
      } else {
        reference = randomBase64Url(randomBytes, EVENT_REFERENCE_BYTES);
      }
      await repository.createOwnerReplyEvent({
        eventHash: eventHash(reference),
        subscriptionHash: input.subscriptionHash,
        bindingHash: input.bindingHash,
        conversationId: input.conversationId,
        now: timestamp,
        expiresAt: new Date(timestamp.getTime() + 24 * 60 * 60 * 1000),
      });
      return { eventReference: reference };
    },

    async exchange(input: {
      eventReference: unknown;
      subscription: unknown;
    }): Promise<{ grant: string; expiresAt: number }> {
      const context = requireEncryptionContext();
      if (typeof input.eventReference !== 'string' ||
        !EVENT_REFERENCE_PATTERN.test(input.eventReference)) return invalidRequest();
      let suppliedSubscription: NormalizedPushSubscription;
      try {
        suppliedSubscription = normalizePushSubscription(input.subscription);
      } catch (error) {
        if (error instanceof VisitorPushServiceError && error.code === 'INVALID_REQUEST') {
          return invalidRequest();
        }
        return unavailable();
      }
      const subscriptionHash = createVisitorPushSubscriptionHash(suppliedSubscription.endpoint);
      const suppliedFingerprint = createVisitorPushSubscriptionFingerprint(suppliedSubscription);
      const key = context.keys.get(context.currentVersion);
      if (!key || key.length !== 32) return unavailable();
      const timestamp = now();
      const exchanged = await repository.exchangeEvent({
        eventHash: eventHash(input.eventReference),
        subscriptionHash,
        now: timestamp,
        candidateGrantId: randomBase64Url(randomBytes, 24),
        candidateKeyVersion: context.currentVersion,
        verifyStoredSubscription: async ({ subscription }) => {
          const encrypted = subscription.encryptedSubscription as EncryptedPushSubscription;
          const keyVersion = encrypted?.keyVersion;
          const decryptionKey = context.keys.get(keyVersion);
          if (!decryptionKey || subscription.keyVersion !== keyVersion || !subscription.subscriptionFingerprint ||
            typeof subscription.subscriptionFingerprint !== 'string') return false;
          try {
            const decrypted = decryptPushSubscription(encrypted, subscriptionHash, decryptionKey);
            const storedFingerprint = createVisitorPushSubscriptionFingerprint(decrypted);
            const storedRecordFingerprint = subscription.subscriptionFingerprint;
            return equalHash(storedFingerprint, suppliedFingerprint) &&
              equalHash(storedRecordFingerprint, suppliedFingerprint);
          } catch {
            return false;
          }
        },
      });
      const grantKey = context.keys.get(exchanged.keyVersion);
      if (!grantKey || grantKey.length !== 32) return unavailable();
      const claims: VisitorRestorationGrantClaims = {
        version: 1,
        scope: GRANT_SCOPE,
        conversationId: exchanged.conversationId,
        subscriptionHash,
        eventHash: eventHash(input.eventReference),
        grantId: exchanged.grantId,
        keyVersion: exchanged.keyVersion,
        issuedAt: exchanged.issuedAt,
        expiresAt: exchanged.expiresAt,
      };
      return { grant: signGrant(claims, grantKey), expiresAt: exchanged.expiresAt };
    },

    async getHistory(input: {
      grant: unknown;
      cursor?: string;
      limit?: unknown;
    }) {
      const context = requireEncryptionContext();
      const claims = verifyGrant(input.grant, context.keys, now().getTime());
      const access = await repository.authorizeHistory(claims, now());
      const page = await messages.getCompatibleMessagePage({
        conversationId: claims.conversationId,
        visitorTokenHash: access.visitorTokenHash,
        limit: readPageLimit(input.limit),
        cursor: input.cursor,
      });
      return {
        conversation: access.conversation,
        messages: page.messages.map(projectMessage),
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
  };
}
