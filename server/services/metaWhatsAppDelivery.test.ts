import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { deliverMetaWhatsAppAlert } from './metaWhatsAppDelivery.ts';
import type { MetaWhatsAppProviderConfig } from '../providers/metaWhatsAppProvider.ts';

const config: MetaWhatsAppProviderConfig = {
  accessToken: 'mock-token', phoneNumberId: '12345678901', graphApiVersion: 'v99.0',
  templateName: 'carping_qr_alert', templateLanguage: 'en',
  sandboxPhoneNumberIds: ['12345678901'],
};
const previousHmacSecret = process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = 'unit-test-recipient-hmac-secret-long-enough';
after(() => {
  if (previousHmacSecret === undefined) delete process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
  else process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = previousHmacSecret;
});
const input = {
  ownerUid: 'owner_1', conversationId: 'conv_1', alertId: 'alert_1',
  recipient: '+919876543210', enabled: true,
  payload: {
    alertId: 'alert_1', vehicleLabel: 'Blue car', issueCategory: 'Blocked', urgency: 'high',
    timestamp: '2026-12-08T00:00:00.000Z', dashboardLink: '/dashboard/alerts',
  },
};

test('outbound delivery reserves once and persists accepted ID mapping before returning accepted', async () => {
  const order: string[] = [];
  const result = await deliverMetaWhatsAppAlert(input, {
    config,
    reserve: async (reservation) => { order.push(`reserve:${reservation.recipientReference}`); return true; },
    send: async () => { order.push('send'); return {
      providerMessageId: 'wamid.accepted',
      result: { channel: 'whatsapp', configured: true, mode: 'live', status: 'accepted', detail: 'accepted' },
    }; },
    saveAccepted: async ({ providerId }) => { order.push(`mapping:${providerId}`); },
  });
  assert.equal(result.status, 'accepted');
  assert.match(order[0], /^reserve:[a-f0-9]{64}$/);
  assert.deepEqual(order.slice(1), ['send', 'mapping:wamid.accepted']);
  assert.equal(order[0].includes('+919876543210'), false);
});

test('saved opt-out and invalid recipient prevent reservation and provider invocation', async () => {
  let calls = 0;
  const disabled = await deliverMetaWhatsAppAlert({ ...input, enabled: false }, {
    config, reserve: async () => { calls += 1; return true; }, send: async () => { calls += 1; throw new Error(); },
  });
  const invalid = await deliverMetaWhatsAppAlert({ ...input, recipient: 'bad-number' }, {
    config, reserve: async () => { calls += 1; return true; }, send: async () => { calls += 1; throw new Error(); },
  });
  assert.equal(disabled.status, 'skipped');
  assert.equal(invalid.status, 'unavailable');
  assert.equal(calls, 0);
});

test('duplicate notification reservation does not resend an already accepted alert', async () => {
  let sends = 0;
  const result = await deliverMetaWhatsAppAlert(input, {
    config,
    reserve: async () => false,
    readState: async () => ({ status: 'accepted', providerMessageId: 'wamid.prior' }),
    send: async () => { sends += 1; throw new Error('must not send'); },
  });
  assert.equal(result.status, 'accepted');
  assert.equal(sends, 0);
});

test('mapping persistence retries without resending and never claims accepted when it remains unavailable', async () => {
  let sends = 0;
  let mappingAttempts = 0;
  const result = await deliverMetaWhatsAppAlert(input, {
    config,
    reserve: async () => true,
    send: async () => { sends += 1; return {
      providerMessageId: 'wamid.accepted',
      result: { channel: 'whatsapp', configured: true, mode: 'live', status: 'accepted', detail: 'accepted' },
    }; },
    saveAccepted: async () => { mappingAttempts += 1; throw new Error('storage'); },
    saveStatus: async () => undefined,
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(sends, 1);
  assert.equal(mappingAttempts, 3);
});

test('accepted notification retry replays callbacks without reserving or sending again', async () => {
  let sends = 0;
  let replays = 0;
  const result = await deliverMetaWhatsAppAlert(input, {
    config,
    reserve: async () => false,
    readState: async () => ({ status: 'accepted', providerMessageId: 'wamid.recoverable' }),
    replayCallbacks: async (providerId) => { assert.equal(providerId, 'wamid.recoverable'); replays += 1; return 1; },
    send: async () => { sends += 1; throw new Error('must never resend'); },
  });
  assert.equal(result.status, 'accepted');
  assert.equal(replays, 1);
  assert.equal(sends, 0);
});
