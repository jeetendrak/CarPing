export type ProviderDeliveryState =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export type SafeDeliveryErrorCategory =
  | 'invalid_recipient'
  | 'window_or_template_required'
  | 'provider_rejected'
  | 'transient_provider_error'
  | 'unknown';

/** Private backend record; do not expose provider identifiers or errors to browsers. */
export interface PrivateDeliveryAttempt {
  attemptId: string;
  conversationId: string;
  messageId: string;
  provider: 'meta_whatsapp';
  providerMessageId?: string;
  attemptNumber: number;
  state: ProviderDeliveryState;
  createdAt: unknown;
  updatedAt: unknown;
  safeErrorCategory?: SafeDeliveryErrorCategory;
  retryAt?: unknown;
}
