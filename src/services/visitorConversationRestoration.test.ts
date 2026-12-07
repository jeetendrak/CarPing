import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consumeRestorationEventReference,
  createVisitorConversationRestorationClient,
} from './visitorConversationRestoration.ts';

function historyState() {
  return {
    state: { marker: true },
    calls: [] as Array<{ state: unknown; title: string; url: string }>,
    replaceState(state: unknown, title: string, url?: string | URL | null) {
      this.calls.push({ state, title, url: String(url) });
    },
  };
}

test('valid restoration event fragment is consumed and removed immediately', () => {
  const history = historyState();
  const result = consumeRestorationEventReference({
    hash: `#event=${'a'.repeat(43)}`,
    pathname: '/conversation/restore',
    search: '?source=push',
    history,
  });
  assert.equal(result.eventReference, 'a'.repeat(43));
  assert.equal(result.error, null);
  assert.deepEqual(history.calls, [{
    state: { marker: true }, title: '', url: '/conversation/restore?source=push',
  }]);
  assert.equal(history.calls[0].url.includes('event='), false);
});

test('missing, malformed, oversized, or extra fragment values are rejected and cleared', () => {
  for (const hash of ['', '#event=bad', `#event=${'a'.repeat(44)}`, `#event=${'a'.repeat(43)}&x=1`]) {
    const history = historyState();
    const result = consumeRestorationEventReference({
      hash, pathname: '/conversation/restore', search: '', history,
    });
    assert.equal(result.eventReference, null);
    assert.equal(result.error, hash ? 'invalid' : 'missing');
    assert.equal(history.calls.length, 1);
    assert.equal(history.calls[0].url, '/conversation/restore');
  }
});

test('exchange sends the event and subscription only in a bounded JSON request', async () => {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const grant = `${'g'.repeat(80)}.${'h'.repeat(43)}`;
  const client = createVisitorConversationRestorationClient({
    async request(path, init) {
      calls.push({ path, init });
      return Response.json({ grant, expiresAt: Date.now() + 60_000 });
    },
  });
  const subscription = {
    endpoint: 'https://push.example.test/sub',
    toJSON: () => ({ endpoint: 'https://push.example.test/sub', keys: { p256dh: 'p', auth: 'a' } }),
  };
  const reference = 'b'.repeat(43);
  await client.exchange(reference, subscription);
  assert.equal(calls[0].path, '/api/visitor-push/restoration/exchange');
  assert.equal(calls[0].path.includes(reference), false);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    eventReference: reference, subscription: subscription.toJSON(),
  });
});

test('history carries grant only in Authorization header and never in URL or storage', async () => {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const client = createVisitorConversationRestorationClient({
    async request(path, init) {
      calls.push({ path, init });
      return Response.json({ conversation: { conversationId: 'conv_1', status: 'active' }, messages: [] });
    },
  });
  const grant = `${'g'.repeat(80)}.${'h'.repeat(43)}`;
  await client.history(grant);
  assert.equal(calls[0].path.includes(grant), false);
  assert.equal(calls[0].path.includes('grant='), false);
  assert.equal(new Headers(calls[0].init?.headers).get('Authorization'), `CarPing-Restoration ${grant}`);
  assert.equal(calls[0].init?.method, undefined);
});
