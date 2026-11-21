import { FULLSTACK_APP_ORIGIN, isJsonResponse } from './tagFallback.ts';

interface RazorpayPaymentSuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, callback: (resp: { error?: { description?: string } }) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

let razorpaySdkPromise: Promise<boolean> | null = null;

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

export async function payForDigitalQrTag(params: {
  tagId: string;
  getIdToken: () => Promise<string | null>;
  userEmail?: string | null;
  userName?: string | null;
}): Promise<{
  orderId: string;
  invoiceNumber: string;
  totalAmount: number;
}> {
  const { tagId, getIdToken, userEmail, userName } = params;
  const idToken = await getIdToken();
  if (!idToken) {
    throw new Error('Authentication session expired. Please sign in again.');
  }

  const createRes = await fetch('/api/orders/checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      productId: 'prod_digital_qr',
      quantity: 1,
      tagId,
      shippingDetails: {
        targetTagId: tagId,
      },
    }),
  });

  if (!isJsonResponse(createRes)) {
    throw new Error(
      `Razorpay payment checkout requires the full-stack server API. Please complete payment at ${FULLSTACK_APP_ORIGIN}/dashboard/tags`
    );
  }

  const createData = (await createRes.json()) as {
    orderId?: string;
    invoiceNumber?: string;
    totalAmount?: number;
    razorpayConfigured?: boolean;
    razorpayKeyId?: string | null;
    razorpayOrderId?: string | null;
    devTestCheckoutAvailable?: boolean;
    error?: string;
  };

  if (!createRes.ok || !createData.orderId) {
    throw new Error(createData.error || 'Could not initiate payment for Digital QR tag.');
  }

  if (!createData.razorpayConfigured && !createData.devTestCheckoutAvailable) {
    throw new Error('Payment gateway is not configured on this server.');
  }

  let verifyPayload: Record<string, unknown>;

  if (createData.razorpayConfigured) {
    if (!createData.razorpayKeyId || !createData.razorpayOrderId) {
      throw new Error('Razorpay payment order could not be initialized.');
    }
    const loaded = await loadRazorpaySdk();
    if (!loaded || !window.Razorpay) {
      throw new Error(
        'Unable to load Razorpay Checkout SDK. Please check your internet connection and retry.'
      );
    }

    const rzpPayment = await new Promise<RazorpayPaymentSuccess>((resolve, reject) => {
      const rzp = new window.Razorpay!({
        key: createData.razorpayKeyId,
        amount: Math.round((createData.totalAmount || 149) * 100),
        currency: 'INR',
        name: 'CarPing',
        description: `Digital CarPing QR Activation (${tagId})`,
        order_id: createData.razorpayOrderId,
        prefill: {
          name: userName || undefined,
          email: userEmail || undefined,
        },
        theme: { color: '#0B1D33' },
        handler: (response: RazorpayPaymentSuccess) => resolve(response),
        modal: {
          ondismiss: () => reject(new Error('Payment cancelled before completion.')),
        },
      });

      rzp.on('payment.failed', (failureResp) => {
        reject(
          new Error(
            failureResp?.error?.description || 'Razorpay payment failed. Please retry.'
          )
        );
      });
      rzp.open();
    });

    verifyPayload = {
      orderId: createData.orderId,
      mode: 'razorpay',
      razorpay_order_id: rzpPayment.razorpay_order_id,
      razorpay_payment_id: rzpPayment.razorpay_payment_id,
      razorpay_signature: rzpPayment.razorpay_signature,
    };
  } else {
    verifyPayload = {
      orderId: createData.orderId,
      mode: 'dev_test',
    };
  }

  const verifyRes = await fetch('/api/payments/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(verifyPayload),
  });

  if (!isJsonResponse(verifyRes)) {
    throw new Error(
      `Payment verification endpoint unavailable on static hosting. Complete payment at ${FULLSTACK_APP_ORIGIN}/dashboard/tags`
    );
  }

  const verifyData = (await verifyRes.json()) as {
    success?: boolean;
    error?: string;
  };
  if (!verifyRes.ok) {
    throw new Error(verifyData.error || 'Payment verification failed.');
  }

  return {
    orderId: createData.orderId,
    invoiceNumber: createData.invoiceNumber || createData.orderId,
    totalAmount: createData.totalAmount || 149,
  };
}
