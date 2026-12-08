import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, test } from 'node:test';
import {
  applyMetaProviderStatus,
  metaRecipientReference,
  metaNotificationCallbackEventId,
  metaNotificationProviderMapId,
  metaWhatsAppConversationBindingId,
  recordMetaWhatsAppAccepted,
  recoverMetaWhatsAppAccepted,
  replayPendingMetaProviderCallbacks,
  resolveMetaWhatsAppReplyBinding,
  reserveMetaWhatsAppNotification,
  transitionMetaNotificationStatus,
} from './metaNotificationRepository.ts';

const previousRecipientSecret = process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = 'unit-test-recipient-hmac-secret-long-enough';
after(() => {
  if (previousRecipientSecret === undefined) delete process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
  else process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = previousRecipientSecret;
});

test('Meta repository IDs retain the existing generic Meta Firestore contract', () => {
  const providerId = 'wamid.test-message-id';
  const identity = `${providerId}:delivered:1764590400`;
  const hash = (input: string) => crypto.createHash('sha256').update(input).digest('hex');
  assert.equal(metaNotificationProviderMapId(providerId), hash(`meta:${providerId}`));
  assert.equal(metaNotificationCallbackEventId(identity), hash(`meta:${identity}`));
});

function fakeFirestore() {
  const records = new Map<string, Record<string, any>>();
  let transactionQueue = Promise.resolve();
  const ref = (path: string) => ({ path, get: async () => snapshot(path) });
  const snapshot = (path: string) => {
    const data = records.get(path);
    return { exists: !!data, get: (key: string) => data?.[key], data: () => data };
  };
  const db: any = {
    doc: ref,
    runTransaction: (callback: (transaction: any) => Promise<unknown>) => {
      const operation = transactionQueue.then(() => callback({
        get: async (reference: { path: string }) => snapshot(reference.path),
        create: (reference: { path: string }, data: Record<string, any>) => {
          if (records.has(reference.path)) throw new Error('already exists');
          records.set(reference.path, { ...data });
        },
        set: (reference: { path: string }, data: Record<string, any>, options?: { merge?: boolean }) => {
          records.set(reference.path, options?.merge ? { ...records.get(reference.path), ...data } : { ...data });
        },
      }));
      transactionQueue = operation.then(() => undefined, () => undefined);
      return operation;
    },
    collection: (path: string) => {
      const filters: Array<[string, unknown]> = [];
      const query: any = {
        where: (field: string, _operator: string, value: unknown) => { filters.push([field, value]); return query; },
        limit: (_count: number) => query,
        get: async () => ({ docs: [...records.entries()]
          .filter(([key, data]) => key.startsWith(`${path}/`) && filters.every(([field, value]) => data[field] === value))
          .map(([key, data]) => ({ id: key.slice(path.length + 1), data: () => data })) }),
      };
      return query;
    },
  };
  return { db, records };
}

test('Meta outbound reservation, provider mapping and bound conversation are persisted without plaintext recipient', async () => {
  const { db, records } = fakeFirestore();
  const phone = '+919876543210';
  const input = {
    notificationId: 'qr_meta_test', ownerUid: 'owner_test', conversationId: 'conversation_test',
    alertId: 'alert_test', recipientReference: metaRecipientReference(phone), recipientReferenceVersion: 2 as const, templateName: 'qr_alert',
  };
  assert.equal(await reserveMetaWhatsAppNotification(input, db), true);
  assert.equal(await reserveMetaWhatsAppNotification(input, db), false);
  const notification = records.get('notifications/qr_meta_test')!;
  assert.equal(notification.status, 'sending');
  assert.equal(notification.recipientReference, metaRecipientReference(phone));
  assert.equal(JSON.stringify(notification).includes(phone), false);

  await recordMetaWhatsAppAccepted({ notificationId: input.notificationId, providerId: 'wamid.test' }, db);
  const mapping = records.get(`notificationProviderIds/${metaNotificationProviderMapId('wamid.test')}`)!;
  const binding = records.get(`whatsappConversationBindings/${metaWhatsAppConversationBindingId('wamid.test')}`)!;
  assert.equal(mapping.notificationId, input.notificationId);
  assert.equal(binding.ownerUid, input.ownerUid);
  assert.equal(binding.conversationId, input.conversationId);
  assert.equal(JSON.stringify(mapping).includes(phone), false);
  assert.equal(notification.executionMode, 'sandbox');
});

test('early, duplicate and out-of-order Meta callbacks preserve terminal delivery status', async () => {
  const { db, records } = fakeFirestore();
  const providerId = 'wamid.callback-test';
  const notificationId = 'qr_meta_callback_test';
  await reserveMetaWhatsAppNotification({
    notificationId, ownerUid: 'owner_test', conversationId: 'conversation_test', alertId: 'alert_test',
    recipientReference: metaRecipientReference('+919876543210'), recipientReferenceVersion: 2, templateName: 'qr_alert',
  }, db);
  assert.equal(await applyMetaProviderStatus({ providerId, eventIdentity: 'early-delivered', status: 'delivered', safeRawStatus: 'delivered' }, db), 'unmatched');
  await recordMetaWhatsAppAccepted({ notificationId, providerId }, db);
  await replayPendingMetaProviderCallbacks(providerId, db);
  assert.equal(records.get(`notifications/${notificationId}`)?.status, 'delivered');
  assert.equal(await applyMetaProviderStatus({ providerId, eventIdentity: 'early-delivered', status: 'delivered', safeRawStatus: 'delivered' }, db), 'duplicate');
  assert.equal(await applyMetaProviderStatus({ providerId, eventIdentity: 'late-failed', status: 'failed', safeRawStatus: 'failed' }, db), 'updated');
  assert.equal(records.get(`notifications/${notificationId}`)?.status, 'delivered');
});

test('repeated and concurrent acceptance writes cannot regress callback status', async () => {
  const { db, records } = fakeFirestore();
  const providerId = 'wamid.concurrent-test';
  const notificationId = 'qr_meta_concurrent_test';
  await reserveMetaWhatsAppNotification({
    notificationId, ownerUid: 'owner_test', conversationId: 'conversation_test', alertId: 'alert_test',
    recipientReference: metaRecipientReference('+919876543210'), recipientReferenceVersion: 2, templateName: 'qr_alert',
  }, db);
  await recordMetaWhatsAppAccepted({ notificationId, providerId }, db);
  await Promise.all([
    recordMetaWhatsAppAccepted({ notificationId, providerId }, db),
    applyMetaProviderStatus({ providerId, eventIdentity: 'concurrent-delivered', status: 'delivered', safeRawStatus: 'delivered' }, db),
    applyMetaProviderStatus({ providerId, eventIdentity: 'concurrent-read', status: 'read', safeRawStatus: 'read' }, db),
  ]);
  await recordMetaWhatsAppAccepted({ notificationId, providerId }, db);
  assert.equal(records.get(`notifications/${notificationId}`)?.status, 'read');
});

test('legacy recipient references migrate on a valid bound sender match', async () => {
  const { db, records } = fakeFirestore();
  const providerId = 'wamid.legacy-binding';
  const phone = '+919876543210';
  const bindingPath = `whatsappConversationBindings/${metaWhatsAppConversationBindingId(providerId)}`;
  records.set(bindingPath, {
    provider: 'meta', providerId, status: 'active', ownerUid: 'owner_legacy', conversationId: 'conv_legacy',
    recipientReference: crypto.createHash('sha256').update(`carping:meta-whatsapp-recipient:v1\0${phone}`).digest('hex'),
  });
  const binding = await resolveMetaWhatsAppReplyBinding({ providerId, senderPhone: phone }, db);
  assert.deepEqual(binding, { ownerUid: 'owner_legacy', conversationId: 'conv_legacy' });
  assert.equal(records.get(bindingPath)?.recipientReference, metaRecipientReference(phone));
  assert.equal(records.get(bindingPath)?.recipientReferenceVersion, 2);
});

test('manual accepted-message recovery maps and replays without any send operation', async () => {
  const { db, records } = fakeFirestore();
  const notificationId = 'qr_meta_manual_recovery';
  const providerId = 'wamid.manually-verified';
  await reserveMetaWhatsAppNotification({
    notificationId, ownerUid: 'owner_test', conversationId: 'conversation_test', alertId: 'alert_test',
    recipientReference: metaRecipientReference('+919876543210'), recipientReferenceVersion: 2, templateName: 'qr_alert',
  }, db);
  await applyMetaProviderStatus({ providerId, eventIdentity: 'recovery-delivered', status: 'delivered', safeRawStatus: 'delivered' }, db);
  assert.equal(await recoverMetaWhatsAppAccepted({ notificationId, providerId }, db), 1);
  assert.equal(records.get(`notifications/${notificationId}`)?.status, 'delivered');
  assert.equal(records.get(`notificationProviderIds/${metaNotificationProviderMapId(providerId)}`)?.notificationId, notificationId);
});

test('recipient HMAC generation fails closed without a sufficiently strong secret', () => {
  const current = process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
  delete process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET;
  try { assert.throws(() => metaRecipientReference('+919876543210')); }
  finally { process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET = current; }
});

test('Meta status transition helper advances read and keeps delivered terminal against failure', () => {
  assert.equal(transitionMetaNotificationStatus('delivered', 'failed'), 'delivered');
  assert.equal(transitionMetaNotificationStatus('delivered', 'read'), 'read');
  assert.equal(transitionMetaNotificationStatus('read', 'failed'), 'read');
  assert.equal(transitionMetaNotificationStatus('unavailable', 'accepted'), 'accepted');
});
