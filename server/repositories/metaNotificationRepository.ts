import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import type { MetaDeliveryStatus } from '../providers/metaWebhookAdapter.ts';

export function metaNotificationCallbackEventId(identity: string): string {
  return crypto.createHash('sha256').update(`meta:${identity}`).digest('hex');
}

export function metaNotificationProviderMapId(providerId: string): string {
  return crypto.createHash('sha256').update(`meta:${providerId}`).digest('hex');
}

const MESSAGE_TRANSITIONS: Record<string, MetaDeliveryStatus[]> = {
  simulated: ['accepted', 'sent', 'delivered', 'failed', 'unknown'],
  accepted: ['sent', 'delivered', 'failed', 'unknown'],
  sent: ['delivered', 'failed', 'unknown'],
  delivered: ['delivered'],
  failed: ['failed'],
  unknown: ['sent', 'delivered', 'failed', 'unknown'],
};

export async function applyMetaProviderStatus(params: {
  providerId: string;
  eventIdentity: string;
  status: MetaDeliveryStatus;
  safeRawStatus: string;
}): Promise<'updated' | 'duplicate' | 'unmatched'> {
  // Lazy import keeps ID compatibility tests independent of Admin credentials/config.
  const { getAdminDb } = await import('../configuration/firebaseConfig.ts');
  const db = getAdminDb();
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
    if (event.exists) return 'duplicate' as const;
    if (!mapping.exists || mapping.get('provider') !== 'meta') return 'unmatched' as const;

    const notificationId = String(mapping.get('notificationId') || '');
    if (!notificationId) return 'unmatched' as const;
    const notificationRef = db.doc(`notifications/${notificationId}`);
    const notification = await transaction.get(notificationRef);
    if (
      !notification.exists ||
      notification.get('provider') !== 'meta' ||
      notification.get('executionMode') !== 'provider' ||
      notification.get('providerMessageId') !== params.providerId
    ) {
      return 'unmatched' as const;
    }

    const current = String(notification.get('status') || 'unknown');
    const allowed = MESSAGE_TRANSITIONS[current] || [];
    const nextStatus = allowed.includes(params.status) ? params.status : current;

    transaction.create(eventRef, {
      provider: 'meta',
      providerId: params.providerId,
      notificationId,
      status: params.status,
      rawStatus: params.safeRawStatus.slice(0, 80),
      processedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(notificationRef, {
      status: nextStatus,
      updatedAt: FieldValue.serverTimestamp(),
      callbackProcessedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return 'updated' as const;
  });
}
