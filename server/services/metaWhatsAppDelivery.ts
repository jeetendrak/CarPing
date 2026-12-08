import crypto from 'node:crypto';
import type { NotificationPayload, ProviderResult } from '../providers/notificationProviders.ts';
import {
  readMetaWhatsAppProviderConfig,
  sendMetaWhatsAppTemplate,
  type MetaWhatsAppProviderConfig,
  type MetaWhatsAppSendResult,
} from '../providers/metaWhatsAppProvider.ts';
import {
  getMetaWhatsAppNotificationState,
  markMetaWhatsAppNotificationStatus,
  metaRecipientReference,
  recordMetaWhatsAppAccepted,
  replayPendingMetaProviderCallbacks,
  reserveMetaWhatsAppNotification,
} from '../repositories/metaNotificationRepository.ts';

export interface MetaWhatsAppDeliveryInput {
  ownerUid: string;
  conversationId: string;
  alertId: string;
  recipient: string;
  payload: NotificationPayload;
  enabled: boolean;
}

export interface MetaWhatsAppDeliveryDependencies {
  config?: MetaWhatsAppProviderConfig | null;
  reserve?: typeof reserveMetaWhatsAppNotification;
  readState?: typeof getMetaWhatsAppNotificationState;
  saveStatus?: typeof markMetaWhatsAppNotificationStatus;
    saveAccepted?: typeof recordMetaWhatsAppAccepted;
  replayCallbacks?: typeof replayPendingMetaProviderCallbacks;
  send?: (payload: NotificationPayload, options: { config: MetaWhatsAppProviderConfig }) => Promise<MetaWhatsAppSendResult>;
}

function publicResult(status: ProviderResult['status'], configured: boolean, detail: string): ProviderResult {
  return {
    channel: 'whatsapp',
    configured,
    mode: configured ? 'sandbox' : 'unconfigured',
    status,
    detail,
  };
}

export async function deliverMetaWhatsAppAlert(
  input: MetaWhatsAppDeliveryInput,
  dependencies: MetaWhatsAppDeliveryDependencies = {},
): Promise<ProviderResult> {
  if (!input.enabled) return publicResult('skipped', false, 'WhatsApp notifications are disabled.');
  const config = dependencies.config === undefined ? readMetaWhatsAppProviderConfig() : dependencies.config;
  if (!config) return publicResult('unavailable', false, 'Meta WhatsApp template settings are unavailable.');
  if (!/^\+[1-9]\d{7,14}$/.test(input.recipient)) {
    return publicResult('unavailable', true, 'WhatsApp recipient is unavailable or invalid.');
  }

  const notificationId = `meta_${crypto.createHash('sha256')
    .update(`carping:meta-whatsapp-alert:v1\0${input.alertId}`).digest('hex')}`;
  let recipientReference: string;
  try {
    recipientReference = metaRecipientReference(input.recipient);
  } catch {
    return publicResult('unavailable', false, 'WhatsApp recipient reference security is unavailable.');
  }
  const reservation = {
    notificationId,
    ownerUid: input.ownerUid,
    conversationId: input.conversationId,
    alertId: input.alertId,
    recipientReference,
    recipientReferenceVersion: 2 as const,
    templateName: config.templateName,
  };
  const reserve = dependencies.reserve || reserveMetaWhatsAppNotification;
  const readState = dependencies.readState || getMetaWhatsAppNotificationState;
  const saveStatus = dependencies.saveStatus || markMetaWhatsAppNotificationStatus;
  const saveAccepted = dependencies.saveAccepted || recordMetaWhatsAppAccepted;
  const replayCallbacks = dependencies.replayCallbacks || replayPendingMetaProviderCallbacks;
  const send = dependencies.send || sendMetaWhatsAppTemplate;

  try {
    const reserved = await reserve(reservation);
    if (!reserved) {
      const existing = await readState(notificationId);
      if (existing?.status === 'accepted' || existing?.status === 'sent' ||
        existing?.status === 'delivered' || existing?.status === 'read') {
        if (existing.providerMessageId) {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try { await replayCallbacks(existing.providerMessageId); break; } catch { /* retry replay only */ }
          }
        }
        return publicResult('accepted', true, 'Meta previously accepted this notification.');
      }
      return publicResult('unavailable', true, 'A notification attempt is already recorded; no duplicate send was made.');
    }

    const sent = await send({ ...input.payload, whatsappNumber: input.recipient }, { config });
    if (sent.result.status !== 'accepted' || !sent.providerMessageId) {
      const terminalStatus = sent.result.status === 'failed' ? 'failed' : 'unavailable';
      await saveStatus(notificationId, terminalStatus);
      return sent.result;
    }

    // Persist provider identity before replay. Both retries below are storage
    // operations only and never repeat the external send.
    let persisted = false;
    for (let attempt = 0; attempt < 3 && !persisted; attempt += 1) {
      try {
        await saveAccepted({ notificationId, providerId: sent.providerMessageId });
        persisted = true;
      } catch {
      }
    }
    if (!persisted) {
      return publicResult('unavailable', true, 'Meta accepted the message, but callback mapping persistence is pending.');
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { await replayCallbacks(sent.providerMessageId); break; } catch { /* independent replay can be retried later */ }
    }
    return sent.result;
  } catch {
    // A reservation or request failure is reported without leaking provider or
    // database details. An existing reservation prevents an automatic resend.
    return publicResult('unavailable', true, 'WhatsApp notification outcome is unavailable.');
  }
}
