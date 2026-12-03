import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { WhatsAppNotificationProvider } from './notificationProviders.ts';

const previousToken = process.env.WHATSAPP_API_TOKEN;
const previousPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

after(() => {
  if (previousToken === undefined) delete process.env.WHATSAPP_API_TOKEN;
  else process.env.WHATSAPP_API_TOKEN = previousToken;
  if (previousPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  else process.env.WHATSAPP_PHONE_NUMBER_ID = previousPhoneId;
});

test('configured WhatsApp credentials do not claim queued delivery before Cloud API is implemented', async () => {
  process.env.WHATSAPP_API_TOKEN = 'unit-test-only-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = 'unit-test-phone-id';
  const result = await WhatsAppNotificationProvider.send({
    alertId: 'alert_test',
    vehicleLabel: 'Test vehicle',
    issueCategory: 'test',
    urgency: 'low',
    timestamp: new Date(0).toISOString(),
    dashboardLink: '/dashboard/alerts',
  });
  assert.equal(result.configured, true);
  assert.equal(result.mode, 'unimplemented');
  assert.equal(result.status, 'unavailable');
  assert.match(result.detail, /not implemented/i);
});
