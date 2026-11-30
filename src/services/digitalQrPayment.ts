import type { PaymentGatewayId, PublicPaymentGatewayInfo } from '../types/index.ts';
import {
  apiFetch,
  isJsonResponse,
  NonJsonApiResponseError,
  parseJsonResponse,
} from './apiClient.ts';
import { FULLSTACK_APP_ORIGIN } from './tagFallback.ts';

interface RazorpayPaymentSuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, callback: (resp: { error?: { description?: string } }) => void) => void;
}

interface CashfreeInstance {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget?: '_modal' | '_self' | '_blank';
  }) => Promise<{
    error?: { message?: string };
    redirect?: boolean;
    paymentDetails?: { paymentMessage?: string };
  }>;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
    Cashfree?: (options: { mode: 'sandbox' | 'production' }) => CashfreeInstance;
  }
}

export interface CheckoutOrderResponse {
  success: boolean;
  orderId: string;
  invoiceNumber: string;
  totalAmount: number;
  currency: string;
  gateway: PaymentGatewayId;
  gatewayConfigured: boolean;
  gatewayMode: 'sandbox' | 'live';
  razorpay?: {
    configured: boolean;
    keyId: string | null;
    orderId: string | null;
  } | null;
  cashfree?: {
    configured: boolean;
    mode: 'sandbox' | 'production';
    orderId: string;
    paymentSessionId: string | null;
  } | null;
  easebuzz?: {
    configured: boolean;
    mode: 'sandbox' | 'live';
    accessKey: string | null;
    paymentUrl: string | null;
    txnId?: string | null;
  } | null;
  googleUpi?: {
    configured: boolean;
    upiId: string;
    merchantName: string;
    merchantCode: string;
    upiUri: string;
  } | null;
  devTestCheckoutAvailable: boolean;
}

export interface VerifiedPaymentResult {
  orderId: string;
  invoiceNumber: string;
  totalAmount: number;
  provider: string;
  paymentId?: string;
  provisionedTags: Array<{
    tagId: string;
    tagType: string;
    publicToken: string;
    activationPinFormatted?: string;
  }>;
}

export interface PendingReconciliationResult {
  pendingReconciliation: true;
  orderId: string;
  provider: 'google_upi';
  message: string;
}

export type GatewayPaymentResult =
  | { type: 'paid'; result: VerifiedPaymentResult }
  | { type: 'pending_reconciliation'; result: PendingReconciliationResult };

export function normalizeGatewayVerificationResponse(params: {
  httpOk: boolean;
  expectedOrderId: string;
  invoiceNumber?: string;
  totalAmount?: number;
  data: {
    success?: boolean;
    pendingReconciliation?: boolean;
    orderId?: string;
    paymentId?: string;
    provider?: string;
    provisionedTags?: VerifiedPaymentResult['provisionedTags'];
    error?: string;
  };
}): GatewayPaymentResult {
  if (!params.httpOk) {
    throw new Error(params.data.error || 'Payment verification failed.');
  }

  const expectedOrderId = String(params.expectedOrderId || '').trim();
  if (!expectedOrderId || params.data.orderId !== expectedOrderId) {
    throw new Error('Payment verification response order ID does not match the requested order.');
  }

  if (params.data.pendingReconciliation === true) {
    return {
      type: 'pending_reconciliation',
      result: {
        pendingReconciliation: true,
        orderId: expectedOrderId,
        provider: 'google_upi',
        message:
          params.data.error ||
          'Payment reference submitted. Your payment is awaiting Super Admin verification.',
      },
    };
  }

  if (params.data.success !== true) {
    throw new Error(params.data.error || 'Missing successful payment verification result.');
  }

  return {
    type: 'paid',
    result: {
      orderId: expectedOrderId,
      invoiceNumber: params.invoiceNumber || expectedOrderId,
      totalAmount: params.totalAmount || 0,
      provider: params.data.provider || 'verified',
      paymentId: params.data.paymentId,
      provisionedTags: params.data.provisionedTags || [],
    },
  };
}

let razorpaySdkPromise: Promise<boolean> | null = null;
let cashfreeSdkPromise: Promise<boolean> | null = null;

export function loadRazorpaySdk(): Promise<boolean> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(true);
  }
  if (!razorpaySdkPromise) {
    razorpaySdkPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => {
        razorpaySdkPromise = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }
  return razorpaySdkPromise;
}

export function loadCashfreeSdk(): Promise<boolean> {
  if (typeof window !== 'undefined' && window.Cashfree) {
    return Promise.resolve(true);
  }
  if (!cashfreeSdkPromise) {
    cashfreeSdkPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
      script.async = true;
      script.onload = () => resolve(Boolean(window.Cashfree));
      script.onerror = () => {
        cashfreeSdkPromise = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }
  return cashfreeSdkPromise;
}

export async function fetchAvailablePaymentGateways(): Promise<{
  gateways: PublicPaymentGatewayInfo[];
  devTestCheckoutAvailable: boolean;
}> {
  const res = await apiFetch('/api/payments/gateways');
  if (!res.ok || !isJsonResponse(res)) {
    return { gateways: [], devTestCheckoutAvailable: false };
  }
  const data = await parseJsonResponse<{
    gateways?: PublicPaymentGatewayInfo[];
    devTestCheckoutAvailable?: boolean;
  }>(res);
  return {
    gateways: Array.isArray(data.gateways) ? data.gateways : [],
    devTestCheckoutAvailable: Boolean(data.devTestCheckoutAvailable),
  };
}

export async function createGatewayOrder(params: {
  productId: string;
  quantity: number;
  gateway: PaymentGatewayId;
  tagId?: string;
  shippingDetails?: Record<string, string>;
  getIdToken: () => Promise<string | null>;
}): Promise<CheckoutOrderResponse> {
  const idToken = await params.getIdToken();
  if (!idToken) {
    throw new Error('Authentication session expired. Please sign in again.');
  }

  const createRes = await apiFetch('/api/orders/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      productId: params.productId,
      quantity: params.quantity,
      ...(params.tagId ? { tagId: params.tagId } : {}),
      shippingDetails: {
        ...(params.shippingDetails || {}),
        ...(params.tagId ? { targetTagId: params.tagId } : {}),
      },
    }),
  });

  let data: CheckoutOrderResponse & { error?: string };
  try {
    data = await parseJsonResponse<CheckoutOrderResponse & { error?: string }>(createRes);
  } catch (err) {
    if (err instanceof NonJsonApiResponseError) {
      throw new Error(
        `Payment checkout requires the CarPing API backend. Verify VITE_API_BASE_URL and ${FULLSTACK_APP_ORIGIN}.`
      );
    }
    throw err;
  }

  if (!createRes.ok || !data.orderId) {
    throw new Error(data.error || 'Could not initiate payment order.');
  }
  return data;
}

export async function verifyGatewayPayment(params: {
  payload: Record<string, unknown>;
  invoiceNumber?: string;
  totalAmount?: number;
  getIdToken: () => Promise<string | null>;
}): Promise<GatewayPaymentResult> {
  const idToken = await params.getIdToken();
  if (!idToken) {
    throw new Error('Authentication session expired. Please sign in again.');
  }

  const verifyRes = await apiFetch('/api/payments/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params.payload),
  });

  let verifyData: {
    success?: boolean;
    pendingReconciliation?: boolean;
    orderId?: string;
    paymentId?: string;
    provider?: string;
    provisionedTags?: VerifiedPaymentResult['provisionedTags'];
    error?: string;
  };
  try {
    verifyData = await parseJsonResponse(verifyRes);
  } catch (err) {
    if (err instanceof NonJsonApiResponseError) {
      throw new Error(
        `Payment verification endpoint returned non-JSON response. Check API backend for ${FULLSTACK_APP_ORIGIN}.`
      );
    }
    throw err;
  }

  return normalizeGatewayVerificationResponse({
    httpOk: verifyRes.ok,
    expectedOrderId: String(params.payload.orderId || ''),
    invoiceNumber: params.invoiceNumber,
    totalAmount: params.totalAmount,
    data: verifyData,
  });
}

export async function runRazorpaySdkModal(params: {
  order: CheckoutOrderResponse;
  description: string;
  prefill?: { name?: string; email?: string; contact?: string };
  getIdToken: () => Promise<string | null>;
}): Promise<VerifiedPaymentResult> {
  const { order, description, prefill, getIdToken } = params;
  if (!order.razorpay?.configured || !order.razorpay.keyId || !order.razorpay.orderId) {
    if (!order.devTestCheckoutAvailable) {
      throw new Error('Razorpay credentials are not configured on this server.');
    }
    const result = await verifyGatewayPayment({
      payload: { orderId: order.orderId, mode: 'dev_test' },
      invoiceNumber: order.invoiceNumber,
      totalAmount: order.totalAmount,
      getIdToken,
    });
    if (result.type !== 'paid') throw new Error(result.result.message);
    return result.result;
  }

  const loaded = await loadRazorpaySdk();
  if (!loaded || !window.Razorpay) {
    throw new Error(
      'Unable to load Razorpay Checkout SDK. Check your connection and retry.'
    );
  }

  const rzpPayment = await new Promise<RazorpayPaymentSuccess>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: order.razorpay!.keyId,
      amount: Math.round(order.totalAmount * 100),
      currency: 'INR',
      name: 'CarPing',
      description,
      order_id: order.razorpay!.orderId,
      prefill: {
        name: prefill?.name || undefined,
        email: prefill?.email || undefined,
        contact: prefill?.contact || undefined,
      },
      theme: { color: '#0B1D33' },
      handler: (response: RazorpayPaymentSuccess) => resolve(response),
      modal: {
        ondismiss: () => reject(new Error('Payment cancelled before completion.')),
      },
    });
    rzp.on('payment.failed', (failureResp) => {
      reject(
        new Error(failureResp?.error?.description || 'Razorpay payment failed. Please retry.')
      );
    });
    rzp.open();
  });

  const result = await verifyGatewayPayment({
    payload: {
      orderId: order.orderId,
      mode: 'razorpay',
      razorpay_order_id: rzpPayment.razorpay_order_id,
      razorpay_payment_id: rzpPayment.razorpay_payment_id,
      razorpay_signature: rzpPayment.razorpay_signature,
    },
    invoiceNumber: order.invoiceNumber,
    totalAmount: order.totalAmount,
    getIdToken,
  });
  if (result.type !== 'paid') throw new Error(result.result.message);
  return result.result;
}

export async function runCashfreeSdkModal(params: {
  order: CheckoutOrderResponse;
  getIdToken: () => Promise<string | null>;
}): Promise<VerifiedPaymentResult> {
  const { order, getIdToken } = params;
  if (!order.cashfree?.configured || !order.cashfree.paymentSessionId) {
    if (!order.devTestCheckoutAvailable) {
      throw new Error('Cashfree credentials are not configured on this server.');
    }
    const result = await verifyGatewayPayment({
      payload: {
        orderId: order.orderId,
        mode: 'cashfree',
        cashfreeOrderId: order.orderId,
      },
      invoiceNumber: order.invoiceNumber,
      totalAmount: order.totalAmount,
      getIdToken,
    });
    if (result.type !== 'paid') throw new Error(result.result.message);
    return result.result;
  }

  const loaded = await loadCashfreeSdk();
  if (!loaded || !window.Cashfree) {
    throw new Error('Unable to load Cashfree Checkout SDK.');
  }

  const cashfree = window.Cashfree({
    mode: order.cashfree.mode === 'production' ? 'production' : 'sandbox',
  });
  const cfResult = await cashfree.checkout({
    paymentSessionId: order.cashfree.paymentSessionId,
    redirectTarget: '_modal',
  });

  if (cfResult.error) {
    throw new Error(cfResult.error.message || 'Cashfree payment cancelled or failed.');
  }

  const result = await verifyGatewayPayment({
    payload: {
      orderId: order.orderId,
      mode: 'cashfree',
      cashfreeOrderId: order.cashfree.orderId || order.orderId,
    },
    invoiceNumber: order.invoiceNumber,
    totalAmount: order.totalAmount,
    getIdToken,
  });
  if (result.type !== 'paid') throw new Error(result.result.message);
  return result.result;
}

export async function payForDigitalQrTag(params: {
  tagId: string;
  gateway?: PaymentGatewayId;
  getIdToken: () => Promise<string | null>;
  userEmail?: string | null;
  userName?: string | null;
}): Promise<{
  orderId: string;
  invoiceNumber: string;
  totalAmount: number;
}> {
  const order = await createGatewayOrder({
    productId: 'prod_digital_qr',
    quantity: 1,
    gateway: params.gateway || 'razorpay',
    tagId: params.tagId,
    getIdToken: params.getIdToken,
  });

  if (order.gateway === 'easebuzz' || order.gateway === 'google_upi') {
    throw new Error(
      `${order.gateway === 'google_upi' ? 'Google Pay / Direct UPI' : 'Easebuzz'} requires the interactive checkout modal (DigitalQrPayModal).`
    );
  }

  if (order.gateway === 'cashfree') {
    const verified = await runCashfreeSdkModal({
      order,
      getIdToken: params.getIdToken,
    });
    return {
      orderId: verified.orderId,
      invoiceNumber: verified.invoiceNumber,
      totalAmount: verified.totalAmount,
    };
  }

  const verified = await runRazorpaySdkModal({
    order,
    description: `Digital CarPing QR Activation (${params.tagId})`,
    prefill: {
      name: params.userName || undefined,
      email: params.userEmail || undefined,
    },
    getIdToken: params.getIdToken,
  });
  return {
    orderId: verified.orderId,
    invoiceNumber: verified.invoiceNumber,
    totalAmount: verified.totalAmount,
  };
}
