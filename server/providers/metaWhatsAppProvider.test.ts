import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  buildMetaWhatsAppTemplatePayload,
  readMetaWhatsAppProviderConfig,
  sendMetaWhatsAppTemplate,
  type MetaWhatsAppProviderConfig,
} from './metaWhatsAppProvider.ts';

const previousRecipientSecret = process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = 'unit-test-recipient-hmac-secret-long-enough';
after(() => {
  if (previousRecipientSecret === undefined) delete process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
  else process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = previousRecipientSecret;
});

const config: MetaWhatsAppProviderConfig = {
  accessToken: 'mock-sandbox-token',
  phoneNumberId: '12345678901',
  graphApiVersion: 'v99.0',
  templateName: 'carping_qr_alert',
  templateLanguage: 'en',
  sandboxPhoneNumberIds: ['12345678901'],
};
const payload = {
  alertId: 'alert_1', vehicleLabel: 'Blue Car', issueCategory: 'Driveway blocked',
  urgency: 'high', timestamp: '2026-12-08T00:00:00.000Z', dashboardLink: '/dashboard/alerts',
  whatsappNumber: '+919876543210',
};

test('approved template payload uses configured template and bounded body parameters', () => {
  assert.deepEqual(buildMetaWhatsAppTemplatePayload(
    '+919876543210', payload, 'carping_qr_alert', 'en',
  ), {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '+919876543210', type: 'template',
    template: {
      name: 'carping_qr_alert', language: { code: 'en' }, components: [{
        type: 'body', parameters: [
          { type: 'text', text: 'Blue Car' },
          { type: 'text', text: 'Driveway blocked' },
          { type: 'text', text: 'high' },
          { type: 'text', text: '/dashboard/alerts' },
        ],
      }],
    },
  });
});

test('sandbox config requires explicit sandbox mode and all server-only fields', () => {
  const secret = 'unit-test-recipient-hmac-secret-long-enough';
  assert.equal(readMetaWhatsAppProviderConfig({
    NODE_ENV: 'test', META_WHATSAPP_MODE: 'sandbox', WHATSAPP_API_TOKEN: 'mock',
    WHATSAPP_PHONE_NUMBER_ID: '12345678901', META_WHATSAPP_GRAPH_API_VERSION: 'v99.0',
    META_WHATSAPP_TEMPLATE_NAME: 'carping_qr_alert', META_WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS: '12345678901', META_WHATSAPP_RECIPIENT_HMAC_SECRET: secret,
  })?.templateName, 'carping_qr_alert');
  assert.equal(readMetaWhatsAppProviderConfig({
    NODE_ENV: 'production', META_WHATSAPP_MODE: 'sandbox', WHATSAPP_API_TOKEN: 'mock',
    WHATSAPP_PHONE_NUMBER_ID: '12345678901', META_WHATSAPP_GRAPH_API_VERSION: 'v99.0',
    META_WHATSAPP_TEMPLATE_NAME: 'carping_qr_alert', META_WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS: '12345678901', META_WHATSAPP_RECIPIENT_HMAC_SECRET: secret,
  }), null);
  assert.equal(readMetaWhatsAppProviderConfig({
    NODE_ENV: 'test', META_WHATSAPP_MODE: 'sandbox', WHATSAPP_API_TOKEN: 'mock',
    WHATSAPP_PHONE_NUMBER_ID: '12345678901', META_WHATSAPP_GRAPH_API_VERSION: 'v99.0',
    META_WHATSAPP_TEMPLATE_NAME: 'carping_qr_alert', META_WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS: '', META_WHATSAPP_RECIPIENT_HMAC_SECRET: secret,
  }), null);
  assert.equal(readMetaWhatsAppProviderConfig({
    NODE_ENV: 'test', META_WHATSAPP_MODE: 'sandbox', WHATSAPP_API_TOKEN: 'mock',
    WHATSAPP_PHONE_NUMBER_ID: '12345678901', META_WHATSAPP_GRAPH_API_VERSION: 'v99.0',
    META_WHATSAPP_TEMPLATE_NAME: 'carping_qr_alert', META_WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS: '99999999999', META_WHATSAPP_RECIPIENT_HMAC_SECRET: secret,
  }), null);
  assert.equal(readMetaWhatsAppProviderConfig({
    NODE_ENV: 'test', WHATSAPP_API_TOKEN: 'mock', WHATSAPP_PHONE_NUMBER_ID: '12345678901',
  }), null);
});

test('send reports accepted only when Meta returns a provider message ID', async () => {
  let requestUrl = '';
  let requestBody = '';
  const sent = await sendMetaWhatsAppTemplate(payload, {
    config,
    fetchImpl: async (input, init) => {
      requestUrl = String(input);
      requestBody = String(init?.body);
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.mock-accepted' }] }), { status: 200 });
    },
  });
  assert.match(requestUrl, /graph\.facebook\.com\/v99\.0\/12345678901\/messages$/);
  assert.equal(JSON.parse(requestBody).to, '+919876543210');
  assert.equal(sent.result.status, 'accepted');
  assert.equal(sent.providerMessageId, 'wamid.mock-accepted');
});

test('missing recipient, provider rejection and timeout never claim delivery', async () => {
  const missing = await sendMetaWhatsAppTemplate({ ...payload, whatsappNumber: '' }, { config });
  assert.equal(missing.result.status, 'unavailable');

  const rejected = await sendMetaWhatsAppTemplate(payload, {
    config, fetchImpl: async () => new Response(JSON.stringify({ error: 'private provider error' }), { status: 400 }),
  });
  assert.equal(rejected.result.status, 'failed');
  assert.equal(rejected.result.detail.includes('private provider error'), false);

  const timeout = await sendMetaWhatsAppTemplate(payload, {
    config, fetchImpl: async () => { const error = new Error('timeout'); error.name = 'AbortError'; throw error; },
  });
  assert.equal(timeout.result.status, 'unavailable');
  assert.match(timeout.result.detail, /outcome is unknown/i);
});

test('template parameters enforce the fixed name, language, count and value contract before fetch', async () => {
  let calls = 0;
  const invalidPayloads = [
    { ...payload, vehicleLabel: '' },
    { ...payload, issueCategory: '   ' },
    { ...payload, urgency: 'urgent' },
    { ...payload, dashboardLink: 'https://attacker.example' },
    { ...payload, vehicleLabel: 'bad\nvalue' },
  ];
  for (const invalid of invalidPayloads) {
    const result = await sendMetaWhatsAppTemplate(invalid, {
      config, fetchImpl: async () => { calls += 1; return new Response('{}'); },
    });
    assert.equal(result.result.status, 'unavailable');
  }
  assert.equal(calls, 0);
  assert.throws(() => buildMetaWhatsAppTemplatePayload(
    '+919876543210', payload, 'other_template', 'en',
  ));
  assert.throws(() => buildMetaWhatsAppTemplatePayload(
    '+919876543210', payload, 'carping_qr_alert', 'hi',
  ));
});
