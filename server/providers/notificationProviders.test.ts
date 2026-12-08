import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { SMSNotificationProvider, WhatsAppNotificationProvider } from './notificationProviders.ts';

const previousToken = process.env.WHATSAPP_API_TOKEN;
const previousPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
const previousMode = process.env.META_WHATSAPP_MODE;
const previousVersion = process.env.META_WHATSAPP_GRAPH_API_VERSION;
const previousTemplate = process.env.META_WHATSAPP_TEMPLATE_NAME;
const previousLanguage = process.env.META_WHATSAPP_TEMPLATE_LANGUAGE;
const previousSmsApiKey = process.env.SMS_PROVIDER_API_KEY;

after(() => {
  if (previousToken === undefined) delete process.env.WHATSAPP_API_TOKEN;
  else process.env.WHATSAPP_API_TOKEN = previousToken;
  if (previousPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  else process.env.WHATSAPP_PHONE_NUMBER_ID = previousPhoneId;
  if (previousMode === undefined) delete process.env.META_WHATSAPP_MODE;
  else process.env.META_WHATSAPP_MODE = previousMode;
  if (previousVersion === undefined) delete process.env.META_WHATSAPP_GRAPH_API_VERSION;
  else process.env.META_WHATSAPP_GRAPH_API_VERSION = previousVersion;
  if (previousTemplate === undefined) delete process.env.META_WHATSAPP_TEMPLATE_NAME;
  else process.env.META_WHATSAPP_TEMPLATE_NAME = previousTemplate;
  if (previousLanguage === undefined) delete process.env.META_WHATSAPP_TEMPLATE_LANGUAGE;
  else process.env.META_WHATSAPP_TEMPLATE_LANGUAGE = previousLanguage;
  if (previousSmsApiKey === undefined) delete process.env.SMS_PROVIDER_API_KEY;
  else process.env.SMS_PROVIDER_API_KEY = previousSmsApiKey;
});

test('configured SMS credentials do not report queued delivery without an implemented sender', async () => {
  process.env.SMS_PROVIDER_API_KEY = 'unit-test-only-key';
  const result = await SMSNotificationProvider.send({
    alertId: 'alert_test',
    vehicleLabel: 'Test vehicle',
    issueCategory: 'test',
    urgency: 'low',
    timestamp: new Date(0).toISOString(),
    dashboardLink: '/dashboard/alerts',
    recipientPhone: '+919876543210',
  });
  assert.equal(result.configured, true);
  assert.equal(result.mode, 'unimplemented');
  assert.equal(result.status, 'unavailable');
  assert.match(result.detail, /not implemented/i);
});

test('WhatsApp provider reports unavailable when sandbox configuration is incomplete', async () => {
  delete process.env.WHATSAPP_API_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.META_WHATSAPP_MODE;
  delete process.env.META_WHATSAPP_GRAPH_API_VERSION;
  delete process.env.META_WHATSAPP_TEMPLATE_NAME;
  delete process.env.META_WHATSAPP_TEMPLATE_LANGUAGE;
  const result = await WhatsAppNotificationProvider.send({
    alertId: 'alert_test',
    vehicleLabel: 'Test vehicle',
    issueCategory: 'test',
    urgency: 'low',
    timestamp: new Date(0).toISOString(),
    dashboardLink: '/dashboard/alerts',
    recipientPhone: '+919876543210',
  });
  assert.equal(result.configured, false);
  assert.equal(result.mode, 'unconfigured');
  assert.equal(result.status, 'unavailable');
  assert.match(result.detail, /not fully configured/i);
});
