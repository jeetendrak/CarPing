import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '../configuration/firebaseConfig.ts';

export type NotificationExecutionMode = 'mock' | 'provider';
export type NotificationStatus = 'simulated' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'unknown' | 'requested' | 'initiated' | 'ringing' | 'answered' | 'completed';

export interface NotificationRecordInput {
  notificationId: string;
  notificationType: 'whatsapp_alert' | 'sms_alert' | 'masked_call';
  provider: 'meta' | 'msg91' | 'exotel';
  ownerId: string;
  tagId: string;
  alertId: string;
  participantConsentStatus?: 'unverified' | 'verified';
  status: NotificationStatus;
  executionMode: NotificationExecutionMode;
  failureCode?: string;
}

export function notificationIdFor(provider: string, alertId: string, kind: string): string {
  return crypto.createHash('sha256').update(`${provider}:${kind}:${alertId}`).digest('hex');
}

export function notificationCallbackEventId(provider: string, identity: string): string {
  return crypto.createHash('sha256').update(`${provider}:${identity}`).digest('hex');
}

export function notificationProviderMapId(provider: string, providerId: string): string {
  return crypto.createHash('sha256').update(`${provider}:${providerId}`).digest('hex');
}

export async function createNotificationOnce(input: NotificationRecordInput): Promise<{ created: boolean; status: NotificationStatus }> {
  const db = getAdminDb();
  if (!db) throw new Error('Notification persistence requires Firebase Admin.');
  const ref = db.doc(`notifications/${input.notificationId}`);
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref);
    if (existing.exists) {
      return { created: false, status: String(existing.get('status') || 'unknown') as NotificationStatus };
    }
    const now = FieldValue.serverTimestamp();
    transaction.create(ref, {
      ...input,
      providerMessageId: null,
      providerCallId: null,
      attemptCount: 1,
      createdAt: now,
      updatedAt: now,
      lastAttemptAt: now,
      failureCode: input.failureCode || null,
      safeFailureMessage: null,
      callbackProcessedAt: null,
    });
    return { created: true, status: input.status };
  });
}

/** Save a provider ID and an idempotent lookup mapping after a trusted provider response. */
export async function attachProviderId(params: {
  notificationId: string;
  provider: 'meta' | 'msg91' | 'exotel';
  providerId: string;
  idKind: 'message' | 'call';
}): Promise<void> {
  const db = getAdminDb();
  if (!db) throw new Error('Notification persistence requires Firebase Admin.');
  const notificationRef = db.doc(`notifications/${params.notificationId}`);
  const mapRef = db.doc(`notificationProviderIds/${notificationProviderMapId(params.provider, params.providerId)}`);
  await db.runTransaction(async (transaction) => {
    const [notification, mapped] = await Promise.all([transaction.get(notificationRef), transaction.get(mapRef)]);
    if (!notification.exists) throw new Error('Notification record not found.');
    if (notification.get('executionMode') !== 'provider') {
      throw new Error('Mock notifications cannot receive provider status callbacks.');
    }
    if (notification.get('provider') !== params.provider) {
      throw new Error('Provider ID does not match the notification provider.');
    }
    const expectedKind = params.provider === 'exotel' ? 'call' : 'message';
    if (params.idKind !== expectedKind) {
      throw new Error('Provider ID kind does not match the notification provider.');
    }
    if (params.provider === 'exotel' && notification.get('participantConsentStatus') !== 'verified') {
      throw new Error('Exotel provider mode requires server-verified participant consent.');
    }
    if (!params.providerId || params.providerId.length > 200 || /[\u0000-\u001f\u007f]/.test(params.providerId)) {
      throw new Error('Invalid provider identifier.');
    }
    if (mapped.exists && mapped.get('notificationId') !== params.notificationId) {
      throw new Error('Provider identifier is already linked to another notification.');
    }
    if (mapped.exists && (mapped.get('provider') !== params.provider || mapped.get('providerId') !== params.providerId)) {
      throw new Error('Provider identifier mapping conflicts with the notification.');
    }
    const idField = params.idKind === 'call' ? 'providerCallId' : 'providerMessageId';
    const attachedId = notification.get(idField);
    if (attachedId && attachedId !== params.providerId) {
      throw new Error('A different provider identifier is already attached.');
    }
    if (!attachedId) {
      transaction.set(notificationRef, {
        [idField]: params.providerId,
        status: params.idKind === 'call' ? 'initiated' : 'accepted',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    if (!mapped.exists) transaction.create(mapRef, {
      provider: params.provider,
      providerId: params.providerId,
      notificationId: params.notificationId,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
}

const MESSAGE_TRANSITIONS: Record<string, NotificationStatus[]> = {
  simulated: ['accepted', 'sent', 'delivered', 'failed', 'unknown'],
  accepted: ['sent', 'delivered', 'failed', 'unknown'],
  sent: ['delivered', 'failed', 'unknown'],
  delivered: ['delivered'],
  failed: ['failed'],
  unknown: ['sent', 'delivered', 'failed', 'unknown'],
};
const CALL_TRANSITIONS: Record<string, NotificationStatus[]> = {
  simulated: ['requested', 'initiated', 'ringing', 'answered', 'completed', 'failed', 'unknown'],
  requested: ['initiated', 'ringing', 'answered', 'completed', 'failed', 'unknown'],
  initiated: ['ringing', 'answered', 'completed', 'failed', 'unknown'],
  ringing: ['answered', 'completed', 'failed', 'unknown'],
  answered: ['completed', 'failed', 'unknown'],
  completed: ['completed'],
  failed: ['failed'],
  unknown: ['initiated', 'ringing', 'answered', 'completed', 'failed', 'unknown'],
};

export async function applyProviderStatus(params: {
  provider: 'meta' | 'msg91' | 'exotel';
  providerId: string;
  eventIdentity: string;
  status: NotificationStatus;
  safeRawStatus: string;
}): Promise<'updated' | 'duplicate' | 'unmatched'> {
  const db = getAdminDb();
  if (!db) throw new Error('Notification persistence requires Firebase Admin.');
  const eventRef = db.doc(`notificationCallbackEvents/${notificationCallbackEventId(params.provider, params.eventIdentity)}`);
  const mapRef = db.doc(`notificationProviderIds/${notificationProviderMapId(params.provider, params.providerId)}`);
  return db.runTransaction(async (transaction) => {
    const [event, mapping] = await Promise.all([transaction.get(eventRef), transaction.get(mapRef)]);
    if (event.exists) return 'duplicate' as const;
    if (!mapping.exists || mapping.get('provider') !== params.provider) return 'unmatched' as const;
    const notificationId = String(mapping.get('notificationId') || '');
    const notificationRef = db.doc(`notifications/${notificationId}`);
    const notification = await transaction.get(notificationRef);
    if (!notification.exists || notification.get('executionMode') !== 'provider' || notification.get(params.provider === 'exotel' ? 'providerCallId' : 'providerMessageId') !== params.providerId) {
      return 'unmatched' as const;
    }
    const current = String(notification.get('status') || 'unknown') as NotificationStatus;
    const isCall = params.provider === 'exotel';
    const allowed = (isCall ? CALL_TRANSITIONS : MESSAGE_TRANSITIONS)[current] || [];
    const nextStatus = allowed.includes(params.status) ? params.status : current;
    transaction.create(eventRef, {
      provider: params.provider,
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
