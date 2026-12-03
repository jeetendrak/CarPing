import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createConfiguredRateLimitStore,
  createRedisRateLimitStore,
  RateLimitStoreConfigurationError,
  RateLimitStoreUnavailableError,
  type RedisRateLimitClientFactory,
} from './rateLimitStore.ts';

interface Counter { count: number; expiresAt: number }

class SharedRedisMock {
  readonly counters = new Map<string, Counter>();
  readonly keys: string[] = [];
  now = 1000;
  failCommands = false;
  failConnect = false;
  clientReady = true;

  readonly factory: RedisRateLimitClientFactory = () => {
    const thisServer = this;
    let isOpen = false;
    let isReady = false;
    return {
      get isOpen() { return isOpen; },
      get isReady() { return isReady && thisServer.clientReady; },
      async connect() {
        if (thisServer.failConnect) throw new Error('private url must not appear');
        isOpen = true;
        isReady = true;
      },
      async ping() { return 'PONG'; },
      async eval(script, { keys, arguments: args }) {
        if (thisServer.failCommands) throw new Error('private url must not appear');
        assert.match(script, /INCR/);
        assert.match(script, /PEXPIRE/);
        const key = keys[0];
        const windowMs = Number(args[0]);
        thisServer.keys.push(key);
        let counter = thisServer.counters.get(key);
        if (!counter || counter.expiresAt <= thisServer.now) {
          counter = { count: 0, expiresAt: thisServer.now + windowMs };
          thisServer.counters.set(key, counter);
        }
        counter.count += 1;
        return [counter.count, counter.expiresAt - thisServer.now];
      },
      async quit() {
        isReady = false;
        isOpen = false;
        return 'OK';
      },
    };
  };

}

function factoryFor(server: SharedRedisMock): RedisRateLimitClientFactory {
  return server.factory;
}

test('independent Redis adapters share atomic fixed-window counters', async () => {
  const backend = new SharedRedisMock();
  const clientFactory = factoryFor(backend);
  const first = await createRedisRateLimitStore('redis://render.internal:6379', clientFactory);
  const second = await createRedisRateLimitStore('redis://render.internal:6379', clientFactory);
  const results = await Promise.all(
    Array.from({ length: 24 }, (_, index) =>
      (index % 2 ? first : second).check('visitor:capability-hash', 7, 60_000)),
  );
  assert.equal(results.filter((result) => result.allowed).length, 7);
  assert.equal(results.filter((result) => !result.allowed).length, 17);
  assert.ok(results.filter((result) => !result.allowed).every((result) => result.retryAfterSec === 60));
  assert.equal(backend.counters.size, 1);
  await first.close();
  await second.close();
});

test('Redis keys are namespaced and hash sensitive logical identifiers', async () => {
  const backend = new SharedRedisMock();
  const store = await createRedisRateLimitStore('redis://render.internal:6379', factoryFor(backend));
  await store.check('visitor-token:0123456789abcdef0123456789abcdef0123456789abcdef', 2, 10_000);
  assert.match(backend.keys[0], /^carping:ratelimit:v1:[a-f0-9]{64}$/);
  assert.equal(backend.keys[0].includes('0123456789abcdef'), false);
  await store.close();
});

test('Redis counters expire at the original window and start a new window after expiry', async () => {
  const backend = new SharedRedisMock();
  const store = await createRedisRateLimitStore('redis://render.internal:6379', factoryFor(backend));
  const key = 'webhook:test-ip';
  assert.equal((await store.check(key, 1, 5000)).allowed, true);
  assert.equal((await store.check(key, 1, 5000)).allowed, false);
  backend.now += 5001;
  assert.equal((await store.check(key, 1, 5000)).allowed, true);
  await store.close();
});

test('Redis command failures fail closed without exposing client errors', async () => {
  const backend = new SharedRedisMock();
  const store = await createRedisRateLimitStore('redis://internal.invalid:6379', factoryFor(backend));
  backend.failCommands = true;
  await assert.rejects(store.check('key', 1, 1000), (error: unknown) => {
    assert.ok(error instanceof RateLimitStoreUnavailableError);
    assert.equal(error.message.includes('private url'), false);
    return true;
  });
  assert.deepEqual(await store.health(), { mode: 'redis', ready: true });
  await store.close();
});

test('Redis readiness reports a disconnected shared store without exposing connection data', async () => {
  const backend = new SharedRedisMock();
  const store = await createRedisRateLimitStore('redis://internal.invalid:6379', factoryFor(backend));
  assert.deepEqual(await store.health(), { mode: 'redis', ready: true });
  backend.clientReady = false;
  assert.deepEqual(await store.health(), { mode: 'redis', ready: false });
  await store.close();
});

test('Redis connection failures fail closed and omit connection details', async () => {
  const backend = new SharedRedisMock();
  backend.failConnect = true;
  await assert.rejects(
    createRedisRateLimitStore('redis://user:secret@internal.invalid:6379', factoryFor(backend)),
    (error: unknown) => {
      assert.ok(error instanceof RateLimitStoreUnavailableError);
      assert.equal(error.message.includes('secret'), false);
      return true;
    },
  );
});

test('environment selection requires explicit local or Redis configuration and forbids production local mode', async () => {
  await assert.rejects(createConfiguredRateLimitStore({ CARPING_ENV: 'production' }), RateLimitStoreConfigurationError);
  await assert.rejects(
    createConfiguredRateLimitStore({ CARPING_ENV: 'production', CARPING_RATE_LIMIT_STORE: 'local' }),
    /Production requires a shared Redis rate-limit store/,
  );
  await assert.rejects(
    createConfiguredRateLimitStore({ CARPING_ENV: 'production', CARPING_RATE_LIMIT_STORE: 'redis' }),
    /REDIS_URL is required/,
  );
  await assert.rejects(
    createConfiguredRateLimitStore({ CARPING_ENV: 'staging', CARPING_RATE_LIMIT_STORE: 'redis' }),
    /REDIS_URL is required/,
  );
  await assert.rejects(
    createConfiguredRateLimitStore({ CARPING_ENV: 'staging', CARPING_RATE_LIMIT_STORE: 'bogus' }),
    /must be explicitly set/,
  );

  const local = await createConfiguredRateLimitStore({
    CARPING_ENV: 'staging',
    CARPING_RATE_LIMIT_STORE: 'local',
  });
  assert.deepEqual(await local.health(), { mode: 'local', ready: true });
  await local.close();
});

test('explicit staging and production Redis selections accept the configured URL', async () => {
  for (const environment of ['staging', 'production']) {
    const backend = new SharedRedisMock();
    const store = await createConfiguredRateLimitStore({
      CARPING_ENV: environment,
      CARPING_RATE_LIMIT_STORE: 'redis',
      REDIS_URL: 'rediss://internal.invalid:6379',
    }, { redisClientFactory: factoryFor(backend) });
    assert.deepEqual(await store.health(), { mode: 'redis', ready: true });
    await store.close();
  }
});

test('production rejects loopback Redis endpoints instead of substituting a per-process store', async () => {
  await assert.rejects(createConfiguredRateLimitStore({
    CARPING_ENV: 'production',
    CARPING_RATE_LIMIT_STORE: 'redis',
    REDIS_URL: 'redis://127.0.0.1:6379',
  }), /must identify a shared backend/);
});

test('Redis URL must use a Redis protocol', async () => {
  await assert.rejects(createRedisRateLimitStore('https://internal.invalid'), RateLimitStoreConfigurationError);
});
