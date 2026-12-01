import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeGatewayVerificationResponse } from './digitalQrPayment.ts';

test('explicit UPI pending response stays pending and matches the requested order', () => {
  const result = normalizeGatewayVerificationResponse({
    httpOk: true,
    expectedOrderId: 'ord_pending_123',
    data: {
      success: false,
      pendingReconciliation: true,
      orderId: 'ord_pending_123',
      error:
        'Payment reference submitted. Your payment is awaiting Super Admin verification.',
    },
  });
  assert.equal(result.type, 'pending_reconciliation');
  assert.equal(result.result.orderId, 'ord_pending_123');
});

test('explicit successful response is paid only for the exact requested order', () => {
  const result = normalizeGatewayVerificationResponse({
    httpOk: true,
    expectedOrderId: 'ord_paid_123',
    invoiceNumber: 'CP-2026-123',
    totalAmount: 149,
    data: {
      success: true,
      orderId: 'ord_paid_123',
      provider: 'razorpay',
      paymentId: 'rp_payment_123',
      provisionedTags: [],
    },
  });
  assert.equal(result.type, 'paid');
  if (result.type === 'paid') {
    assert.equal(result.result.orderId, 'ord_paid_123');
    assert.equal(result.result.totalAmount, 149);
  }
});

test('success response for a different order is rejected', () => {
  assert.throws(
    () => normalizeGatewayVerificationResponse({
      httpOk: true,
      expectedOrderId: 'ord_requested_123',
      data: { success: true, orderId: 'ord_other_123' },
    }),
    /order ID does not match/
  );
});

test('HTTP 200 without an explicit success flag is not treated as paid', () => {
  assert.throws(
    () => normalizeGatewayVerificationResponse({
      httpOk: true,
      expectedOrderId: 'ord_missing_success_123',
      data: { orderId: 'ord_missing_success_123' },
    }),
    /Missing successful payment verification/
  );
});

test('pending reconciliation for a different order is rejected', () => {
  assert.throws(
    () => normalizeGatewayVerificationResponse({
      httpOk: true,
      expectedOrderId: 'ord_requested_456',
      data: {
        success: false,
        pendingReconciliation: true,
        orderId: 'ord_other_456',
      },
    }),
    /order ID does not match/
  );
});
