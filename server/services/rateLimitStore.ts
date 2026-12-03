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
  quit(): Promise<unknown>;
}

export type RedisRateLimitClientFactory = (url: string) => RedisCommandClient;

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
