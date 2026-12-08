import { normalizeContactNumber } from '../../src/services/contactNumber.ts';
import { preserveNotificationPreferences } from '../../src/services/notificationPreferences.ts';

export interface ResolvedQrNotificationRecipients {
  recipientEmail?: string;
  recipientPhone?: string;
  whatsappNumber?: string;
  enabled: {
    email: boolean;
    sms: boolean;
    whatsapp: boolean;
  };
}

/** Resolve only private-profile contacts; callers must never return this object to a visitor. */
export function resolveQrNotificationRecipients(profile: unknown): ResolvedQrNotificationRecipients {
  const source = profile && typeof profile === 'object' && !Array.isArray(profile)
    ? profile as Record<string, unknown>
    : {};
  const preferences = source.preferences && typeof source.preferences === 'object' && !Array.isArray(source.preferences)
    ? source.preferences as Record<string, unknown>
    : {};
  const savedPreferences = preserveNotificationPreferences(preferences);
  const email = typeof source.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(source.email.trim())
    ? source.email.trim()
    : undefined;
  const phone = normalizeContactNumber(source.phone);
  const whatsapp = normalizeContactNumber(source.whatsappNumber);
  return {
    ...(email ? { recipientEmail: email } : {}),
    ...(phone ? { recipientPhone: phone } : {}),
    ...(whatsapp ? { whatsappNumber: whatsapp } : {}),
    enabled: {
      email: savedPreferences.emailAlerts,
      whatsapp: savedPreferences.whatsappAlerts,
      sms: savedPreferences.smsAlerts,
    },
  };
}
