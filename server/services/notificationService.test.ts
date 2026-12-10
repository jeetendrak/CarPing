import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MaskedCallingProvider, type NotificationPayload } from '../providers/notificationProviders.ts';
import {
  MASKED_CALL_ALERT_MAX_AGE_MS,
  maskedCallAlertRejection,
  sendMockMessage,
  sendNotification,
  simulateMaskedCall,
  notificationModeIsMock,
} from './notificationService.ts';

const payload: NotificationPayload = {
  alertId: 'alert_unit_01', tagId: 'tag_unit_01', ownerId: 'owner_unit_01',
  vehicleLabel: 'Blue Car', issueCategory: 'Lights on', urgency: 'normal',
  timestamp: '2026-12-01T00:00:00.000Z', dashboardLink: '/dashboard/alerts',
  recipientPhone: '+919876543210', whatsappNumber: '+919876543210',
  message: 'This user supplied body must never become a free-form provider message.',
};

const configKeys = [
  'CARPING_NOTIFICATION_MODE', 'META_WHATSAPP_PHONE_NUMBER_ID', 'META_WHATSAPP_API_VERSION',
  'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_ALERT_TEMPLATE', 'META_WHATSAPP_LANGUAGE',
  'MSG91_AUTH_KEY', 'MSG91_SENDER_ID', 'MSG91_SMS_TEMPLATE_ID', 'MSG91_DLT_TEMPLATE_ID',
] as const;

async function withMockConfig(run: () => Promise<void>): Promise<void> {
  const old = new Map(configKeys.map((key) => [key, process.env[key]]));
  process.env.CARPING_NOTIFICATION_MODE = 'mock';
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = '1234567890';
  process.env.META_WHATSAPP_API_VERSION = 'v23.0';
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-only-token';
  process.env.META_WHATSAPP_ALERT_TEMPLATE = 'carping_vehicle_alert';
  process.env.META_WHATSAPP_LANGUAGE = 'en_US';
  process.env.MSG91_AUTH_KEY = 'test-only-auth-key';
  process.env.MSG91_SENDER_ID = 'CARPNG';
  process.env.MSG91_SMS_TEMPLATE_ID = 'flow_template_123';
  process.env.MSG91_DLT_TEMPLATE_ID = '1234567890123456';
  try { await run(); }
  finally {
    for (const key of configKeys) {
      const value = old.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('notification service defaults to mock mode and reports simulated, never delivered', async () => {
  await withMockConfig(async () => {
    assert.equal(notificationModeIsMock(), true);
    const result = await sendMockMessage('whatsapp', payload, async (record) => ({ created: true, status: record.status }));
    assert.equal(result.mode, 'mock');
    assert.equal(result.status, 'simulated');
    assert.match(result.detail, /no provider request was made/i);
    assert.notEqual(result.status, 'delivered');
  });
});

test('notification service selects providers, rejects unsupported names, and deduplicates stable alert IDs', async () => {
  await withMockConfig(async () => {
    const result = await sendNotification('sms', payload, async (record) => ({ created: false, status: record.status }));
    assert.equal(result.channel, 'sms');
    assert.match(result.detail, /already recorded/i);
    const unsupported = await sendNotification('provider-from-client', payload);
    assert.equal(unsupported.status, 'unavailable');
    assert.match(unsupported.detail, /Unsupported/);
  });
});

test('notification service returns safe unavailable status when template configuration or persistence fails', async () => {
  await withMockConfig(async () => {
    delete process.env.MSG91_DLT_TEMPLATE_ID;
    const invalid = await sendMockMessage('sms', payload, async (record) => ({ created: true, status: record.status }));
    assert.equal(invalid.status, 'unavailable');
    assert.doesNotMatch(invalid.detail, /test-only-auth-key/);

    process.env.MSG91_DLT_TEMPLATE_ID = '1234567890123456';
    const failedPersistence = await sendMockMessage('sms', payload, async () => { throw new Error('secret-bearing storage failure'); });
    assert.equal(failedPersistence.status, 'unavailable');
    assert.doesNotMatch(failedPersistence.detail, /secret-bearing/);
  });
});

test('notification adapters make no provider network request while preparing mock notifications', async () => {
  await withMockConfig(async () => {
    const originalFetch = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = (async () => { attempts += 1; throw new Error('network call'); }) as typeof fetch;
    try {
      await sendMockMessage('whatsapp', payload, async (record) => ({ created: true, status: record.status }));
      await sendMockMessage('sms', payload, async (record) => ({ created: true, status: record.status }));
      assert.equal(attempts, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('masked call simulation records consent as unverified and never attempts provider transport', async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = (async () => { attempts += 1; throw new Error('network call'); }) as typeof fetch;
  try {
    const result = await simulateMaskedCall({
      alertId: 'alert_unit_call_01', tagId: 'tag_unit_01', ownerId: 'owner_unit_01',
      visitorPhone: '+919876543210',
    }, async (record) => {
      assert.equal(record.participantConsentStatus, 'unverified');
      assert.equal('recipientPhone' in record, false);
      return { created: true, status: record.status };
    });
    assert.equal(result.status, 'simulated');
    assert.equal(result.consentVerification, 'required');
    assert.match(result.message, /no call was placed/i);
    assert.equal(attempts, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mock-only Exotel is not configured for real delivery', () => {
  assert.equal(MaskedCallingProvider.isConfigured(), false);
  assert.deepEqual(MaskedCallingProvider.getStatus(), {
    configured: false,
    mode: 'mock',
    provider: 'exotel',
  });
});

test('masked call alert eligibility binds tag and owner and enforces state and 15-minute freshness', () => {
  const now = Date.now();
  const alert = { tagId: 'tag_1', ownerId: 'owner_1', status: 'new', createdAt: new Date(now - 1000) };
  assert.equal(maskedCallAlertRejection(alert, 'tag_1', 'owner_1', now), null);
  assert.equal(maskedCallAlertRejection({ ...alert, status: 'in_progress' }, 'tag_1', 'owner_1', now), null);
  assert.equal(maskedCallAlertRejection({ ...alert, createdAt: new Date(now - MASKED_CALL_ALERT_MAX_AGE_MS) }, 'tag_1', 'owner_1', now), null);
  assert.equal(maskedCallAlertRejection(alert, 'tag_2', 'owner_1', now), 'mismatch');
  assert.equal(maskedCallAlertRejection(alert, 'tag_1', 'owner_2', now), 'mismatch');
  assert.equal(maskedCallAlertRejection({ ...alert, status: 'resolved' }, 'tag_1', 'owner_1', now), 'ineligible');
  assert.equal(maskedCallAlertRejection({ ...alert, createdAt: new Date(now - MASKED_CALL_ALERT_MAX_AGE_MS - 1) }, 'tag_1', 'owner_1', now), 'stale');
  assert.equal(maskedCallAlertRejection({ ...alert, createdAt: 'invalid' }, 'tag_1', 'owner_1', now), 'stale');
});
