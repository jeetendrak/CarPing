import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { once } from 'node:events';
import { after, test } from 'node:test';
import { createMetaWebhookRouter } from './metaWebhookRoutes.ts';

const previousSecret = process.env.META_WHATSAPP_APP_SECRET;
const serverApp = express();
serverApp.use(express.json({ verify: (req, _res, body) => {
  (req as express.Request & { rawBody?: Buffer }).rawBody = body;
} }));
serverApp.use('/webhook', createMetaWebhookRouter({
  resolveReplyBinding: async () => null,
  sendOwnerMessage: async () => { throw new Error('Unbound sender must not create a message.'); },
}));
const server = serverApp.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Local webhook test server failed to bind.');
const webhookPort = address.port;

after(async () => {
  if (previousSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
  else process.env.META_WHATSAPP_APP_SECRET = previousSecret;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('unbound inbound WhatsApp messages are rejected without message creation', async () => {
  const secret = 'unit-test-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = secret;
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { messages: [{ id: 'wamid.unit-test', from: '919876543210', type: 'text', text: { body: 'Hi' } }] } }] }],
  });
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  const response = await fetch(`http://127.0.0.1:${webhookPort}/webhook/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true,
    processed: 0,
    inboundProcessed: 0,
    inboundRejected: 1,
    duplicateInbound: 0,
  });
});

async function postMetaWebhook(body: string, signature?: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };

  if (signature) {
    headers['x-hub-signature-256'] = signature;
  }

  return fetch(`http://127.0.0.1:${webhookPort}/webhook/`, {
    method: 'POST',
    headers,
    body,
  });
}

function createMetaSignature(body: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

test('GET verification accepts a valid subscription token and returns the challenge', async () => {
  const previousToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'unit-test-verify-token';

  try {
    const query = new URLSearchParams({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'unit-test-verify-token',
      'hub.challenge': 'unit-test-challenge',
    });

    const response = await fetch(
      `http://127.0.0.1:${address.port}/webhook/?${query}`
    );

    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'unit-test-challenge');
  } finally {
    if (previousToken === undefined) {
      delete process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    } else {
      process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = previousToken;
    }
  }
});

test('GET verification rejects an invalid subscription token', async () => {
  const previousToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'unit-test-verify-token';

  try {
    const query = new URLSearchParams({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'wrong-token',
      'hub.challenge': 'unit-test-challenge',
    });

    const response = await fetch(
      `http://127.0.0.1:${address.port}/webhook/?${query}`
    );

    assert.equal(response.status, 403);
  } finally {
    if (previousToken === undefined) {
      delete process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    } else {
      process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = previousToken;
    }
  }
});

test('GET verification rejects an empty challenge', async () => {
  const previousToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'unit-test-verify-token';

  try {
    const query = new URLSearchParams({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'unit-test-verify-token',
    });

    const response = await fetch(
      `http://127.0.0.1:${address.port}/webhook/?${query}`
    );

    assert.equal(response.status, 400);
  } finally {
    if (previousToken === undefined) {
      delete process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    } else {
      process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN = previousToken;
    }
  }
});

test('POST rejects callbacks without a signature', async () => {
  process.env.META_WHATSAPP_APP_SECRET = 'unit-test-meta-app-secret';

  const response = await postMetaWebhook(
    JSON.stringify({ object: 'whatsapp_business_account', entry: [] })
  );

  assert.equal(response.status, 401);
});

test('POST rejects callbacks with an invalid signature', async () => {
  process.env.META_WHATSAPP_APP_SECRET = 'unit-test-meta-app-secret';

  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [],
  });

  const response = await postMetaWebhook(
    body,
    'sha256=invalid-signature'
  );

  assert.equal(response.status, 401);
});

test('POST rejects a correctly signed but malformed callback payload', async () => {
  const secret = 'unit-test-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = secret;

  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: 'invalid-entry',
  });

  const response = await postMetaWebhook(
    body,
    createMetaSignature(body, secret)
  );

  assert.equal(response.status, 400);
});
