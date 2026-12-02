import type { ProviderResult } from '../providers/notificationProviders.ts';

export type QrNotificationChannel = 'email' | 'whatsapp' | 'sms';

export interface PublicQrNotificationResult {
  channel: QrNotificationChannel;
  configured: boolean;
  mode: ProviderResult['mode'];
  status: ProviderResult['status'];
  detail: string;
}

function safeDetail(status: ProviderResult['status']): string {
  switch (status) {
    case 'delivered': return 'Notification sent.';
    case 'queued': return 'Notification queued.';
    case 'simulated': return 'Notification simulated.';
    case 'unavailable': return 'Notification unavailable.';
    case 'failed': return 'Notification could not be delivered.';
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
): Promise<Record<QrNotificationChannel, PublicQrNotificationResult>> {
  const channels: QrNotificationChannel[] = ['email', 'whatsapp', 'sms'];
  const results = await Promise.all(channels.map(async (channel) => {
    try {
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
