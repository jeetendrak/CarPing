import React, { useEffect, useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { CheckCircle2, CreditCard, Package, ShieldAlert } from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import type { CatalogProduct } from '../../types/index.ts';
import { QrSticker } from '../../components/QrSticker.tsx';
import {
  DEFAULT_CATALOG_PRODUCTS,
  FULLSTACK_APP_ORIGIN,
  isJsonResponse,
} from '../../services/tagFallback.ts';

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

let razorpayScriptPromise: Promise<boolean> | null = null;

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(true);
  }
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => {
        razorpayScriptPromise = null;
        resolve(false);
      };
      document.body.appendChild(script);
    });
  }
  return razorpayScriptPromise;
}

export function OrderPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { firebaseUser, getIdToken } = useAuth();
  const [products, setProducts] = useState<CatalogProduct[]>(DEFAULT_CATALOG_PRODUCTS);
  const [selectedId, setSelectedId] = useState(
    searchParams.get('product') || 'prod_physical_car'
  );
  const [quantity, setQuantity] = useState(1);
  const [shipping, setShipping] = useState({
    fullName: '',
    phone: '',
    addressLine: '',
    city: '',
    state: '',
    pincode: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [orderResult, setOrderResult] = useState<{
    orderId: string;
    invoiceNumber: string;
    totalAmount: number;
    provisionedTags: Array<{
      tagId: string;
      tagType: string;
      publicToken: string;
      activationPinFormatted?: string;
    }>;
  } | null>(null);

  useEffect(() => {
    fetch('/api/catalog')
      .then(async (r) => {
        if (!r.ok || !isJsonResponse(r)) return;
        const d = (await r.json()) as { products?: CatalogProduct[] };
        if (Array.isArray(d.products) && d.products.length > 0) {
          setProducts(d.products);
        }
      })
      .catch(() => {});
  }, []);

  const selectedProduct =
    products.find((p) => p.id === selectedId) || products[0];

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      navigate('/login?redirect=/order');
      return;
    }
    if (!selectedProduct) return;

    setSubmitting(true);
    setError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Authentication session expired. Please sign in again.');

      const createRes = await fetch('/api/orders/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          productId: selectedProduct.id,
          quantity,
          shippingDetails: shipping,
        }),
      });
      if (!isJsonResponse(createRes)) {
        throw new Error(
          `Razorpay payment checkout requires the full-stack server API. Please complete your order on ${FULLSTACK_APP_ORIGIN}/order`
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
        throw new Error(createData.error || 'Could not initiate order.');
      }

      if (!createData.razorpayConfigured && !createData.devTestCheckoutAvailable) {
        throw new Error(
          'Payment gateway is not configured on this production server.'
        );
      }

      let verifyPayload: Record<string, unknown>;

      if (createData.razorpayConfigured) {
        if (!createData.razorpayKeyId || !createData.razorpayOrderId) {
          throw new Error('Razorpay payment order could not be initialized.');
        }
        const loaded = await loadRazorpayCheckoutScript();
        if (!loaded || !window.Razorpay) {
          throw new Error(
            'Unable to load Razorpay Checkout SDK. Please check your internet connection and retry.'
          );
        }

        const rzpPayment = await new Promise<RazorpayPaymentSuccess>((resolve, reject) => {
          const rzp = new window.Razorpay!({
            key: createData.razorpayKeyId,
            amount: Math.round((createData.totalAmount || 0) * 100),
            currency: 'INR',
            name: 'CarPing',
            description: `${selectedProduct.name} × ${quantity}`,
            order_id: createData.razorpayOrderId,
            prefill: {
              name: shipping.fullName || firebaseUser.displayName || undefined,
              email: firebaseUser.email || undefined,
              contact: shipping.phone || undefined,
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
          `Payment verification endpoint unavailable on static hosting. Complete checkout via ${FULLSTACK_APP_ORIGIN}/order`
        );
      }
      const verifyData = (await verifyRes.json()) as {
        success?: boolean;
        provisionedTags?: Array<{
          tagId: string;
          tagType: string;
          publicToken: string;
          activationPinFormatted?: string;
        }>;
        error?: string;
      };
      if (!verifyRes.ok) {
        throw new Error(verifyData.error || 'Payment verification failed.');
      }

      setOrderResult({
        orderId: createData.orderId,
        invoiceNumber: createData.invoiceNumber || createData.orderId,
        totalAmount: createData.totalAmount || 0,
        provisionedTags: verifyData.provisionedTags || [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (orderResult) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8">
            <div className="flex items-center gap-3 text-[#168B8B]">
              <CheckCircle2 className="h-7 w-7" />
              <h1 className="font-display text-2xl font-extrabold text-[#0B1D33]">
                Order Confirmed & Provisioned
              </h1>
            </div>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-[#64748B]">
              <span>Invoice: <strong className="font-mono-tabular text-[#0B1D33]">{orderResult.invoiceNumber}</strong></span>
              <span>Amount Paid: <strong className="font-mono-tabular text-[#0B1D33]">₹{orderResult.totalAmount.toLocaleString('en-IN')}</strong></span>
            </div>

            {orderResult.provisionedTags.length > 0 && (
              <div className="mt-8 space-y-6">
                <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                  Provisioned QR Tags
                </h2>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                  {orderResult.provisionedTags.map((tag) => (
                    <div
                      key={tag.tagId}
                      className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-5 flex flex-col items-center"
                    >
                      <QrSticker
                        scanUrl={`${window.location.origin}/scan/${tag.publicToken}`}
                        tagId={tag.tagId}
                        size="sm"
                        showActions
                      />
                      {tag.activationPinFormatted && (
                        <div className="mt-4 w-full rounded-lg border border-amber-200 bg-amber-50 p-3 text-center">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                            One-Time Activation PIN (Packaging Card)
                          </p>
                          <p className="mt-1 font-mono-tabular text-base font-bold text-[#0B1D33]">
                            {tag.activationPinFormatted}
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                to="/dashboard/tags"
                className="rounded-xl bg-[#FFC900] px-5 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
              >
                Manage Tags in Dashboard
              </Link>
              <Link
                to="/activate-tag"
                className="rounded-xl border border-[#E2E8F0] bg-white px-5 py-3 text-sm font-semibold text-[#0B1D33]"
              >
                Activate Sticker
              </Link>
            </div>
          </div>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
            Buy CarPing QR
          </p>
          <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33]">
            Order Physical Stickers or Instant Digital QR
          </h1>
        </div>

        <form onSubmit={handleCheckout} className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                1. Choose Your Package
              </h2>
              <div className="mt-4 space-y-3">
                {products.map((p) => (
                  <label
                    key={p.id}
                    className={`flex cursor-pointer items-start justify-between gap-4 rounded-xl border p-4 transition-colors ${
                      selectedId === p.id
                        ? 'border-[#0B1D33] bg-[#F5F7FA]'
                        : 'border-[#E2E8F0] hover:bg-[#F5F7FA]/60'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="radio"
                        name="product"
                        value={p.id}
                        checked={selectedId === p.id}
                        onChange={() => setSelectedId(p.id)}
                        className="mt-1"
                      />
                      <div>
                        <p className="font-display text-sm font-bold text-[#0B1D33]">
                          {p.name}
                        </p>
                        <p className="text-xs text-[#64748B]">{p.tagline}</p>
                      </div>
                    </div>
                    <p className="font-mono-tabular text-base font-bold text-[#0B1D33] shrink-0">
                      ₹{p.priceInr.toLocaleString('en-IN')}
                    </p>
                  </label>
                ))}
              </div>

              <div className="mt-5 flex items-center justify-between border-t border-[#E2E8F0] pt-4">
                <label className="text-sm font-semibold text-[#0B1D33]">Quantity</label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="h-9 w-9 rounded-lg border border-[#E2E8F0] font-bold"
                  >
                    -
                  </button>
                  <span className="w-8 text-center font-mono-tabular text-sm font-bold">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                    className="h-9 w-9 rounded-lg border border-[#E2E8F0] font-bold"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            {selectedProduct?.requiresShipping && (
              <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
                <div className="flex items-center gap-2">
                  <Package className="h-5 w-5 text-[#168B8B]" />
                  <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                    2. Shipping Address (India)
                  </h2>
                </div>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Recipient Name</label>
                    <input
                      type="text"
                      required
                      value={shipping.fullName}
                      onChange={(e) => setShipping({ ...shipping, fullName: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Delivery Phone</label>
                    <input
                      type="tel"
                      required
                      value={shipping.phone}
                      onChange={(e) => setShipping({ ...shipping, phone: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#0B1D33]">Street Address / Apartment</label>
                    <input
                      type="text"
                      required
                      value={shipping.addressLine}
                      onChange={(e) => setShipping({ ...shipping, addressLine: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">City</label>
                    <input
                      type="text"
                      required
                      value={shipping.city}
                      onChange={(e) => setShipping({ ...shipping, city: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">State & PIN Code</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder="State"
                        value={shipping.state}
                        onChange={(e) => setShipping({ ...shipping, state: e.target.value })}
                        className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                      />
                      <input
                        type="text"
                        required
                        placeholder="400001"
                        value={shipping.pincode}
                        onChange={(e) => setShipping({ ...shipping, pincode: e.target.value })}
                        className="mt-1 w-28 rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-sm"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <div className="sticky top-24 rounded-2xl border border-[#E2E8F0] bg-white p-6">
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                Order Summary
              </h2>
              {selectedProduct && (
                <div className="mt-4 space-y-3 border-b border-[#E2E8F0] pb-4 text-sm">
                  <div className="flex justify-between">
                    <span className="text-[#64748B]">
                      {selectedProduct.name} × {quantity}
                    </span>
                    <span className="font-mono-tabular font-semibold">
                      ₹{(selectedProduct.priceInr * quantity).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#64748B]">Shipping</span>
                    <span className="font-mono-tabular font-semibold">
                      {selectedProduct.requiresShipping && selectedProduct.shippingFeeInr > 0
                        ? `₹${selectedProduct.shippingFeeInr}`
                        : 'Free'}
                    </span>
                  </div>
                </div>
              )}

              {selectedProduct && (
                <div className="mt-4 flex items-center justify-between text-base font-bold text-[#0B1D33]">
                  <span>Total Payable (INR)</span>
                  <span className="font-mono-tabular text-xl">
                    ₹
                    {(
                      selectedProduct.priceInr * quantity +
                      (selectedProduct.requiresShipping ? selectedProduct.shippingFeeInr : 0)
                    ).toLocaleString('en-IN')}
                  </span>
                </div>
              )}

              {error && (
                <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !selectedProduct}
                className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-[#FFC900] px-5 py-3.5 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-60"
              >
                <CreditCard className="h-4 w-4" />
                {firebaseUser
                  ? submitting
                    ? 'Processing Verified Order...'
                    : 'Complete Order'
                  : 'Sign In to Checkout'}
              </button>

              <p className="mt-3 text-center text-xs text-[#64748B]">
                Powered by Razorpay (UPI, Cards, NetBanking) when live credentials are configured; otherwise uses verified test checkout in Development Mode.
              </p>
            </div>
          </div>
        </form>
      </div>
    </PublicLayout>
  );
}

export function PaymentStatusPage({ status }: { status: 'success' | 'failed' }) {
  return (
    <PublicLayout>
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8">
          <h1 className="font-display text-2xl font-extrabold text-[#0B1D33]">
            {status === 'success' ? 'Payment Verified' : 'Payment Incomplete'}
          </h1>
          <p className="mt-3 text-sm text-[#64748B]">
            {status === 'success'
              ? 'Your CarPing order is verified and available inside your dashboard.'
              : 'Your payment did not complete. No charges were finalized.'}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link
              to="/dashboard/orders"
              className="rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
            >
              View Orders
            </Link>
            <Link
              to="/order"
              className="rounded-xl border border-[#E2E8F0] px-5 py-2.5 text-sm font-semibold text-[#0B1D33]"
            >
              Back to Store
            </Link>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
