import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAllowedOrigins } from './corsOrigins.ts';

const staging = {
  NODE_ENV: 'production',
  CARPING_ENV: 'staging',
  APP_URL: 'https://frontend.example.test',
  CORS_ALLOWED_ORIGINS: 'https://frontend.example.test',
};

test('staging CORS includes only explicitly configured staging origins', () => {
  assert.deepEqual([...buildAllowedOrigins(staging)], ['https://frontend.example.test']);
});

test('staging CORS fails closed for missing, invalid or production origins', () => {
  assert.throws(() => buildAllowedOrigins({ ...staging, APP_URL: '' }), /requires APP_URL/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: '' }), /requires APP_URL/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: '*' }), /explicit origins/);
  assert.throws(() => buildAllowedOrigins({
    ...staging,
    CORS_ALLOWED_ORIGINS: `${staging.APP_URL},https://carping.learncraft.in`,
  }), /cannot include a production/);
  assert.throws(() => buildAllowedOrigins({ ...staging, APP_URL: 'http://frontend.example.test' }), /HTTPS origins/);
  assert.throws(() => buildAllowedOrigins({ ...staging, CORS_ALLOWED_ORIGINS: 'https://frontend.example.test/path' }), /without paths/);
});

test('production keeps its existing frontend origin and explicit HTTPS additions', () => {
  assert.deepEqual([...buildAllowedOrigins({
    NODE_ENV: 'production',
    CORS_ALLOWED_ORIGINS: 'https://extra.example.test',
  })], ['https://carping.learncraft.in', 'https://extra.example.test']);
});

test('local development retains its localhost origins', () => {
  const allowed = buildAllowedOrigins({ NODE_ENV: 'development' });
  assert.equal(allowed.has('http://localhost:5173'), true);
  assert.equal(allowed.has('http://127.0.0.1:3000'), true);
});
