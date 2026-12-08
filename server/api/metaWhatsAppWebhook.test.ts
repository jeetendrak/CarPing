import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { once } from 'node:events';
import { after, test } from 'node:test';
import { createMetaWebhookRouter } from './metaWebhookRoutes.ts';

const previousSecret = process.env.META_WHATSAPP_APP_SECRET;
const secret = 'meta-webhook-test-secret-only';
process.env.META_WHATSAPP_APP_SECRET = secret;
const bindingRequests: Array<{ providerId: string; senderPhone: string }> = [];
const sends: Array<{ conversationId: string; ownerUid: string; input: { message: string; idempotencyKey: string } }> = [];
const seenInboundKeys = new Set<string>();
let isBound = true;
const app = express();
app.use(express.json({ verify: (request, _response, body) => {
  (request as express.Request & { rawBody?: Buffer }).rawBody = body;
} }));
app.use('/webhook', createMetaWebhookRouter({
  async resolveReplyBinding(params) {
    bindingRequests.push(params);
    return isBound ? { ownerUid: 'owner_from_server_binding', conversationId: 'conv_from_server_binding' } : null;
  },
  async sendOwnerMessage(conversationId, verifiedOwnerUid, input) {
    sends.push({ conversationId, ownerUid: verifiedOwnerUid, input });
    const duplicate = seenInboundKeys.has(input.idempotencyKey);
    seenInboundKeys.add(input.idempotencyKey);
    return { duplicate };
  },
}));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Webhook test server failed to bind.');
const port = address.port;

after(async () => {
  if (previousSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
  else process.env.META_WHATSAPP_APP_SECRET = previousSecret;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

async function post(bodyValue: unknown) {
  const body = JSON.stringify(bodyValue);
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  return fetch(`http://127.0.0.1:${port}/webhook/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body,
  });
}

function inbound(overrides: Record<string, unknown> = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { messages: [{
      id: 'wamid.inbound-1', from: '919876543210', type: 'text',
      context: { id: 'wamid.outbound-template-1' },
      text: { body: 'I am moving the car.' },
      ...overrides,
    }] } }] }],
  };
}

test('bound inbound WhatsApp replies use the server binding, canonical owner identity and stable dedupe key', async () => {
  isBound = true;
  seenInboundKeys.clear();
  const response = await post(inbound({ ownerId: 'attacker_owner', conversationId: 'attacker_conversation' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true, processed: 1, inboundProcessed: 1, inboundRejected: 0, duplicateInbound: 0,
  });
  assert.deepEqual(bindingRequests.at(-1), {
    providerId: 'wamid.outbound-template-1', senderPhone: '+919876543210',
  });
  assert.equal(sends.at(-1)?.ownerUid, 'owner_from_server_binding');
  assert.equal(sends.at(-1)?.conversationId, 'conv_from_server_binding');
  assert.equal(sends.at(-1)?.input.message, 'I am moving the car.');
  assert.match(sends.at(-1)!.input.idempotencyKey, /^[a-f0-9]{64}$/);
});

test('unbound or unsupported inbound messages are acknowledged without creating conversations', async () => {
  isBound = false;
  const before = sends.length;
  const response = await post(inbound());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true, processed: 0, inboundProcessed: 0, inboundRejected: 1, duplicateInbound: 0,
  });
  const unsupported = await post(inbound({ type: 'image', text: undefined }));
  assert.equal(unsupported.status, 200);
  const data = await unsupported.json() as { inboundRejected: number };
  assert.equal(data.inboundRejected, 1);
  assert.equal(sends.length, before);
});

test('duplicate inbound provider IDs are passed through the same stable message idempotency key', async () => {
  isBound = true;
  seenInboundKeys.clear();
  const body = inbound();
  const first = await post(body);
  const firstKey = sends.at(-1)?.input.idempotencyKey;
  assert.equal((await first.json() as { duplicateInbound: number }).duplicateInbound, 0);
  const second = await post(body);
  assert.equal(sends.at(-1)?.input.idempotencyKey, firstKey);
  assert.equal((await second.json() as { duplicateInbound: number }).duplicateInbound, 1);
});
