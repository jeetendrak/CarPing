import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeGatewayVerificationResponse } from './digitalQrPayment.ts';

test('HTTP 200 success=false UPI response becomes pending reconciliation', () => {
  const result = normalizeGatewayVerificationResponse({
    httpOk: true,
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

test('pending reconciliation never becomes a paid result', () => {
  const result = normalizeGatewayVerificationResponse({
    httpOk: true,
    data: {
      success: false,
      pendingReconciliation: true,
      orderId: 'ord_pending_456',
    },
  });
  assert.notEqual(result.type, 'paid');
});
