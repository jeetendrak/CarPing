import type { ProviderResult } from '../providers/notificationProviders.ts';

export type QrNotificationChannel = 'email' | 'whatsapp' | 'sms';

export interface PublicQrNotificationResult {
  channel: QrNotificationChannel;
  configured: boolean;
  mode: ProviderResult['mode'];
  status: ProviderResult['status'];
  detail: string;
}

export interface QrNotificationEligibility {
  enabled: boolean;
  recipientAvailable: boolean;
  configured: boolean;
}

function safeDetail(status: ProviderResult['status']): string {
  switch (status) {
    case 'accepted': return 'Notification accepted by Meta.';
    case 'delivered': return 'Notification sent.';
    case 'queued': return 'Notification queued.';
    case 'simulated': return 'Notification simulated.';
    case 'unavailable': return 'Notification unavailable.';
    case 'failed': return 'Notification could not be delivered.';
    case 'skipped': return 'Skipped because this channel is disabled in notification preferences.';
  }
}

function projectProviderResult(
  channel: QrNotificationChannel,
  result: ProviderResult,
): PublicQrNotificationResult {
  return {
    channel,
    configured: result.configured,
    mode: result.mode,
    status: result.status,
    detail: safeDetail(result.status),
  };
}

export async function sendQrNotificationsBestEffort(
  senders: Record<QrNotificationChannel, () => Promise<ProviderResult>>,
  logSafeFailure: (channel: QrNotificationChannel, errorType: string) => void = (channel, errorType) => {
    console.warn('[CarPing] QR notification provider failed', { channel, errorType });
  },
  eligibility?: Record<QrNotificationChannel, QrNotificationEligibility>,
): Promise<Record<QrNotificationChannel, PublicQrNotificationResult>> {
  const channels: QrNotificationChannel[] = ['email', 'whatsapp', 'sms'];
  const results = await Promise.all(channels.map(async (channel) => {
    try {
      const gate = eligibility?.[channel];
      if (gate && !gate.enabled) {
        return [channel, {
          channel,
          configured: gate.configured,
          mode: gate.configured ? 'unimplemented' : 'unconfigured',
          status: 'skipped',
          detail: safeDetail('skipped'),
        }] as const;
      }
      if (gate && !gate.recipientAvailable) {
        return [channel, {
          channel,
          configured: gate.configured,
          mode: gate.configured ? 'live' : 'unconfigured',
          status: 'unavailable',
          detail: 'Owner contact information is unavailable or invalid.',
        }] as const;
      }
      return [channel, projectProviderResult(channel, await senders[channel]())] as const;
    } catch (error) {
      logSafeFailure(channel, error instanceof Error ? error.name : 'UnknownError');
      const failure: ProviderResult = {
        channel,
        configured: true,
        mode: 'live',
        status: 'failed',
        detail: 'Notification could not be delivered.',
      };
      return [channel, projectProviderResult(channel, failure)] as const;
    }
  }));
  return Object.fromEntries(results) as Record<QrNotificationChannel, PublicQrNotificationResult>;
}

export async function sendQrNotificationsForNewAlert(
  isNewAlert: boolean,
  senders: Record<QrNotificationChannel, () => Promise<ProviderResult>>,
  logSafeFailure?: (channel: QrNotificationChannel, errorType: string) => void,
  eligibility?: Record<QrNotificationChannel, QrNotificationEligibility>,
): Promise<Record<QrNotificationChannel, PublicQrNotificationResult>> {
  if (isNewAlert) {
    return sendQrNotificationsBestEffort(senders, logSafeFailure, eligibility);
  }

  const channels: QrNotificationChannel[] = ['email', 'whatsapp', 'sms'];
  return Object.fromEntries(channels.map((channel) => {
    const configured = eligibility?.[channel]?.configured ?? false;
    return [channel, {
      channel,
      configured,
      mode: configured ? 'live' : 'unconfigured',
      status: 'skipped',
      detail: 'Not resent because this alert request was already processed.',
    }];
  })) as Record<QrNotificationChannel, PublicQrNotificationResult>;
}
