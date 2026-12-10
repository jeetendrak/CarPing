import crypto from 'node:crypto';
import net from 'node:net';

export type MessageProvider = 'meta' | 'msg91';
export type NotificationProvider = MessageProvider | 'exotel';
export type MessageDeliveryStatus = 'accepted' | 'sent' | 'delivered' | 'failed' | 'unknown';
export type CallDeliveryStatus = 'requested' | 'initiated' | 'ringing' | 'answered' | 'completed' | 'failed' | 'unknown';

export interface AlertTemplateValues {
  alertId: string;
  vehicleLabel: string;
  issueCategory: string;
  urgency: string;
  dashboardLink: string;
}

export interface BuiltProviderRequest {
  provider: MessageProvider | 'exotel';
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export function buildExotelCallRequest(params: {
  accountSid: string;
  apiKey: string;
  apiToken: string;
  subdomain: 'api.exotel.com' | 'api.in.exotel.com';
  virtualNumber: string;
  visitorPhone: string;
  ownerPhone: string;
  notificationId: string;
  participantConsentStatus: 'unverified' | 'verified';
}): BuiltProviderRequest {
  if (params.participantConsentStatus !== 'verified') {
    throw new Error('Exotel calls require server-verified participant consent.');
  }
  const visitorPhone = normalizeE164(params.visitorPhone);
  const ownerPhone = normalizeE164(params.ownerPhone);
  if (!visitorPhone || !ownerPhone) throw new Error('Both masked-call participants must have valid E.164 phone numbers.');
  if (!/^[A-Za-z0-9_-]{2,128}$/.test(params.accountSid)) throw new Error('Invalid Exotel account SID.');
  const virtualNumber = normalizeE164(params.virtualNumber);
  if (!virtualNumber) throw new Error('Invalid configured Exotel virtual number.');
  const auth = Buffer.from(`${params.apiKey}:${params.apiToken}`).toString('base64');
  return {
    provider: 'exotel',
    endpoint: `https://${params.subdomain}/v1/Accounts/${params.accountSid}/Calls/connect`,
    headers: {
      authorization: `Basic ${auth}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: {
      From: visitorPhone,
      To: ownerPhone,
      CallerId: virtualNumber,
      CallType: 'trans',
      StatusCallbackEvents: 'both',
      StatusCallbackContentType: 'application/json',
      CustomField: params.notificationId.slice(0, 128),
    },
  };
}

export function parseMetaProviderMessageId(body: unknown): string | null {
  const messages = (body as { messages?: Array<{ id?: unknown }> } | null)?.messages;
  const id = messages?.[0]?.id;
  return typeof id === 'string' && id.length <= 200 ? id : null;
}

export function parseMsg91RequestId(body: unknown): string | null {
  const obj = body as { message?: unknown; request_id?: unknown; data?: { requestId?: unknown; message_uuid?: unknown } } | null;
  const id = obj?.data?.requestId || obj?.data?.message_uuid || obj?.request_id || obj?.message;
  return typeof id === 'string' && id.length <= 200 ? id : null;
}

export function parseExotelCallId(body: unknown): string | null {
  const call = (body as { Call?: { Sid?: unknown } } | null)?.Call;
  const id = call?.Sid;
  return typeof id === 'string' && id.length <= 200 ? id : null;
}

export function parseMetaSendResponse(body: unknown): { status: 'accepted' | 'failed'; providerId: string | null } {
  const providerId = parseMetaProviderMessageId(body);
  return { status: providerId ? 'accepted' : 'failed', providerId };
}

export function parseMsg91SendResponse(body: unknown): { status: 'accepted' | 'failed'; providerId: string | null } {
  const providerId = parseMsg91RequestId(body);
  const hasError = (body as { hasError?: unknown } | null)?.hasError === true;
  return { status: providerId && !hasError ? 'accepted' : 'failed', providerId: hasError ? null : providerId };
}

export function parseExotelCallResponse(body: unknown): { status: CallDeliveryStatus; providerId: string | null } {
  const providerId = parseExotelCallId(body);
  if (!providerId) return { status: 'failed', providerId: null };
  const call = (body as { Call?: { Status?: unknown } } | null)?.Call;
  const state = normalizeExotelCallStatus(call?.Status);
  return { status: state === 'unknown' ? 'initiated' : state, providerId };
}

export function normalizeE164(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) return null;
  return cleaned;
}

function safeTemplateValues(values: AlertTemplateValues): Record<string, string> {
  return {
    alert_reference: values.alertId.slice(-8).toUpperCase(),
    vehicle: values.vehicleLabel.slice(0, 60),
    issue: values.issueCategory.slice(0, 80),
    urgency: values.urgency.slice(0, 20).toUpperCase(),
    dashboard_link: values.dashboardLink.slice(0, 180),
  };
}

export function buildMetaWhatsAppRequest(params: {
  recipient: string;
  values: AlertTemplateValues;
  templateName: string;
  language: string;
  apiVersion: string;
  phoneNumberId: string;
  accessToken?: string;
}): BuiltProviderRequest {
  const recipient = normalizeE164(params.recipient);
  if (!recipient) throw new Error('Invalid WhatsApp recipient number.');
  if (!/^[a-z0-9_]{1,128}$/i.test(params.templateName)) throw new Error('Invalid approved WhatsApp template.');
  if (!/^v\d+\.\d+$/.test(params.apiVersion)) throw new Error('Invalid Meta Graph API version.');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(params.phoneNumberId)) throw new Error('Invalid WhatsApp phone number ID.');
  if (!/^[a-z]{2,3}_[A-Z]{2}$/.test(params.language)) throw new Error('Invalid WhatsApp template language.');
  const allowedValues = safeTemplateValues(params.values);
  return {
    provider: 'meta',
    endpoint: `https://graph.facebook.com/${params.apiVersion}/${params.phoneNumberId}/messages`,
    headers: {
      'content-type': 'application/json',
      ...(params.accessToken ? { authorization: `Bearer ${params.accessToken}` } : {}),
    },
    body: {
      messaging_product: 'whatsapp',
      to: recipient.slice(1),
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: params.language },
        components: [{
          type: 'body',
          parameters: Object.values(allowedValues).map((text) => ({ type: 'text', text })),
        }],
      },
    },
  };
}

export function buildMsg91SmsRequest(params: {
  recipient: string;
  values: AlertTemplateValues;
  templateId: string;
  senderId: string;
  dltTemplateId: string;
  authKey?: string;
}): BuiltProviderRequest {
  const recipient = normalizeE164(params.recipient);
  if (!recipient) throw new Error('Invalid SMS recipient number.');
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(params.templateId)) throw new Error('Invalid configured MSG91 template ID.');
  if (!/^[A-Za-z0-9]{1,11}$/.test(params.senderId)) throw new Error('Invalid configured MSG91 sender ID.');
  if (!/^\d{8,20}$/.test(params.dltTemplateId)) throw new Error('Invalid configured DLT template ID.');
  const templateValues = safeTemplateValues(params.values);
  return {
    provider: 'msg91',
    endpoint: 'https://control.msg91.com/api/v5/flow',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(params.authKey ? { authkey: params.authKey } : {}),
    },
    body: {
      template_id: params.templateId,
      sender: params.senderId,
      recipients: [{
        mobiles: recipient.slice(1),
        VAR1: templateValues.alert_reference,
        VAR2: templateValues.vehicle,
        VAR3: templateValues.issue,
        VAR4: templateValues.urgency,
        VAR5: templateValues.dashboard_link,
        DLT_TE_ID: params.dltTemplateId,
        CRQID: params.values.alertId.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 52),
      }],
    },
  };
}

export class NotificationProviderTransportDisabledError extends Error {
  constructor(provider: NotificationProvider) {
    super(`Outbound ${provider} notification transport is disabled in this mock-only phase.`);
    this.name = 'NotificationProviderTransportDisabledError';
  }
}

/** Central transport boundary. It intentionally performs no network I/O in Stage 5. */
export async function sendProviderHttp(_request: BuiltProviderRequest): Promise<never> {
  throw new NotificationProviderTransportDisabledError(_request.provider);
}

/** Used by simulated call dispatch, where no real request object is constructed. */
export async function blockProviderTransport(provider: NotificationProvider): Promise<never> {
  throw new NotificationProviderTransportDisabledError(provider);
}

export function verifyCallbackAuthorization(header: unknown, expected: string): boolean {
  if (typeof header !== 'string') return false;
  const match = /^Bearer ([^\s]{16,512})$/.exec(header);
  return Boolean(match && verifyCallbackToken(match[1], expected));
}

export function verifyMetaWebhookSignature(rawBody: Buffer, signature: unknown, appSecret: string): boolean {
  if (!appSecret || typeof signature !== 'string' || !signature.startsWith('sha256=')) return false;
  const suppliedHex = signature.slice('sha256='.length);
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  const supplied = Buffer.from(suppliedHex, 'hex');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

export function verifyCallbackToken(supplied: unknown, expected: string): boolean {
  if (typeof supplied !== 'string' || !expected) return false;
  const actualBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

export function normalizeMetaStatus(status: unknown): MessageDeliveryStatus {
  if (status === 'accepted' || status === 'sent' || status === 'delivered' || status === 'failed') return status;
  return 'unknown';
}

export function normalizeMsg91Status(status: unknown, description?: unknown): MessageDeliveryStatus {
  const key = String(status ?? description ?? '').trim().toLowerCase();
  if (key === '1' || key === 'delivered') return 'delivered';
  if (key === '2' || key === '9' || key === '16' || key === '17' || key === '25' || key === 'failed' || key === 'rejected' || key === 'blocked') return 'failed';
  if (key === 'queued' || key === 'accepted') return 'accepted';
  return 'unknown';
}

export function normalizeExotelCallStatus(status: unknown): CallDeliveryStatus {
  const key = String(status ?? '').trim().toLowerCase();
  if (key === 'queued') return 'initiated';
  if (key === 'ringing') return 'ringing';
  if (key === 'answered' || key === 'in-progress') return 'answered';
  if (key === 'completed') return 'completed';
  if (key === 'failed' || key === 'busy' || key === 'no-answer') return 'failed';
  return 'unknown';
}

export function exotelCallbackEventIdentity(
  providerCallId: string,
  status: string,
  timestamp = ''
): string {
  return JSON.stringify([providerCallId, status, timestamp]);
}

export function isAllowedProviderCallbackIp(
  remoteAddress: string,
  allowedIps: string[],
  ingressMode: string
): boolean {
  if (ingressMode !== 'direct_peer') return false;
  const normalized = remoteAddress.replace(/^::ffff:/, '');
  if (!net.isIP(normalized)) return false;
  const configuredIps = allowedIps.map((ip) => ip.trim()).filter(Boolean);
  if (configuredIps.length === 0) return false;

  const normalizedConfiguredIps = configuredIps.map((ip) => ip.replace(/^::ffff:/, ''));
  if (normalizedConfiguredIps.some((ip) => !net.isIP(ip))) return false;

  return normalizedConfiguredIps.includes(normalized);
}
