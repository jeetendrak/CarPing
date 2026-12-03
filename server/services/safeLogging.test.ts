import assert from 'node:assert/strict';
import test from 'node:test';
import { safeErrorSummary, safeRequestRoute } from './safeLogging.ts';

test('safe request logging redacts visitor and QR capabilities and drops query strings', () => {
  const capability = 'a'.repeat(48);
  const route = safeRequestRoute(`/api/conversation/${capability}/messages?cursor=private`);
  assert.equal(route, '/api/conversation/:redacted/messages');
  assert.equal(route.includes(capability), false);
  assert.equal(safeRequestRoute(`/api/scan/${capability}/alert`), '/api/scan/:redacted/alert');
});

test('safe error logging excludes messages, stacks and credential-like details', () => {
  const secret = 'visitor-token-or-provider-secret';
  const error = Object.assign(new Error(secret), {
    stack: `${secret}\nstack details`,
    code: 'FIRESTORE_UNAVAILABLE',
  });
  const summary = JSON.stringify(safeErrorSummary(error));
  assert.equal(summary.includes(secret), false);
  assert.equal(summary.includes('stack'), false);
  assert.equal(summary, '{"name":"Error","code":"FIRESTORE_UNAVAILABLE"}');
});
