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
serverApp.use('/webhook', createMetaWebhookRouter());
const server = serverApp.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Local webhook test server failed to bind.');

after(async () => {
  if (previousSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
  else process.env.META_WHATSAPP_APP_SECRET = previousSecret;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('inbound WhatsApp callbacks are explicitly marked unsupported and not counted as processed', async () => {
  const secret = 'unit-test-meta-app-secret';
  process.env.META_WHATSAPP_APP_SECRET = secret;
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { messages: [{ id: 'wamid.unit-test' }] } }] }],
  });
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  const response = await fetch(`http://127.0.0.1:${address.port}/webhook/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true,
    processed: 0,
    unsupportedInboundMessages: true,
  });
});
