import type { NotificationPayload, ProviderResult } from '../providers/notificationProviders.ts';
import {
  buildMetaWhatsAppRequest,
  buildMsg91SmsRequest,
  blockProviderTransport,
  NotificationProviderTransportDisabledError,
  normalizeE164,
  sendProviderHttp,
} from '../providers/notificationAdapters.ts';
import { createNotificationOnce, notificationIdFor } from '../repositories/notificationRepository.ts';

export type MessageChannel = 'whatsapp' | 'sms';

export const MASKED_CALL_ALERT_MAX_AGE_MS = 15 * 60 * 1000;

function timestampMillis(value: unknown): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'string' || typeof value === 'number') {
    const millis = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(millis) ? millis : null;
  }
  if (value && typeof value === 'object') {
    const candidate = value as { toDate?: () => Date; seconds?: unknown; _seconds?: unknown };
    if (typeof candidate.toDate === 'function') {
      const date = candidate.toDate();
      return date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : null;
    }
    const seconds = candidate.seconds ?? candidate._seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds)) return seconds * 1000;
  }
  return null;
}

export function maskedCallAlertRejection(
  alert: Record<string, unknown>,
  expectedTagId: string,
  expectedOwnerId: string,
  now = Date.now()
): 'mismatch' | 'ineligible' | 'stale' | null {
  if (alert.tagId !== expectedTagId || alert.ownerId !== expectedOwnerId) return 'mismatch';
  if (!['new', 'acknowledged', 'in_progress'].includes(String(alert.status || ''))) return 'ineligible';
  const createdAt = timestampMillis(alert.createdAt);
  if (createdAt === null || createdAt > now || now - createdAt > MASKED_CALL_ALERT_MAX_AGE_MS) return 'stale';
  return null;
}

function mode(): string {
  return (process.env.CARPING_NOTIFICATION_MODE || 'mock').trim().toLowerCase();
}

export function notificationModeIsMock(): boolean {
  return mode() === 'mock';
}

export function providerConfigured(channel: MessageChannel): boolean {
  if (channel === 'whatsapp') {
    return Boolean(
      process.env.META_WHATSAPP_PHONE_NUMBER_ID &&
      process.env.META_WHATSAPP_API_VERSION &&
      process.env.META_WHATSAPP_ACCESS_TOKEN &&
      process.env.META_WHATSAPP_ALERT_TEMPLATE
    );
  }
  return Boolean(
    process.env.MSG91_AUTH_KEY &&
    process.env.MSG91_SENDER_ID &&
    process.env.MSG91_SMS_TEMPLATE_ID &&
    process.env.MSG91_DLT_TEMPLATE_ID
  );
}

function result(params: {
  channel: MessageChannel;
  status: ProviderResult['status'];
  detail: string;
  configured?: boolean;
  notificationId?: string;
}): ProviderResult {
  return {
    channel: params.channel,
    configured: params.configured ?? providerConfigured(params.channel),
    mode: notificationModeIsMock() ? 'mock' : 'unconfigured',
    status: params.status,
    detail: params.detail,
    ...(params.notificationId ? { notificationId: params.notificationId } : {}),
  };
}

export async function sendMockMessage(
  channel: MessageChannel,
  payload: NotificationPayload,
  persist: typeof createNotificationOnce = createNotificationOnce
): Promise<ProviderResult> {
  if (!notificationModeIsMock()) {
    return result({ channel, status: 'unavailable', configured: false, detail: 'Provider execution is disabled; mock mode is required.' });
  }
  const recipient = normalizeE164(channel === 'whatsapp' ? payload.whatsappNumber || payload.recipientPhone : payload.recipientPhone);
  if (!recipient) return result({ channel, status: 'unavailable', detail: 'A valid owner phone number is unavailable.' });

  const values = {
    alertId: payload.alertId,
    vehicleLabel: payload.vehicleLabel,
    issueCategory: payload.issueCategory,
    urgency: payload.urgency,
    dashboardLink: payload.dashboardLink,
  };
  let request;
  try {
    if (channel === 'whatsapp') {
      request = buildMetaWhatsAppRequest({
        recipient,
        values,
        templateName: process.env.META_WHATSAPP_ALERT_TEMPLATE || '',
        language: process.env.META_WHATSAPP_LANGUAGE || 'en_US',
        apiVersion: process.env.META_WHATSAPP_API_VERSION || '',
        phoneNumberId: process.env.META_WHATSAPP_PHONE_NUMBER_ID || '',
        accessToken: process.env.META_WHATSAPP_ACCESS_TOKEN,
      });
    } else {
      request = buildMsg91SmsRequest({
        recipient,
        values,
        templateId: process.env.MSG91_SMS_TEMPLATE_ID || '',
        senderId: process.env.MSG91_SENDER_ID || '',
        dltTemplateId: process.env.MSG91_DLT_TEMPLATE_ID || '',
        authKey: process.env.MSG91_AUTH_KEY,
      });
    }
  } catch (error) {
    return result({
      channel,
      status: 'unavailable',
      detail: error instanceof Error ? error.message : 'Provider template configuration is invalid.',
    });
  }

  // All adapter requests pass through the single mock-only policy boundary.
  // Its explicit disabled result is expected; no network primitive is invoked.
  try {
    await sendProviderHttp(request);
  } catch (error) {
    if (!(error instanceof NotificationProviderTransportDisabledError)) {
      return result({ channel, status: 'unavailable', detail: 'Provider transport policy rejected the request.' });
    }
  }
  const notificationId = notificationIdFor(channel === 'whatsapp' ? 'meta' : 'msg91', payload.alertId, channel);
  try {
    const persisted = await persist({
      notificationId,
      notificationType: channel === 'whatsapp' ? 'whatsapp_alert' : 'sms_alert',
      provider: channel === 'whatsapp' ? 'meta' : 'msg91',
      ownerId: payload.ownerId || 'unknown',
      tagId: payload.tagId || 'unknown',
      alertId: payload.alertId,
      status: 'simulated',
      executionMode: 'mock',
    });
    return result({
      channel,
      status: persisted.status === 'simulated' ? 'simulated' : 'unavailable',
      detail: persisted.created ? 'Mock notification prepared; no provider request was made.' : 'Mock notification already recorded; no provider request was made.',
      notificationId,
    });
  } catch {
    return result({ channel, status: 'unavailable', detail: 'Notification could not be recorded; no provider request was made.', notificationId });
  }
}

export async function sendNotification(
  channel: string,
  payload: NotificationPayload,
  persist: typeof createNotificationOnce = createNotificationOnce
): Promise<ProviderResult> {
  if (channel !== 'whatsapp' && channel !== 'sms') {
    return {
      channel: 'in_app', configured: false, mode: 'unconfigured', status: 'unavailable',
      detail: 'Unsupported notification provider.',
    };
  }
  return sendMockMessage(channel, payload, persist);
}

export async function dispatchOwnerAlertMessages(
  payload: NotificationPayload,
  enabled: { whatsapp: boolean; sms: boolean } = { whatsapp: true, sms: true }
): Promise<[ProviderResult, ProviderResult]> {
  return Promise.all([
    enabled.whatsapp
      ? sendMockMessage('whatsapp', payload)
      : Promise.resolve(result({ channel: 'whatsapp', status: 'unavailable', detail: 'Owner has not enabled WhatsApp notifications.' })),
    enabled.sms
      ? sendMockMessage('sms', payload)
      : Promise.resolve(result({ channel: 'sms', status: 'unavailable', detail: 'Owner has not enabled SMS notifications.' })),
  ]);
}

export async function simulateMaskedCall(params: {
  alertId: string;
  tagId: string;
  ownerId: string;
  visitorPhone: string;
}, persist: typeof createNotificationOnce = createNotificationOnce): Promise<{
  ok: boolean;
  status: string;
  message: string;
  consentVerification?: 'required';
  notificationId?: string;
}> {
  if (!notificationModeIsMock()) {
    return { ok: false, status: 'provider_execution_disabled', message: 'Masked calling is unavailable while provider execution is disabled.' };
  }
  const visitorPhone = normalizeE164(params.visitorPhone);
  if (!visitorPhone) return { ok: false, status: 'invalid_participant', message: 'A valid visitor phone number is required.' };
  try {
    await blockProviderTransport('exotel');
  } catch (error) {
    if (!(error instanceof NotificationProviderTransportDisabledError)) {
      return { ok: false, status: 'unavailable', message: 'Provider transport policy rejected the call request.' };
    }
  }
  const notificationId = notificationIdFor('exotel', params.alertId, 'masked_call');
  try {
    const persisted = await persist({
      notificationId,
      notificationType: 'masked_call',
      provider: 'exotel',
      ownerId: params.ownerId,
      tagId: params.tagId,
      alertId: params.alertId,
      status: 'simulated',
      executionMode: 'mock',
      participantConsentStatus: 'unverified',
    });
    return {
      ok: true,
      status: 'simulated',
      message: persisted.created
        ? 'Mock masked call recorded; participant consent is unverified and no call was placed.'
        : 'This masked call request was already recorded; participant consent is unverified and no call was placed.',
      consentVerification: 'required',
      notificationId,
    };
  } catch {
    return { ok: false, status: 'unavailable', message: 'Masked call request could not be recorded.' };
  }
}

export async function sendBlockedProviderRequest(request: Parameters<typeof sendProviderHttp>[0]): Promise<never> {
  // Kept as the sole future transport seam. It always throws in Stage 5.
  return sendProviderHttp(request);
}
