import assert from 'node:assert/strict';
import test from 'node:test';
import { sendQrNotificationsBestEffort } from './qrNotificationDelivery.ts';
import type { ProviderResult } from '../providers/notificationProviders.ts';

function result(channel: ProviderResult['channel'], detail = 'provider detail with private host'): ProviderResult {
  return { channel, configured: true, mode: 'live', status: 'delivered', detail };
}

test('QR provider failures are best-effort and expose only stable public details', async () => {
  const logged: Array<[string, string]> = [];
  const publicResults = await sendQrNotificationsBestEffort({
    email: async () => { throw new Error('smtp://private-host:465 credentials'); },
    whatsapp: async () => ({ ...result('whatsapp'), status: 'failed', detail: 'Meta raw body' }),
    sms: async () => result('sms'),
  }, (channel, errorType) => logged.push([channel, errorType]));

  assert.deepEqual(logged, [['email', 'Error']]);
  assert.equal(publicResults.email.status, 'failed');
  assert.equal(publicResults.email.detail, 'Notification could not be delivered.');
  assert.equal(publicResults.whatsapp.detail, 'Notification could not be delivered.');
  assert.equal(publicResults.sms.detail, 'Notification sent.');
  const serialized = JSON.stringify(publicResults);
  assert.equal(serialized.includes('private-host'), false);
  assert.equal(serialized.includes('credentials'), false);
  assert.equal(serialized.includes('Meta raw body'), false);
  assert.deepEqual(Object.keys(publicResults.email).sort(), [
    'channel', 'configured', 'detail', 'mode', 'status',
  ]);
});

test('QR provider errors do not reject the committed-alert response flow', async () => {
  let notificationStarted = false;
  const publicResults = await sendQrNotificationsBestEffort({
    email: async () => { notificationStarted = true; throw new Error('provider failure'); },
    whatsapp: async () => result('whatsapp'),
    sms: async () => result('sms'),
  }, () => undefined);
  assert.equal(notificationStarted, true);
  assert.equal(publicResults.email.status, 'failed');
  assert.equal(publicResults.whatsapp.status, 'delivered');
  assert.equal(publicResults.sms.status, 'delivered');
});
