import assert from 'node:assert/strict';
import test from 'node:test';
import { invokeStagingRedisDiagnostic } from './stagingRedisDiagnostic.ts';

test('staging browser helper refuses to run without the current authenticated user', async () => {
  let requestCount = 0;
  await assert.rejects(
    invokeStagingRedisDiagnostic(null, async () => { requestCount += 1; return {}; }),
    /Sign in to the staging app as a Super Admin first/,
  );
  assert.equal(requestCount, 0);
});

test('staging browser helper obtains the ID token in memory and returns only the API result', async () => {
  let tokenCalls = 0;
  const result = await invokeStagingRedisDiagnostic(
    { async getIdToken() { tokenCalls += 1; return 'ephemeral-id-token'; } },
    async (idToken) => {
      assert.equal(idToken, 'ephemeral-id-token');
      return { passed: true, checks: { counterSequence: true } };
    },
  );

  assert.equal(tokenCalls, 1);
  assert.deepEqual(result, { passed: true, checks: { counterSequence: true } });
  assert.equal(JSON.stringify(result).includes('ephemeral-id-token'), false);
});
