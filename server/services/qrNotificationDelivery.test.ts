import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sendQrNotificationsBestEffort,
  sendQrNotificationsForNewAlert,
} from './qrNotificationDelivery.ts';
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

test('disabled channels are skipped without invoking providers and missing recipients stay unavailable', async () => {
  const attempts: string[] = [];
  const statuses = await sendQrNotificationsBestEffort({
    email: async () => { attempts.push('email'); return result('email'); },
    whatsapp: async () => { attempts.push('whatsapp'); return result('whatsapp'); },
    sms: async () => { attempts.push('sms'); return result('sms'); },
  }, () => undefined, {
    email: { enabled: false, recipientAvailable: true, configured: true },
    whatsapp: { enabled: true, recipientAvailable: false, configured: true },
    sms: { enabled: true, recipientAvailable: true, configured: true },
  });

  assert.deepEqual(attempts, ['sms']);
  assert.equal(statuses.email.status, 'skipped');
  assert.match(statuses.email.detail, /disabled/i);
  assert.equal(statuses.whatsapp.status, 'unavailable');
  assert.equal(statuses.sms.status, 'delivered');
});

test('a replayed initial alert does not dispatch any provider notification again', async () => {
  const attempts: string[] = [];
  const senders = {
    email: async () => { attempts.push('email'); return result('email'); },
    whatsapp: async () => { attempts.push('whatsapp'); return result('whatsapp'); },
    sms: async () => { attempts.push('sms'); return result('sms'); },
  };
  const replayStatuses = await sendQrNotificationsForNewAlert(false, senders);
  assert.deepEqual(attempts, []);
  assert.deepEqual(Object.values(replayStatuses).map((item) => item.status), [
    'skipped', 'skipped', 'skipped',
  ]);
  assert.ok(Object.values(replayStatuses).every((item) => /already processed/.test(item.detail)));

  await sendQrNotificationsForNewAlert(true, senders);
  assert.deepEqual(attempts.sort(), ['email', 'sms', 'whatsapp']);
});
