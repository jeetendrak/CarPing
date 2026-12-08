export interface NotificationPreferences {
  inAppAlerts: boolean;
  emailAlerts: boolean;
  smsAlerts: boolean;
  whatsappAlerts: boolean;
}

export function defaultNotificationPreferences(): NotificationPreferences {
  return {
    inAppAlerts: true,
    emailAlerts: true,
    smsAlerts: false,
    whatsappAlerts: false,
  };
}

/** Fill legacy omissions from conservative defaults without changing saved booleans. */
export function preserveNotificationPreferences(value: unknown): NotificationPreferences {
  const defaults = defaultNotificationPreferences();
  const saved = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return {
    inAppAlerts: typeof saved.inAppAlerts === 'boolean' ? saved.inAppAlerts : defaults.inAppAlerts,
    emailAlerts: typeof saved.emailAlerts === 'boolean' ? saved.emailAlerts : defaults.emailAlerts,
    smsAlerts: typeof saved.smsAlerts === 'boolean' ? saved.smsAlerts : defaults.smsAlerts,
    whatsappAlerts: typeof saved.whatsappAlerts === 'boolean' ? saved.whatsappAlerts : defaults.whatsappAlerts,
  };
}
