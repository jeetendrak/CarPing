import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runStagingRedisRateLimitDiagnostic,
  type RedisRateLimitClientFactory,
} from './rateLimitStore.ts';

interface Counter { count: number; expiresAt: number }

class SharedBackend {
  readonly counters = new Map<string, Counter>();
  readonly clients: Array<{ closed: boolean; calls: Array<{ count: number; ttl: number }> }> = [];
  now = 10_000;
  failOnCall = 0;
  callCount = 0;
  ttlOverride: number | undefined;

  readonly factory: RedisRateLimitClientFactory = () => {
    const thisBackend = this;
    const state = { closed: false, calls: [] as Array<{ count: number; ttl: number }> };
    this.clients.push(state);
    return {
      get isOpen() { return !state.closed; },
      get isReady() { return !state.closed; },
      async connect() { state.closed = false; },
      async ping() { return 'PONG'; },
      async eval(script, { keys, arguments: args }) {
        assert.match(script, /INCR/);
        assert.match(script, /PEXPIRE/);
        const key = keys[0];
        assert.match(key, /^carping:diagnostic:ratelimit:v1:[a-f0-9]{64}$/);
        const windowMs = Number(args[0]);
        assert.equal(windowMs, 30_000);
        thisBackend.callCount += 1;
        if (thisBackend.failOnCall === thisBackend.callCount) {
          throw new Error('rediss://username:secret@private-host');
        }
        let counter = thisBackend.counters.get(key);
        if (!counter || counter.expiresAt <= thisBackend.now) {
          counter = { count: 0, expiresAt: thisBackend.now + windowMs };
          thisBackend.counters.set(key, counter);
        }
        counter.count += 1;
        const ttl = thisBackend.ttlOverride ?? counter.expiresAt - thisBackend.now;
        state.calls.push({ count: counter.count, ttl });
        return [counter.count, ttl];
      },
      async del(key) {
        const existed = thisBackend.counters.delete(key);
        return existed ? 1 : 0;
      },
      async quit() {
        state.closed = true;
        return 'OK';
      },
    };
  };

}

test('staging Redis diagnostic verifies sequential 1 then 2 across two independent connections and TTL', async () => {
  const backend = new SharedBackend();
  const result = await runStagingRedisRateLimitDiagnostic({
    environment: 'staging',
    redisUrl: 'rediss://diagnostic-user:diagnostic-secret@redis.example.invalid:6379',
    redisClientFactory: backend.factory,
  });

  assert.equal(result.passed, true);
  assert.deepEqual(result.checks, {
    independentConnections: true,
    backendReady: true,
    counterSequence: true,
    ttlValid: true,
    keyCleanup: true,
    connectionsClosed: true,
  });
  assert.equal(backend.clients.length, 2);
  assert.deepEqual(backend.clients.flatMap((client) => client.calls.map((call) => call.count)), [1, 2]);
  assert.ok(backend.clients.flatMap((client) => client.calls).every(
    ({ ttl }) => ttl > 0 && ttl <= 30_000,
  ));
  assert.equal(backend.counters.size, 0);
  assert.ok(backend.clients.every((client) => client.closed));
});

test('staging Redis diagnostic cleans up and closes both connections after a backend error without leaking it', async () => {
  const backend = new SharedBackend();
  backend.failOnCall = 2;
  const result = await runStagingRedisRateLimitDiagnostic({
    environment: 'staging',
    redisUrl: 'rediss://diagnostic-user:diagnostic-secret@redis.example.invalid:6379',
    redisClientFactory: backend.factory,
  });

  assert.equal(result.passed, false);
  assert.equal(result.checks.keyCleanup, true);
  assert.equal(result.checks.connectionsClosed, true);
  assert.equal(backend.counters.size, 0);
  assert.ok(backend.clients.every((client) => client.closed));
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal(JSON.stringify(result).includes('private-host'), false);
});

test('staging Redis diagnostic rejects invalid TTL and removes its temporary counter', async () => {
  const backend = new SharedBackend();
  backend.ttlOverride = 0;
  const result = await runStagingRedisRateLimitDiagnostic({
    environment: 'staging',
    redisUrl: 'redis://diagnostic.invalid:6379',
    redisClientFactory: backend.factory,
  });

  assert.equal(result.passed, false);
  assert.equal(result.checks.ttlValid, false);
  assert.equal(result.checks.keyCleanup, true);
  assert.equal(backend.counters.size, 0);
  assert.ok(backend.clients.every((client) => client.closed));
});

test('staging Redis diagnostic is unavailable outside staging or without REDIS_URL', async () => {
  const backend = new SharedBackend();
  const production = await runStagingRedisRateLimitDiagnostic({
    environment: 'production',
    redisUrl: 'rediss://must-not-be-used.invalid:6379',
    redisClientFactory: backend.factory,
  });
  const missingUrl = await runStagingRedisRateLimitDiagnostic({
    environment: 'staging',
    redisUrl: '',
    redisClientFactory: backend.factory,
  });

  assert.equal(production.passed, false);
  assert.equal(missingUrl.passed, false);
  assert.equal(backend.clients.length, 0);
});
