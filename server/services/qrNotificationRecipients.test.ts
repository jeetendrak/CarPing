import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveQrNotificationRecipients } from './qrNotificationRecipients.ts';

test('resolves only valid private-profile recipients and normalizes phone fields', () => {
  assert.deepEqual(resolveQrNotificationRecipients({
    email: 'owner@example.com',
    phone: '09876543210',
    whatsappNumber: '+1 (202) 555-0100',
    preferences: { emailAlerts: true, smsAlerts: true, whatsappAlerts: false },
  }), {
    recipientEmail: 'owner@example.com',
    recipientPhone: '+919876543210',
    whatsappNumber: '+12025550100',
    enabled: { email: true, sms: true, whatsapp: false },
  });
});

test('missing or invalid contact details are omitted without enabling SMS or WhatsApp', () => {
  assert.deepEqual(resolveQrNotificationRecipients({
    email: 'bad-email',
    phone: '12345',
    whatsappNumber: 'not a number',
    preferences: {},
  }), {
    enabled: { email: true, sms: false, whatsapp: false },
  });
});

test('each saved notification preference is enforced independently', () => {
  const resolved = resolveQrNotificationRecipients({
    email: 'owner@example.com', phone: '9876543210', whatsappNumber: '9123456789',
    preferences: { emailAlerts: false, smsAlerts: true, whatsappAlerts: true },
  });
  assert.deepEqual(resolved.enabled, { email: false, sms: true, whatsapp: true });
});
