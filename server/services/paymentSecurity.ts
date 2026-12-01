import type { PaymentGatewayId } from '../../src/types/index.ts';

export function validateSavedProviderOrderId(
  savedProviderOrderId: unknown,
  clientProviderOrderId: unknown
): { ok: true; providerOrderId: string } | { ok: false; error: string } {
  const saved = String(savedProviderOrderId || '').trim();
  const client = String(clientProviderOrderId || '').trim();
  if (!saved) {
    return { ok: false, error: 'The saved provider order ID is missing.' };
  }
  if (!client || client !== saved) {
    return {
      ok: false,
      error: 'Client provider order ID does not match the saved provider order.',
    };
  }
  return { ok: true, providerOrderId: saved };
}

export function resolveHistoricalCredential<T>(
  order: Record<string, unknown>,
  resolver: (gatewayId: PaymentGatewayId, credentialVersionId: string) => Promise<T | null>
): Promise<
  | { ok: true; credential: T }
  | { ok: false; error: string }
> {
  const gatewayId = String(
    order.paymentGatewayId || order.selectedGateway || ''
  ) as PaymentGatewayId;
  const credentialVersionId = String(
    order.credentialVersionId || order.credentialVersion || ''
  );
  if (!credentialVersionId) {
    return Promise.resolve({
      ok: false,
      error:
        'This legacy pending order has no credential version and cannot be verified safely.',
    });
  }
  return resolver(gatewayId, credentialVersionId).then((credential) =>
    credential
      ? { ok: true as const, credential }
      : {
          ok: false as const,
          error:
            'The exact credential version saved on this order is unavailable.',
        }
  );
}

export function buildCredentialAuditMetadata(
  update: Record<string, unknown>
): Record<string, boolean> {
  return {
    primaryIdChanged: typeof update.primaryId === 'string',
    secretKeyChanged: typeof update.secretKey === 'string',
    secretKeyCleared:
      update.clearSecretKey === true || update.clearCredentials === true,
    webhookSecretChanged: typeof update.webhookSecret === 'string',
    webhookSecretCleared:
      update.clearWebhookSecret === true || update.clearCredentials === true,
    modeChanged: update.mode === 'sandbox' || update.mode === 'live',
  };
}

export function createStablePaymentId(
  provider: 'razorpay' | 'cashfree' | 'easebuzz' | 'google_upi' | 'dev_test',
  providerPaymentId: string
): string {
  if (provider === 'dev_test') return `tst_${providerPaymentId}`;
  const prefix: Record<
    'razorpay' | 'cashfree' | 'easebuzz' | 'google_upi' | 'dev_test',
    string
  > = {
    razorpay: 'rp',
    cashfree: 'cf',
    easebuzz: 'eb',
    google_upi: 'upi',
    dev_test: 'tst',
  };
  const key = providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return `${prefix[provider]}_${key}`.slice(0, 120);
}

export function validateEasebuzzTransactionContext(params: {
  savedProviderOrderId: unknown;
  callbackTxnId: unknown;
  easepayid: unknown;
}): { ok: true; txnId: string; easepayid: string } | { ok: false; error: string } {
  const saved = String(params.savedProviderOrderId || '').trim();
  const txn = String(params.callbackTxnId || '').trim();
  const easepayid = String(params.easepayid || '').trim();
  if (!saved) return { ok: false, error: 'Easebuzz saved transaction ID is missing.' };
  if (!txn || txn !== saved) {
    return { ok: false, error: 'Easebuzz transaction ID mismatch.' };
  }
  if (!easepayid) {
    return { ok: false, error: 'Easebuzz easepayid is missing.' };
  }
  return { ok: true, txnId: saved, easepayid };
}

export function validateWebhookIdentifiers(params: {
  savedProviderOrderId: unknown;
  webhookProviderOrderId: unknown;
  providerPaymentId: unknown;
  amount: unknown;
  currency: unknown;
  expectedAmount: unknown;
  successfulStatus: unknown;
  successStatus: string;
  providerName: string;
}): { ok: true } | { ok: false; error: string } {
  const saved = String(params.savedProviderOrderId || '').trim();
  const webhookOrder = String(params.webhookProviderOrderId || '').trim();
  const paymentId = String(params.providerPaymentId || '').trim();
  if (!saved || !webhookOrder || saved !== webhookOrder) {
    return { ok: false, error: `${params.providerName} provider order ID mismatch.` };
  }
  if (!paymentId) {
    return { ok: false, error: `${params.providerName} provider payment ID is missing.` };
  }
  if (params.currency !== 'INR') {
    return { ok: false, error: `${params.providerName} currency mismatch.` };
  }
  if (String(params.successfulStatus).toUpperCase() !== params.successStatus) {
    return { ok: false, error: `${params.providerName} payment status is not successful.` };
  }
  if (
    !Number.isFinite(Number(params.amount)) ||
    Number(params.amount) <= 0 ||
    Number(params.amount) !== Number(params.expectedAmount)
  ) {
    return { ok: false, error: `${params.providerName} payment amount mismatch.` };
  }
  return { ok: true };
}
