import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import type { MetaDeliveryStatus } from '../providers/metaWebhookAdapter.ts';

export function metaNotificationCallbackEventId(identity: string): string {
  return crypto.createHash('sha256').update(`meta:${identity}`).digest('hex');
}

export function metaNotificationProviderMapId(providerId: string): string {
  return crypto.createHash('sha256').update(`meta:${providerId}`).digest('hex');
}

export function metaWhatsAppConversationBindingId(providerId: string): string {
  return crypto.createHash('sha256').update(`carping:meta-whatsapp-binding:v1:${providerId}`).digest('hex');
}

const MESSAGE_TRANSITIONS: Record<string, MetaDeliveryStatus[]> = {
  simulated: ['accepted', 'sent', 'delivered', 'failed', 'unknown'],
  sending: ['accepted', 'sent', 'delivered', 'read', 'failed', 'unknown'],
  accepted: ['sent', 'delivered', 'read', 'failed', 'unknown'],
  sent: ['delivered', 'read', 'failed', 'unknown'],
  delivered: ['delivered', 'read'],
  read: ['read'],
  failed: ['failed'],
  unavailable: ['accepted', 'sent', 'delivered', 'read', 'failed'],
  unknown: ['sent', 'delivered', 'failed', 'unknown'],
};

export function transitionMetaNotificationStatus(current: string, next: MetaDeliveryStatus): string {
  const allowed = MESSAGE_TRANSITIONS[current] || [];
  return allowed.includes(next) ? next : current;
}

export function metaRecipientReference(phone: string): string {
  const secret = process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET || '';
  if (secret.length < 32) throw new Error('Meta WhatsApp recipient reference secret is unavailable.');
  return crypto.createHmac('sha256', secret)
    .update(`carping:meta-whatsapp-recipient:v2\0${phone}`).digest('hex');
}

function legacyMetaRecipientReference(phone: string): string {
  return crypto.createHash('sha256').update(`carping:meta-whatsapp-recipient:v1\0${phone}`).digest('hex');
}

export interface MetaNotificationReservation {
  notificationId: string;
  ownerUid: string;
  conversationId: string;
  alertId: string;
  recipientReference: string;
  recipientReferenceVersion?: 1 | 2;
  templateName: string;
}

/** Reserve a deterministic notification record before any outbound network request. */
export async function reserveMetaWhatsAppNotification(
  input: MetaNotificationReservation,
  database?: Firestore,
): Promise<boolean> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta notification persistence is unavailable.');
  const ref = db.doc(`notifications/${input.notificationId}`);
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref);
    if (existing.exists) return false;
    transaction.create(ref, {
      notificationId: input.notificationId,
      provider: 'meta',
      channel: 'whatsapp',
      executionMode: 'sandbox',
      status: 'sending',
      ownerUid: input.ownerUid,
      conversationId: input.conversationId,
      alertId: input.alertId,
      recipientReference: input.recipientReference,
      recipientReferenceVersion: input.recipientReferenceVersion === 2 ? 2 : 1,
      templateName: input.templateName,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      attemptCount: 1,
    });
    return true;
  });
}

export async function getMetaWhatsAppNotificationState(notificationId: string, database?: Firestore): Promise<{
  status: string;
  providerMessageId?: string;
} | null> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta notification persistence is unavailable.');
  const snapshot = await db.doc(`notifications/${notificationId}`).get();
  if (!snapshot.exists) return null;
  return {
    status: String(snapshot.get('status') || 'unknown'),
    ...(typeof snapshot.get('providerMessageId') === 'string'
      ? { providerMessageId: snapshot.get('providerMessageId') as string }
      : {}),
  };
}

export async function markMetaWhatsAppNotificationStatus(
  notificationId: string,
  status: 'failed' | 'unavailable',
  database?: Firestore,
): Promise<void> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta notification persistence is unavailable.');
  await db.doc(`notifications/${notificationId}`).set({
    status,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

export async function recordMetaWhatsAppAccepted(params: {
  notificationId: string;
  providerId: string;
}, database?: Firestore): Promise<void> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta notification persistence is unavailable.');
  const notificationRef = db.doc(`notifications/${params.notificationId}`);
  const mappingRef = db.doc(`notificationProviderIds/${metaNotificationProviderMapId(params.providerId)}`);
  const bindingRef = db.doc(`whatsappConversationBindings/${metaWhatsAppConversationBindingId(params.providerId)}`);
  await db.runTransaction(async (transaction) => {
    const [notification, mapping, binding] = await Promise.all([
      transaction.get(notificationRef), transaction.get(mappingRef), transaction.get(bindingRef),
    ]);
    if (!notification.exists || notification.get('provider') !== 'meta' ||
      notification.get('executionMode') !== 'sandbox') throw new Error('Meta notification reservation unavailable.');
    const priorProviderId = notification.get('providerMessageId');
    if (typeof priorProviderId === 'string' && priorProviderId !== params.providerId) {
      throw new Error('Meta notification is already associated with a different provider message.');
    }
    const recipientReference = notification.get('recipientReference');
    const recipientReferenceVersion = notification.get('recipientReferenceVersion') === 2 ? 2 : 1;
    const ownerUid = notification.get('ownerUid');
    const conversationId = notification.get('conversationId');
    if (typeof recipientReference !== 'string' || typeof ownerUid !== 'string' ||
      typeof conversationId !== 'string') throw new Error('Meta notification reservation is incomplete.');
    for (const existing of [mapping, binding]) {
      if (existing.exists && (existing.get('notificationId') !== params.notificationId ||
        existing.get('ownerUid') !== ownerUid || existing.get('conversationId') !== conversationId ||
        existing.get('recipientReference') !== recipientReference)) {
        throw new Error('Meta provider mapping conflict.');
      }
    }
    if (binding.exists && binding.get('status') !== 'active') {
      throw new Error('Meta conversation binding is no longer active.');
    }
    transaction.set(mappingRef, {
      provider: 'meta',
      providerId: params.providerId,
      notificationId: params.notificationId,
      recipientReference,
      recipientReferenceVersion,
      ownerUid,
      conversationId,
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(bindingRef, {
      provider: 'meta',
      providerId: params.providerId,
      notificationId: params.notificationId,
      recipientReference,
      recipientReferenceVersion,
      ownerUid,
      conversationId,
      status: 'active',
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    const currentStatus = String(notification.get('status') || 'unknown');
    transaction.set(notificationRef, {
      status: transitionMetaNotificationStatus(currentStatus, 'accepted'),
      providerMessageId: params.providerId,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

/** Replay durable pending callbacks independently; this function never sends a message. */
export async function replayPendingMetaProviderCallbacks(providerId: string, database?: Firestore): Promise<number> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta callback replay persistence is unavailable.');
  const pending = await db.collection('notificationCallbackEvents')
    .where('providerId', '==', providerId).where('pending', '==', true).limit(100).get();
  let replayed = 0;
  for (const item of pending.docs) {
    const data = item.data();
    const outcome = await applyMetaProviderStatus({
      providerId,
      eventIdentity: String(data.eventIdentity || ''),
      status: data.status as MetaDeliveryStatus,
      safeRawStatus: String(data.status || 'unknown'),
    }, database);
    if (outcome !== 'unmatched') replayed += 1;
  }
  return replayed;
}

/** Safe operator recovery after Meta acceptance: persists mapping and replays callbacks, never resends. */
export async function recoverMetaWhatsAppAccepted(
  params: { notificationId: string; providerId: string },
  database?: Firestore,
): Promise<number> {
  await recordMetaWhatsAppAccepted(params, database);
  return replayPendingMetaProviderCallbacks(params.providerId, database);
}

export async function resolveMetaWhatsAppReplyBinding(params: {
  providerId: string;
  senderPhone: string;
}, database?: Firestore): Promise<{ ownerUid: string; conversationId: string } | null> {
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) return null;
  const bindingRef = db.doc(`whatsappConversationBindings/${metaWhatsAppConversationBindingId(params.providerId)}`);
  const expectedReference = metaRecipientReference(params.senderPhone);
  const legacyReference = legacyMetaRecipientReference(params.senderPhone);
  return db.runTransaction(async (transaction) => {
    const binding = await transaction.get(bindingRef);
    if (!binding.exists || binding.get('provider') !== 'meta' ||
      binding.get('providerId') !== params.providerId || binding.get('status') !== 'active') return null;
    const ownerUid = binding.get('ownerUid');
    const conversationId = binding.get('conversationId');
    const recipientReference = binding.get('recipientReference');
    if (typeof ownerUid !== 'string' || typeof conversationId !== 'string') return null;
    if (recipientReference === legacyReference) {
      transaction.set(bindingRef, {
        recipientReference: expectedReference,
        recipientReferenceVersion: 2,
      }, { merge: true });
      return { ownerUid, conversationId };
    }
    return recipientReference === expectedReference ? { ownerUid, conversationId } : null;
  });
}

export async function applyMetaProviderStatus(params: {
  providerId: string;
  eventIdentity: string;
  status: MetaDeliveryStatus;
  safeRawStatus: string;
}, database?: Firestore): Promise<'updated' | 'duplicate' | 'unmatched'> {
  // Lazy import keeps ID compatibility tests independent of Admin credentials/config.
  const db = database || (await import('../configuration/firebaseConfig.ts')).getAdminDb();
  if (!db) throw new Error('Meta notification persistence requires Firebase Admin Firestore.');

  const eventRef = db.doc(
    `notificationCallbackEvents/${metaNotificationCallbackEventId(params.eventIdentity)}`
  );
  const mapRef = db.doc(`notificationProviderIds/${metaNotificationProviderMapId(params.providerId)}`);

  return db.runTransaction(async (transaction) => {
    const [event, mapping] = await Promise.all([
      transaction.get(eventRef),
      transaction.get(mapRef),
    ]);
    if (event.exists && event.get('pending') !== true) return 'duplicate' as const;
    if (!mapping.exists || mapping.get('provider') !== 'meta') {
      if (!event.exists) transaction.create(eventRef, {
        provider: 'meta',
        providerId: params.providerId,
        eventIdentity: params.eventIdentity,
        status: params.status,
        rawStatus: params.safeRawStatus.slice(0, 80),
        pending: true,
        processedAt: FieldValue.serverTimestamp(),
      });
      return 'unmatched' as const;
    }

    const notificationId = String(mapping.get('notificationId') || '');
    if (!notificationId) return 'unmatched' as const;
    const notificationRef = db.doc(`notifications/${notificationId}`);
    const notification = await transaction.get(notificationRef);
    if (
      !notification.exists ||
      notification.get('provider') !== 'meta' ||
      notification.get('executionMode') !== 'sandbox' ||
      notification.get('providerMessageId') !== params.providerId
    ) {
      return 'unmatched' as const;
    }

    const current = String(notification.get('status') || 'unknown');
    const nextStatus = transitionMetaNotificationStatus(current, params.status);

    transaction.set(eventRef, {
      provider: 'meta',
      providerId: params.providerId,
      eventIdentity: params.eventIdentity,
      notificationId,
      status: params.status,
      rawStatus: params.safeRawStatus.slice(0, 80),
      pending: false,
      processedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(notificationRef, {
      status: nextStatus,
      updatedAt: FieldValue.serverTimestamp(),
      callbackProcessedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return 'updated' as const;
  });
}
