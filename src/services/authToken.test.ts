import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAuthTokenForCurrentClaims,
  reloadAndRefreshAuthToken,
} from './authToken.ts';

test('email verification refreshes the cached ID token after the account reload', async () => {
  let emailVerified = false;
  const forceRefreshCalls: boolean[] = [];
  const user = {
    get emailVerified() {
      return emailVerified;
    },
    async reload() {
      emailVerified = true;
    },
    async getIdToken(forceRefresh?: boolean) {
      forceRefreshCalls.push(Boolean(forceRefresh));
      return forceRefresh ? 'fresh-verified-token' : 'cached-unverified-token';
    },
  };

  const token = await reloadAndRefreshAuthToken(user as never);

  assert.equal(token, 'fresh-verified-token');
  assert.deepEqual(forceRefreshCalls, [true]);
});

test('unverified accounts do not claim a refreshed verified token', async () => {
  const forceRefreshCalls: boolean[] = [];
  const user = {
    emailVerified: false,
    async getIdToken(forceRefresh?: boolean) {
      forceRefreshCalls.push(Boolean(forceRefresh));
      return 'unverified-token';
    },
  };

  assert.equal(await getAuthTokenForCurrentClaims(user as never), 'unverified-token');
  assert.deepEqual(forceRefreshCalls, [false]);
});
