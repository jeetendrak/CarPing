import type { NotificationPayload, ProviderResult } from './notificationProviders.ts';

export interface MetaWhatsAppSendResult {
  result: ProviderResult;
  providerMessageId?: string;
}

export interface MetaWhatsAppProviderConfig {
  accessToken: string;
  phoneNumberId: string;
  graphApiVersion: string;
  templateName: string;
  templateLanguage: string;
  sandboxPhoneNumberIds: string[];
}

export const META_WHATSAPP_EXPECTED_TEMPLATE_NAME = 'carping_qr_alert';
export const META_WHATSAPP_EXPECTED_TEMPLATE_LANGUAGE = 'en';
export const META_WHATSAPP_TEMPLATE_PARAMETER_COUNT = 4;

export type MetaFetch = typeof fetch;

export function readMetaWhatsAppProviderConfig(env: NodeJS.ProcessEnv = process.env): MetaWhatsAppProviderConfig | null {
  if (env.META_WHATSAPP_MODE !== 'sandbox' || env.NODE_ENV === 'production' || env.CARPING_ENV === 'production') {
    return null;
  }
  const config = {
    accessToken: env.WHATSAPP_API_TOKEN || '',
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || '',
    graphApiVersion: env.META_WHATSAPP_GRAPH_API_VERSION || '',
    templateName: env.META_WHATSAPP_TEMPLATE_NAME || '',
    templateLanguage: env.META_WHATSAPP_TEMPLATE_LANGUAGE || '',
    sandboxPhoneNumberIds: (env.META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS || '')
      .split(',').map((id) => id.trim()).filter(Boolean),
  };
  const recipientHmacSecret = env.META_WHATSAPP_RECIPIENT_HMAC_SECRET || '';
  if (!config.accessToken || !/^\d{5,30}$/.test(config.phoneNumberId) ||
    config.sandboxPhoneNumberIds.length === 0 ||
    config.sandboxPhoneNumberIds.some((id) => !/^\d{5,30}$/.test(id)) ||
    !config.sandboxPhoneNumberIds.includes(config.phoneNumberId) ||
    recipientHmacSecret.length < 32 ||
    !/^v\d+\.\d+$/.test(config.graphApiVersion) ||
    config.templateName !== META_WHATSAPP_EXPECTED_TEMPLATE_NAME ||
    config.templateLanguage !== META_WHATSAPP_EXPECTED_TEMPLATE_LANGUAGE) return null;
  return config;
}

export function buildMetaWhatsAppTemplatePayload(
  recipient: string,
  notification: NotificationPayload,
  templateName: string,
  templateLanguage: string,
) {
  validateMetaWhatsAppTemplateParameters(notification, templateName, templateLanguage);
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: recipient,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLanguage },
      components: [{
        type: 'body',
        parameters: [
          { type: 'text', text: notification.vehicleLabel.slice(0, 256) },
          { type: 'text', text: notification.issueCategory.slice(0, 256) },
          { type: 'text', text: notification.urgency.slice(0, 32) },
          { type: 'text', text: notification.dashboardLink.slice(0, 512) },
        ],
      }],
    },
  };
}

export function validateMetaWhatsAppTemplateParameters(
  notification: NotificationPayload,
  templateName: string,
  templateLanguage: string,
): [string, string, string, string] {
  if (templateName !== META_WHATSAPP_EXPECTED_TEMPLATE_NAME ||
    templateLanguage !== META_WHATSAPP_EXPECTED_TEMPLATE_LANGUAGE) {
    throw new Error('Configured Meta WhatsApp template does not match the expected template contract.');
  }
  const vehicleLabel = validateTemplateText(notification.vehicleLabel, 256);
  const issueCategory = validateTemplateText(notification.issueCategory, 256);
  const urgency = validateTemplateText(notification.urgency, 32);
  if (!['low', 'medium', 'high', 'emergency'].includes(urgency)) {
    throw new Error('WhatsApp urgency parameter is invalid.');
  }
  const dashboardLink = validateTemplateText(notification.dashboardLink, 512);
  if (dashboardLink !== '/dashboard/alerts') {
    throw new Error('WhatsApp dashboard parameter is invalid.');
  }
  const parameters = [vehicleLabel, issueCategory, urgency, dashboardLink] as const;
  if (parameters.length !== META_WHATSAPP_TEMPLATE_PARAMETER_COUNT) {
    throw new Error('WhatsApp template parameter count is invalid.');
  }
  return [...parameters];
}

function validateTemplateText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') throw new Error('WhatsApp template parameter is missing or invalid.');
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error('WhatsApp template parameter is missing or invalid.');
  }
  return normalized;
}

export async function sendMetaWhatsAppTemplate(
  payload: NotificationPayload,
  options: {
    config?: MetaWhatsAppProviderConfig | null;
    fetchImpl?: MetaFetch;
    timeoutMs?: number;
  } = {},
): Promise<MetaWhatsAppSendResult> {
  const config = options.config === undefined ? readMetaWhatsAppProviderConfig() : options.config;
  if (!config) {
    return {
      result: {
        channel: 'whatsapp', configured: false, mode: 'unconfigured', status: 'unavailable',
        detail: 'Meta WhatsApp template delivery is not fully configured.',
      },
    };
  }
  if (!config.sandboxPhoneNumberIds?.length ||
    config.sandboxPhoneNumberIds.some((id) => !/^\d{5,30}$/.test(id)) ||
    !config.sandboxPhoneNumberIds.includes(config.phoneNumberId)) {
    return { result: {
      channel: 'whatsapp', configured: false, mode: 'unconfigured', status: 'unavailable',
      detail: 'Meta WhatsApp sandbox sender is not allowlisted.',
    } };
  }
  if ((process.env.META_WHATSAPP_RECIPIENT_HMAC_SECRET || '').length < 32) {
    return { result: {
      channel: 'whatsapp', configured: false, mode: 'unconfigured', status: 'unavailable',
      detail: 'Meta WhatsApp recipient reference security is not configured.',
    } };
  }
  const recipient = payload.whatsappNumber || '';
  if (!/^\+[1-9]\d{7,14}$/.test(recipient)) {
    return {
      result: {
        channel: 'whatsapp', configured: true, mode: 'sandbox', status: 'unavailable',
        detail: 'WhatsApp recipient is unavailable or invalid.',
      },
    };
  }
  try {
    validateMetaWhatsAppTemplateParameters(payload, config.templateName, config.templateLanguage);
  } catch {
    return { result: {
      channel: 'whatsapp', configured: true, mode: 'sandbox', status: 'unavailable',
      detail: 'WhatsApp template parameters are invalid.',
    } };
  }
  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  try {
    const response = await fetchImpl(
      `https://graph.facebook.com/${config.graphApiVersion}/${config.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(buildMetaWhatsAppTemplatePayload(
          recipient, payload, config.templateName, config.templateLanguage,
        )),
        signal: controller.signal,
      },
    );
    let data: unknown;
    try { data = await response.json(); } catch { data = null; }
    const messages = data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>).messages
      : undefined;
    const providerMessageId = Array.isArray(messages) && messages[0] && typeof messages[0] === 'object'
      ? (messages[0] as Record<string, unknown>).id
      : undefined;
    if (response.ok && typeof providerMessageId === 'string' && providerMessageId.length <= 200) {
      return {
        providerMessageId,
        result: {
          channel: 'whatsapp', configured: true, mode: 'sandbox', status: 'accepted',
          detail: 'Meta accepted the WhatsApp template message.',
        },
      };
    }
    return {
      result: {
        channel: 'whatsapp', configured: true, mode: 'sandbox', status: 'failed',
        detail: response.ok
          ? 'Meta response did not include a message identifier.'
          : 'Meta rejected the WhatsApp template message.',
      },
    };
  } catch (error) {
    return {
      result: {
        channel: 'whatsapp', configured: true, mode: 'sandbox',
        status: error instanceof Error && error.name === 'AbortError' ? 'unavailable' : 'failed',
        detail: error instanceof Error && error.name === 'AbortError'
          ? 'Meta request timed out; delivery outcome is unknown.'
          : 'Meta WhatsApp request failed.',
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}
