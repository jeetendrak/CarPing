import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { buildAllowedOrigins, createCorsMiddleware } from './corsOrigins.ts';

const PREVIEW_ORIGIN = 'https://carping-staging-3v545erfi-jeet-aed7.vercel.app';
const CANONICAL_STAGING_ORIGIN = 'https://carping-staging.vercel.app';
const UNAPPROVED_PREVIEW_ORIGIN = 'https://carping-staging-other.vercel.app';

const staging = {
  NODE_ENV: 'production',
  CARPING_ENV: 'staging',
  APP_URL: CANONICAL_STAGING_ORIGIN,
  CORS_ALLOWED_ORIGINS: CANONICAL_STAGING_ORIGIN + ',' + PREVIEW_ORIGIN,
};

function invokeCors(
  origin: string,
  method = 'OPTIONS',
  path = '/api/health',
) {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown;
  let ended = false;
  let nextCalled = false;
  const request = {
    headers: { origin },
    method,
    path,
  } as unknown as Request;
  const response = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
    end() {
      ended = true;
      return this;
    },
  } as unknown as Response;

  createCorsMiddleware(buildAllowedOrigins(staging))(request, response, () => {
    nextCalled = true;
  });

  return { headers, statusCode, body, ended, nextCalled };
}

test('staging allowlist includes the canonical site and exact working Preview origin only', () => {
  const allowed = buildAllowedOrigins(staging);
  assert.equal(allowed.has(CANONICAL_STAGING_ORIGIN), true);
  assert.equal(allowed.has(PREVIEW_ORIGIN), true);
  assert.equal(allowed.has(UNAPPROVED_PREVIEW_ORIGIN), false);
  assert.equal(allowed.has('https://unrelated.example.test'), false);
});

test('OPTIONS preflight for the working Preview returns exact CORS headers', () => {
  const result = invokeCors(PREVIEW_ORIGIN);
  assert.equal(result.statusCode, 204);
  assert.equal(result.ended, true);
  assert.equal(result.nextCalled, false);
  assert.equal(result.headers.get('access-control-allow-origin'), PREVIEW_ORIGIN);
  assert.equal(
    result.headers.get('access-control-allow-methods'),
    'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  );
  assert.equal(
    result.headers.get('access-control-allow-headers'),
    'Authorization, Content-Type, X-CarPing-Visitor-Capability',
  );
  assert.equal(result.headers.get('access-control-max-age'), '86400');
  assert.equal(result.headers.has('access-control-allow-credentials'), false);
});

test('unapproved Preview and unrelated origins are rejected on API preflight', () => {
  for (const origin of [UNAPPROVED_PREVIEW_ORIGIN, 'https://unrelated.example.test']) {
    const result = invokeCors(origin);
    assert.equal(result.statusCode, 403);
    assert.deepEqual(result.body, { error: 'CORS origin not allowed.' });
    assert.equal(result.headers.has('access-control-allow-origin'), false);
  }
});

test('staging CORS fails closed for missing, invalid or production origins', () => {
  assert.throws(() => buildAllowedOrigins({ ...staging, APP_URL: '' }), /requires APP_URL/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: '' }), /requires APP_URL/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: '*' }), /explicit origins/);
  assert.throws(() => buildAllowedOrigins({
    ...staging,
    CORS_ALLOWED_ORIGINS: staging.APP_URL + ',https://carping.learncraft.in',
  }), /cannot include a production/);
  assert.throws(() => buildAllowedOrigins({ ...staging, APP_URL: 'http://frontend.example.test' }), /HTTPS origins/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: staging.APP_URL + '/path' }), /without paths/);
});

test('production keeps its existing frontend origin and explicit HTTPS additions', () => {
  assert.deepEqual([...buildAllowedOrigins({
    NODE_ENV: 'production',
    CORS_ALLOWED_ORIGINS: 'https://extra.example.test',
  })], ['https://carping.learncraft.in', 'https://extra.example.test']);
});

test('production CarPing environment cannot inherit development loopback origins', () => {
  const allowed = buildAllowedOrigins({
    NODE_ENV: 'development',
    CARPING_ENV: 'production',
  });
  assert.equal(allowed.has('https://carping.learncraft.in'), true);
  assert.equal(allowed.has('http://127.0.0.1:3000'), false);
  assert.equal(allowed.has('http://localhost:5173'), false);
});

test('local development retains its localhost origins', () => {
  const allowed = buildAllowedOrigins({ NODE_ENV: 'development' });
  assert.equal(allowed.has('http://localhost:5173'), true);
  assert.equal(allowed.has('http://127.0.0.1:3000'), true);
  assert.equal(allowed.has('https://carping.learncraft.in'), false);
  assert.equal(allowed.has('https://unrelated.example.test'), false);
});

test('local development accepts only explicitly configured loopback origins', () => {
  const allowed = buildAllowedOrigins({
    NODE_ENV: 'development',
    CARPING_ENV: 'development',
    APP_URL: 'http://127.0.0.1:3000',
    CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:3000,http://localhost:5173',
  });
  assert.equal(allowed.has('http://127.0.0.1:3000'), true);
  assert.equal(allowed.has('http://localhost:5173'), true);
});

test('local development rejects production and arbitrary external origins', () => {
  assert.throws(() => buildAllowedOrigins({
    NODE_ENV: 'development',
    CARPING_ENV: 'development',
    CORS_ALLOWED_ORIGINS: 'https://carping.learncraft.in',
  }), /only loopback browser origins/);
  assert.throws(() => buildAllowedOrigins({
    NODE_ENV: 'development',
    CARPING_ENV: 'development',
    CORS_ALLOWED_ORIGINS: 'https://unrelated.example.test',
  }), /only loopback browser origins/);
  assert.throws(() => buildAllowedOrigins({
    NODE_ENV: 'development',
    CARPING_ENV: 'development',
    APP_URL: 'https://frontend.example.test',
  }), /only loopback browser origins/);
  assert.throws(() => buildAllowedOrigins({
    NODE_ENV: 'development',
    CORS_ALLOWED_ORIGINS: '*',
  }), /explicit origins/);
});

test('local staging may explicitly allow loopback browser origins only outside production', () => {
  const localStaging = {
    NODE_ENV: 'development',
    CARPING_ENV: 'staging',
    APP_URL: CANONICAL_STAGING_ORIGIN,
    CORS_ALLOWED_ORIGINS: `${CANONICAL_STAGING_ORIGIN},http://127.0.0.1:3000`,
  };
  assert.equal(buildAllowedOrigins(localStaging).has('http://127.0.0.1:3000'), true);
  assert.throws(() => buildAllowedOrigins({
    ...localStaging,
    NODE_ENV: 'production',
  }), /HTTPS origins/);
});
