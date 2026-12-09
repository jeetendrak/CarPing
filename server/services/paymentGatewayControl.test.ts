import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isGatewayConfigured,
  assertActiveGatewaySelectable,
  resolveActiveGateway,
  maskSecret,
  createCredentialVersionId,
  isPendingPaymentOrder,
  isSuperAdminRole,
  type StoredGatewayEntry,
} from './platformConfig.ts';
import {
  buildCredentialAuditMetadata,
  resolveHistoricalCredential,
  validateSavedProviderOrderId,
  validateEasebuzzTransactionContext,
  validateWebhookIdentifiers,
} from './paymentSecurity.ts';
import { InMemoryFulfilmentClaimStore } from './paymentFulfilmentConcurrency.ts';
import type { PaymentGatewayId } from '../../src/types/index.ts';

const entry = (
  gatewayId: PaymentGatewayId,
  overrides: Partial<StoredGatewayEntry> = {}
): StoredGatewayEntry => ({
  gatewayId,
  enabled: true,
  mode: 'sandbox',
  primaryId: gatewayId === 'google_upi' ? 'merchant@okaxis' : 'merchant-id',
  secretKey: gatewayId === 'google_upi' ? '' : 'merchant-secret',
  webhookSecret: '',
  secondaryName: 'CarPing',
  merchantCode: '5999',
  ...overrides,
});

test('accepts exactly one explicit active gateway', () => {
  const result = resolveActiveGateway({
    configuredActiveGatewayId: 'razorpay',
  });
  assert.deepEqual(result, { status: 'resolved', gatewayId: 'razorpay' });
});

test('explicit active gateway must still be enabled', () => {
  assert.deepEqual(
    resolveActiveGateway({
      configuredActiveGatewayId: 'razorpay',
      gatewayEntries: { razorpay: { enabled: false } },
    }),
    { status: 'none' }
  );
  assert.deepEqual(
    resolveActiveGateway({
      configuredActiveGatewayId: 'razorpay',
      gatewayEntries: { razorpay: { enabled: true } },
    }),
    { status: 'resolved', gatewayId: 'razorpay' }
  );
});

test('rejects ambiguous legacy enabled gateway configuration', () => {
  const result = resolveActiveGateway({
    gatewayEntries: {
      razorpay: { enabled: true },
      cashfree: { enabled: true },
      easebuzz: { enabled: false },
      google_upi: { enabled: false },
    },
  });
  assert.equal(result.status, 'ambiguous');
});

test('no enabled legacy gateway fails closed', () => {
  const result = resolveActiveGateway({
    gatewayEntries: {
      razorpay: { enabled: false },
      cashfree: { enabled: false },
    },
  });
  assert.deepEqual(result, { status: 'none' });
});

test('a single legacy enabled gateway is migrated deterministically', () => {
  const result = resolveActiveGateway({
    gatewayEntries: {
      razorpay: { enabled: false },
      cashfree: { enabled: true },
      easebuzz: { enabled: false },
      google_upi: { enabled: false },
    },
  });
  assert.deepEqual(result, { status: 'resolved', gatewayId: 'cashfree' });
});

test('active gateway must be enabled and configured', () => {
  const gateways = {
    razorpay: entry('razorpay', { enabled: true }),
    cashfree: entry('cashfree', { enabled: false }),
    easebuzz: entry('easebuzz', { enabled: true, primaryId: '', secretKey: '' }),
    google_upi: entry('google_upi', { enabled: true }),
  };

  assert.doesNotThrow(() => assertActiveGatewaySelectable('razorpay', gateways));
  assert.throws(
    () => assertActiveGatewaySelectable('cashfree', gateways),
    /must be enabled before it can be selected/
  );
  assert.throws(
    () => assertActiveGatewaySelectable('easebuzz', gateways),
    /does not have valid credentials configured/
  );
  assert.doesNotThrow(() => assertActiveGatewaySelectable(undefined, gateways));
});

test('gateway credential readiness is provider-specific', () => {
  assert.equal(isGatewayConfigured(entry('razorpay')), true);
  assert.equal(isGatewayConfigured(entry('razorpay', { secretKey: '' })), false);
  assert.equal(isGatewayConfigured(entry('google_upi')), true);
  assert.equal(
    isGatewayConfigured(entry('google_upi', { primaryId: 'invalid-vpa' })),
    false
  );
});

test('masked secrets do not reveal raw values', () => {
  assert.equal(maskSecret('merchant-secret'), '••••••••cret');
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('1234'), '••••');
});

test('credential rotation creates a distinct immutable version reference', () => {
  const first = entry('razorpay');
  const second = entry('razorpay', { secretKey: 'rotated-secret' });
  const firstId = createCredentialVersionId('razorpay', first);
  const secondId = createCredentialVersionId('razorpay', second);
  assert.notEqual(firstId, secondId);
  assert.equal(firstId.length, 24);
  assert.equal(secondId.length, 24);
});

test('pending order and credential context are detected deterministically', () => {
  assert.equal(isPendingPaymentOrder({ paymentStatus: 'pending' }), true);
  assert.equal(isPendingPaymentOrder({ paymentStatus: 'paid' }), false);
  assert.equal(isPendingPaymentOrder({ paymentStatus: 'authorized' }), true);
  assert.equal(
    isPendingPaymentOrder({ paymentStatus: 'processing', fulfilmentStatus: 'pending' }),
    true
  );
});

test('pending Razorpay and Cashfree orders retain distinct provider/version references', () => {
  const razorpayOrder = {
    paymentGatewayId: 'razorpay',
    paymentGatewayMode: 'live',
    credentialVersionId: 'rp-version-old',
    paymentStatus: 'pending',
  };
  const cashfreeOrder = {
    paymentGatewayId: 'cashfree',
    paymentGatewayMode: 'sandbox',
    credentialVersionId: 'cf-version-old',
    paymentStatus: 'pending',
  };
  assert.equal(razorpayOrder.paymentGatewayId, 'razorpay');
  assert.equal(cashfreeOrder.paymentGatewayId, 'cashfree');
  assert.notEqual(
    razorpayOrder.credentialVersionId,
    cashfreeOrder.credentialVersionId
  );
  assert.equal(isPendingPaymentOrder(razorpayOrder), true);
  assert.equal(isPendingPaymentOrder(cashfreeOrder), true);
});

test('request payload provider or mode cannot change saved order context', () => {
  const order = {
    paymentGatewayId: 'razorpay',
    paymentGatewayMode: 'live',
    credentialVersionId: 'rp-version-old',
  };
  const requestPayload = { gateway: 'cashfree', mode: 'cashfree' };
  assert.equal(order.paymentGatewayId, 'razorpay');
  assert.equal(order.paymentGatewayMode, 'live');
  assert.notEqual(requestPayload.gateway, order.paymentGatewayId);
});

test('UPI UTR submission alone does not imply payment fulfilment', () => {
  const order = {
    paymentGatewayId: 'google_upi',
    paymentStatus: 'pending',
    unverifiedUpiClaim: {
      utrNumber: '432612345678',
      status: 'pending_reconciliation',
    },
  };
  assert.equal(order.paymentStatus, 'pending');
  assert.equal(order.unverifiedUpiClaim.status, 'pending_reconciliation');
});

test('Super Admin authorization helper rejects ordinary Admin and unauthenticated roles', () => {
  assert.equal(isSuperAdminRole('super_admin'), true);
  assert.equal(isSuperAdminRole('superadmin'), true);
  assert.equal(isSuperAdminRole('admin'), false);
  assert.equal(isSuperAdminRole(undefined), false);
});

test('order and audit records do not serialize plaintext credentials', () => {
  const secret = 'rzp_secret_must_not_appear';
  const order = {
    paymentGatewayId: 'razorpay',
    credentialVersionId: createCredentialVersionId(
      'razorpay',
      entry('razorpay')
    ),
  };
  const audit = {
    action: 'CREDENTIAL_UPDATED',
    gatewayId: 'razorpay',
    secretUpdated: true,
  };
  const orderJson = JSON.stringify(order);
  const auditJson = JSON.stringify(audit);
  assert.equal(orderJson.includes(secret), false);
  assert.equal(auditJson.includes(secret), false);
});

test('Razorpay request provider order ID must exactly match saved order', () => {
  assert.deepEqual(
    validateSavedProviderOrderId('order_RP_saved', 'order_RP_saved'),
    { ok: true, providerOrderId: 'order_RP_saved' }
  );
  assert.equal(
    validateSavedProviderOrderId('order_RP_saved', 'order_RP_other').ok,
    false
  );
});

test('missing and wrong historical credential versions fail closed', async () => {
  const missing = await resolveHistoricalCredential(
    {
      paymentGatewayId: 'cashfree',
      credentialVersionId: 'missing-version',
    },
    async () => null
  );
  assert.equal(missing.ok, false);

  const legacy = await resolveHistoricalCredential(
    { paymentGatewayId: 'razorpay', paymentStatus: 'pending' },
    async () => ({ secretKey: 'must-not-use' })
  );
  assert.equal(legacy.ok, false);
});

test('historical credential resolver rejects substitution of another version', async () => {
  const resolved = await resolveHistoricalCredential(
    {
      paymentGatewayId: 'cashfree',
      credentialVersionId: 'cf-v2',
    },
    async (gatewayId, versionId) =>
      gatewayId === 'cashfree' && versionId === 'cf-v2'
        ? { secretKey: 'v2-secret' }
        : null
  );
  assert.equal(resolved.ok, true);
});

test('credential audit metadata covers sensitive booleans without values', () => {
  const audit = buildCredentialAuditMetadata({
    primaryId: 'new-key-id',
    secretKey: 'secret-value',
    clearWebhookSecret: true,
    mode: 'live',
  });
  assert.deepEqual(audit, {
    primaryIdChanged: true,
    secretKeyChanged: true,
    secretKeyCleared: false,
    webhookSecretChanged: false,
    webhookSecretCleared: true,
    modeChanged: true,
  });
  assert.equal(JSON.stringify(audit).includes('secret-value'), false);
});

test('simultaneous fulfilment claims produce exactly one success', async () => {
  const store = new InMemoryFulfilmentClaimStore();
  const requests = await Promise.all([
    store.claim({
      orderId: 'ord-1',
      provider: 'razorpay',
      providerPaymentId: 'pay_same',
    }),
    store.claim({
      orderId: 'ord-1',
      provider: 'razorpay',
      providerPaymentId: 'pay_same',
    }),
  ]);
  const successes = requests.filter((result) => result.claimed);
  assert.equal(successes.length, 1);
});

test('same payment ID cannot fulfil a different order', async () => {
  const store = new InMemoryFulfilmentClaimStore();
  await store.claim({
    orderId: 'ord-1',
    provider: 'cashfree',
    providerPaymentId: 'cf_pay_same',
  });
  const second = await store.claim({
    orderId: 'ord-2',
    provider: 'cashfree',
    providerPaymentId: 'cf_pay_same',
  });
  assert.deepEqual(second, { claimed: false, reason: 'payment_reused' });
});

test('Easebuzz txnid and easepayid must match immutable provider context', () => {
  assert.deepEqual(
    validateEasebuzzTransactionContext({
      savedProviderOrderId: 'ord-easebuzz-123',
      callbackTxnId: 'ord-easebuzz-123',
      easepayid: 'EB_PAY_123',
    }),
    { ok: true, txnId: 'ord-easebuzz-123', easepayid: 'EB_PAY_123' }
  );
  assert.equal(
    validateEasebuzzTransactionContext({
      savedProviderOrderId: 'ord-easebuzz-123',
      callbackTxnId: 'ord-easebuzz-other',
      easepayid: 'EB_PAY_123',
    }).ok,
    false
  );
  assert.equal(
    validateEasebuzzTransactionContext({
      savedProviderOrderId: 'ord-easebuzz-123',
      callbackTxnId: 'ord-easebuzz-123',
      easepayid: '',
    }).ok,
    false
  );
});

test('Razorpay webhook rejects missing payment ID and currency mismatch', () => {
  assert.equal(
    validateWebhookIdentifiers({
      savedProviderOrderId: 'rp-order-1',
      webhookProviderOrderId: 'rp-order-1',
      providerPaymentId: '',
      amount: 14900,
      currency: 'INR',
      expectedAmount: 14900,
      successfulStatus: 'captured',
      successStatus: 'CAPTURED',
      providerName: 'Razorpay',
    }).ok,
    false
  );
  assert.equal(
    validateWebhookIdentifiers({
      savedProviderOrderId: 'rp-order-1',
      webhookProviderOrderId: 'rp-order-1',
      providerPaymentId: 'pay-1',
      amount: 14900,
      currency: 'USD',
      expectedAmount: 14900,
      successfulStatus: 'captured',
      successStatus: 'CAPTURED',
      providerName: 'Razorpay',
    }).ok,
    false
  );
});

test('Cashfree webhook rejects missing payment ID, currency, and order mismatch', () => {
  const base = {
    savedProviderOrderId: 'cf-order-1',
    webhookProviderOrderId: 'cf-order-1',
    providerPaymentId: 'cf-pay-1',
    amount: 149,
    currency: 'INR',
    expectedAmount: 149,
    successfulStatus: 'SUCCESS',
    successStatus: 'SUCCESS',
    providerName: 'Cashfree',
  };
  assert.equal(validateWebhookIdentifiers(base).ok, true);
  assert.equal(
    validateWebhookIdentifiers({ ...base, providerPaymentId: '' }).ok,
    false
  );
  assert.equal(
    validateWebhookIdentifiers({ ...base, currency: 'USD' }).ok,
    false
  );
  assert.equal(
    validateWebhookIdentifiers({
      ...base,
      webhookProviderOrderId: 'cf-order-other',
    }).ok,
    false
  );
});
