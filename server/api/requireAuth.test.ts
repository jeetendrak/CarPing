import assert from 'node:assert/strict';
import test from 'node:test';
import type { VerifiedUser } from '../configuration/firebaseConfig.ts';
import { createRequireAuth, type AuthedRequest } from './requireAuth.ts';

function responseRecorder() {
  const state: { statusCode?: number; body?: unknown } = {};
  return {
    state,
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; },
  };
}

test('auth middleware derives the conversation owner only from the verified bearer token', async () => {
  const verifiedUser = { uid: 'verified_owner' } as VerifiedUser;
  const req = {
    headers: { authorization: 'Bearer valid-token' },
    query: { ownerId: 'attacker_uid' },
    body: { ownerUid: 'attacker_uid' },
  } as unknown as AuthedRequest;
  const res = responseRecorder();
  let verifiedToken = '';
  let calledNext = false;

  await createRequireAuth(async (token) => {
    verifiedToken = token;
    return verifiedUser;
  })(req, res as never, () => { calledNext = true; });

  assert.equal(verifiedToken, 'valid-token');
  assert.equal(req.user?.uid, 'verified_owner');
  assert.equal(req.idToken, 'valid-token');
  assert.equal(calledNext, true);
  assert.equal(res.state.statusCode, undefined);
});

test('auth middleware rejects missing and invalid tokens before protected handlers run', async () => {
  for (const authorization of [undefined, 'Bearer invalid-token']) {
    const req = { headers: { authorization } } as unknown as AuthedRequest;
    const res = responseRecorder();
    let calledNext = false;
    await createRequireAuth(async () => { throw new Error('invalid token'); })(
      req,
      res as never,
      () => { calledNext = true; },
    );
    assert.equal(calledNext, false);
    assert.equal(res.state.statusCode, 401);
  }
});
