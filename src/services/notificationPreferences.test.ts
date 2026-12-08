import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultNotificationPreferences,
  preserveNotificationPreferences,
} from './notificationPreferences.ts';

test('registration and fallback defaults never opt owners into SMS or WhatsApp', () => {
  assert.deepEqual(defaultNotificationPreferences(), {
    inAppAlerts: true,
    emailAlerts: true,
    smsAlerts: false,
    whatsappAlerts: false,
  });
});

test('preference normalization preserves saved opt-ins and opt-outs independently', () => {
  assert.deepEqual(preserveNotificationPreferences({
    inAppAlerts: false,
    emailAlerts: false,
    smsAlerts: true,
    whatsappAlerts: false,
  }), {
    inAppAlerts: false,
    emailAlerts: false,
    smsAlerts: true,
    whatsappAlerts: false,
  });
  assert.deepEqual(preserveNotificationPreferences({ whatsappAlerts: true }), {
    inAppAlerts: true,
    emailAlerts: true,
    smsAlerts: false,
    whatsappAlerts: true,
  });
});
