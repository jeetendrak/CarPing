import assert from 'node:assert/strict';
import test from 'node:test';
import type { Response } from 'express';
import { enforceRateLimits } from './rateLimitResponses.ts';

function createResponse() {
  const state: { statusCode?: number; body?: unknown } = {};
  const response = {
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; },
  } as unknown as Response;
  return { response, state };
}

test('rate-limit backend failures return a stable 503 without provider details', async () => {
  const { response, state } = createResponse();
  const allowed = await enforceRateLimits(
    response,
    [{ key: 'visitor:hash', maxRequests: 1, windowMs: 1000 }],
    'Request limited.',
    async () => { throw new Error('REDIS_URL=secret-value'); },
  );
  assert.equal(allowed, false);
  assert.equal(state.statusCode, 503);
  assert.deepEqual(state.body, { error: 'Rate limiting is temporarily unavailable.' });
  assert.equal(JSON.stringify(state.body).includes('secret-value'), false);
});

test('rate-limit response preserves 429 and retry message behavior', async () => {
  const { response, state } = createResponse();
  const allowed = await enforceRateLimits(
    response,
    [{ key: 'owner:uid', maxRequests: 1, windowMs: 1000 }],
    (retryAfterSec) => `Retry in ${retryAfterSec} seconds.`,
    async () => ({ allowed: false, retryAfterSec: 12 }),
  );
  assert.equal(allowed, false);
  assert.equal(state.statusCode, 429);
  assert.deepEqual(state.body, { error: 'Retry in 12 seconds.' });
});

test('multiple limits are both evaluated before an alert is admitted', async () => {
  const { response, state } = createResponse();
  const observed: string[] = [];
  const allowed = await enforceRateLimits(
    response,
    [
      { key: 'ip:key', maxRequests: 10, windowMs: 1000 },
      { key: 'token:hash', maxRequests: 2, windowMs: 1000 },
    ],
    'Too many alerts.',
    async (key) => {
      observed.push(key);
      return { allowed: key === 'ip:key', retryAfterSec: 1 };
    },
  );
  assert.equal(allowed, false);
  assert.deepEqual(observed.sort(), ['ip:key', 'token:hash']);
  assert.equal(state.statusCode, 429);
});
