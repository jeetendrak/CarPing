import { randomBytes } from 'node:crypto';
import { createClient } from 'redis';
import { resolveCarPingEnvironment } from '../configuration/environment.ts';
import { createRateLimiter, sha256Hex } from './securityService.ts';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export type RateLimitStoreMode = 'local' | 'redis';

export interface RateLimitStoreHealth {
  mode: RateLimitStoreMode;
  ready: boolean;
}

export interface RateLimitStore {
  readonly mode: RateLimitStoreMode;
  check(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult>;
  health(): Promise<RateLimitStoreHealth>;
  close(): Promise<void>;
}

export class RateLimitStoreConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitStoreConfigurationError';
  }
}

export class RateLimitStoreUnavailableError extends Error {
  constructor() {
    super('Rate limit store is unavailable.');
    this.name = 'RateLimitStoreUnavailableError';
  }
}

const REDIS_RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ttl)
end
return { count, ttl }
`;

const REDIS_KEY_PREFIX = 'carping:ratelimit:v1:';

interface RedisCommandClient {
  readonly isOpen: boolean;
  readonly isReady: boolean;
  connect(): Promise<unknown>;
  ping(): Promise<string>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del?(key: string): Promise<number>;
  quit(): Promise<unknown>;
}

export type RedisRateLimitClientFactory = (url: string) => RedisCommandClient;

export interface RedisRateLimitDiagnosticChecks {
  independentConnections: boolean;
  backendReady: boolean;
  counterSequence: boolean;
  ttlValid: boolean;
  keyCleanup: boolean;
  connectionsClosed: boolean;
}

export interface RedisRateLimitDiagnosticResult {
  passed: boolean;
  checks: RedisRateLimitDiagnosticChecks;
}

const REDIS_DIAGNOSTIC_WINDOW_MS = 30_000;

/**
 * A fixed, staging-only diagnostic built on the same client configuration and
 * atomic counter script as application rate limiting. It accepts no key or
 * command input and never returns backend details.
 */
export async function runStagingRedisRateLimitDiagnostic(options: {
  environment?: string;
  redisUrl?: string;
  redisClientFactory?: RedisRateLimitClientFactory;
} = {}): Promise<RedisRateLimitDiagnosticResult> {
  const checks: RedisRateLimitDiagnosticChecks = {
    independentConnections: false,
    backendReady: false,
    counterSequence: false,
    ttlValid: false,
    keyCleanup: false,
    connectionsClosed: false,
  };
  const environment = (options.environment ?? process.env.CARPING_ENV ?? '').trim().toLowerCase();
  const rawUrl = options.redisUrl ?? process.env.REDIS_URL;
  if (environment !== 'staging' || !rawUrl) {
    checks.keyCleanup = true;
    checks.connectionsClosed = true;
    return { passed: false, checks };
  }

  let firstClient: RedisCommandClient | undefined;
  let secondClient: RedisCommandClient | undefined;
  let redisKey: string | undefined;
  let counterCommandsStarted = false;
  try {
    const url = validateRedisUrl(rawUrl);
    const factory = options.redisClientFactory ?? createDefaultRedisClient;
    firstClient = factory(url);
    secondClient = factory(url);
    checks.independentConnections = firstClient !== secondClient;
    if (!checks.independentConnections) throw new Error('unavailable');

    const connectionResults = await Promise.allSettled([firstClient.connect(), secondClient.connect()]);
    if (connectionResults.some((result) => result.status === 'rejected')) throw new Error('unavailable');
    const pingResults = await Promise.allSettled([firstClient.ping(), secondClient.ping()]);
    const ready = firstClient.isReady && secondClient.isReady &&
      pingResults.every((result) => result.status === 'fulfilled' && result.value === 'PONG');
    checks.backendReady = ready;
    if (!ready) throw new Error('unavailable');

    // The random logical component is hashed before the dedicated namespace is
    // used as a Redis key. Neither form is returned or logged.
    redisKey = `carping:diagnostic:ratelimit:v1:${sha256Hex(randomBytes(32).toString('hex'))}`;
    counterCommandsStarted = true;
    const firstReply = await firstClient.eval(REDIS_RATE_LIMIT_SCRIPT, {
      keys: [redisKey], arguments: [String(REDIS_DIAGNOSTIC_WINDOW_MS)],
    });
    const secondReply = await secondClient.eval(REDIS_RATE_LIMIT_SCRIPT, {
      keys: [redisKey], arguments: [String(REDIS_DIAGNOSTIC_WINDOW_MS)],
    });
    const first = parseRedisCounterReply(firstReply);
    const second = parseRedisCounterReply(secondReply);
    checks.counterSequence = first.count === 1 && second.count === 2;
    checks.ttlValid = [first.ttl, second.ttl].every(
      (ttl) => ttl > 0 && ttl <= REDIS_DIAGNOSTIC_WINDOW_MS,
    );
  } catch {
    // Deliberately omit connection details, credentials and raw Redis errors.
  } finally {
    if (redisKey && counterCommandsStarted) {
      for (const cleanupClient of [firstClient, secondClient]) {
        if (!cleanupClient?.del) continue;
        try {
          const deleted = await cleanupClient.del(redisKey);
          checks.keyCleanup = deleted === 0 || deleted === 1;
          if (checks.keyCleanup) break;
        } catch {
          // Try the other independent connection if this one has disconnected.
        }
      }
    } else {
      // No counter could have been created, so there is no temporary key left.
      checks.keyCleanup = true;
    }

    const closeResults = await Promise.all([firstClient, secondClient].map(async (client) => {
      if (!client?.isOpen) return true;
      try {
        await client.quit();
        return !client.isOpen;
      } catch {
        return false;
      }
    }));
    checks.connectionsClosed = closeResults.every(Boolean);
  }

  const passed = Object.values(checks).every(Boolean);
  return { passed, checks };
}

function parseRedisCounterReply(reply: unknown): { count: number; ttl: number } {
  if (!Array.isArray(reply) || reply.length !== 2) throw new Error('unavailable');
  const count = Number(reply[0]);
  const ttl = Number(reply[1]);
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(ttl)) {
    throw new Error('unavailable');
  }
  return { count, ttl };
}

export interface RateLimitStoreOptions {
  maxLocalEntries?: number;
  now?: () => number;
  redisClientFactory?: RedisRateLimitClientFactory;
}

function assertLimitInputs(key: string, maxRequests: number, windowMs: number): void {
  if (
    typeof key !== 'string' || key.length < 1 || key.length > 512 ||
    !Number.isInteger(maxRequests) || maxRequests < 1 ||
    !Number.isFinite(windowMs) || windowMs < 1
  ) {
    throw new RateLimitStoreConfigurationError('Rate limit policy is invalid.');
  }
}

export function createLocalRateLimitStore(options: Pick<RateLimitStoreOptions, 'maxLocalEntries' | 'now'> = {}): RateLimitStore {
  const limiter = createRateLimiter({ maxEntries: options.maxLocalEntries, now: options.now });
  return {
    mode: 'local',
    async check(key, maxRequests, windowMs) {
      assertLimitInputs(key, maxRequests, windowMs);
      return limiter.check(key, maxRequests, windowMs);
    },
    async health() { return { mode: 'local', ready: true }; },
    async close() {},
  };
}

function createDefaultRedisClient(url: string): RedisCommandClient {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 256,
    commandOptions: { timeout: 1500, rejectInFlight: true },
    socket: {
      connectTimeout: 5000,
      socketTimeout: 5000,
      reconnectStrategy: (retries) => retries >= 3 ? new Error('Redis connection unavailable.') : Math.min(100 * 2 ** retries, 1000),
    },
  });
  // Redis client error objects can contain endpoint details; never log them.
  client.on('error', () => undefined);
  return client;
}

function validateRedisUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
      throw new Error('invalid');
    }
    return rawUrl;
  } catch {
    throw new RateLimitStoreConfigurationError('REDIS_URL must be a valid redis:// or rediss:// URL.');
  }
}

export async function createRedisRateLimitStore(
  rawUrl: string,
  clientFactory: RedisRateLimitClientFactory = createDefaultRedisClient,
): Promise<RateLimitStore> {
  const url = validateRedisUrl(rawUrl);
  const client = clientFactory(url);
  try {
    await client.connect();
    const response = await client.ping();
    if (response !== 'PONG' || !client.isReady) throw new Error('not ready');
  } catch {
    if (client.isOpen) {
      try { await client.quit(); } catch { /* keep diagnostics credential-free */ }
    }
    throw new RateLimitStoreUnavailableError();
  }

  return {
    mode: 'redis',
    async check(key, maxRequests, windowMs) {
      assertLimitInputs(key, maxRequests, windowMs);
      if (!client.isReady) throw new RateLimitStoreUnavailableError();
      const redisKey = `${REDIS_KEY_PREFIX}${sha256Hex(key)}`;
      try {
        const reply = await client.eval(REDIS_RATE_LIMIT_SCRIPT, {
          keys: [redisKey],
          arguments: [String(Math.ceil(windowMs))],
        });
        if (!Array.isArray(reply) || reply.length !== 2) throw new Error('invalid result');
        const count = Number(reply[0]);
        const ttl = Number(reply[1]);
        if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(ttl) || ttl < 0) {
          throw new Error('invalid result');
        }
        return {
          allowed: count <= maxRequests,
          retryAfterSec: count <= maxRequests ? 0 : Math.max(1, Math.ceil(ttl / 1000)),
        };
      } catch {
        throw new RateLimitStoreUnavailableError();
      }
    },
    async health() {
      if (!client.isReady) return { mode: 'redis', ready: false };
      try {
        return { mode: 'redis', ready: (await client.ping()) === 'PONG' };
      } catch {
        return { mode: 'redis', ready: false };
      }
    },
    async close() {
      if (client.isOpen) {
        try { await client.quit(); } catch { throw new RateLimitStoreUnavailableError(); }
      }
    },
  };
}

export async function createConfiguredRateLimitStore(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  options: RateLimitStoreOptions = {},
): Promise<RateLimitStore> {
  const environment = resolveCarPingEnvironment(env.CARPING_ENV);
  const mode = env.CARPING_RATE_LIMIT_STORE;
  if (mode === 'local') {
    if (environment === 'production') {
      throw new RateLimitStoreConfigurationError('Production requires a shared Redis rate-limit store.');
    }
    return createLocalRateLimitStore(options);
  }
  if (mode !== 'redis') {
    throw new RateLimitStoreConfigurationError('CARPING_RATE_LIMIT_STORE must be explicitly set to local or redis.');
  }
  if (!env.REDIS_URL) {
    throw new RateLimitStoreConfigurationError('REDIS_URL is required when CARPING_RATE_LIMIT_STORE=redis.');
  }
  if (environment === 'production') {
    const redisHost = new URL(validateRedisUrl(env.REDIS_URL)).hostname.toLowerCase();
    if (redisHost === 'localhost' || redisHost === '::1' || /^127\./.test(redisHost)) {
      throw new RateLimitStoreConfigurationError('Production REDIS_URL must identify a shared backend.');
    }
  }
  return createRedisRateLimitStore(env.REDIS_URL, options.redisClientFactory);
}

let activeStore: RateLimitStore = createLocalRateLimitStore();

export async function initializeRateLimitStore(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const nextStore = await createConfiguredRateLimitStore(env);
  const previous = activeStore;
  activeStore = nextStore;
  await previous.close();
}

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult> {
  return activeStore.check(key, maxRequests, windowMs);
}

export function getRateLimitStoreHealth(): Promise<RateLimitStoreHealth> {
  return activeStore.health();
}

export async function closeRateLimitStore(): Promise<void> {
  await activeStore.close();
}
