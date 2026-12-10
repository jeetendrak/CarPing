import React, { useEffect, useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { CheckCircle2, CreditCard, Package, ShieldAlert } from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import type { CatalogProduct, PaymentGatewayId, PublicPaymentGatewayInfo } from '../../types/index.ts';
import { QrSticker } from '../../components/QrSticker.tsx';
import {
  DEFAULT_CATALOG_PRODUCTS,
  isJsonResponse,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import {
  createGatewayOrder,
  fetchAvailablePaymentGateways,
  runCashfreeSdkModal,
  runRazorpaySdkModal,
  type CheckoutOrderResponse,
  type VerifiedPaymentResult,
} from '../../services/digitalQrPayment.ts';
import {
  InteractiveGatewayModal,
  PaymentGatewaySelector,
} from '../../components/PaymentGatewayCheckout.tsx';

export function OrderPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { firebaseUser, getIdToken } = useAuth();
  const [products, setProducts] = useState<CatalogProduct[]>(DEFAULT_CATALOG_PRODUCTS);
  const [gateways, setGateways] = useState<PublicPaymentGatewayInfo[]>([]);
  const [selectedGateway, setSelectedGateway] = useState<PaymentGatewayId | ''>('');
  const [loadingGateways, setLoadingGateways] = useState(true);
  const [interactiveOrder, setInteractiveOrder] = useState<CheckoutOrderResponse | null>(null);
  const [pendingPayment, setPendingPayment] = useState<{
    orderId: string;
    message: string;
  } | null>(null);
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
    apiFetch('/api/catalog')
      .then(async (r) => {
        if (!r.ok || !isJsonResponse(r)) return;
        const d = await parseJsonResponse<{
          products?: CatalogProduct[];
          paymentGateways?: PublicPaymentGatewayInfo[];
        }>(r);
        if (Array.isArray(d.products) && d.products.length > 0) {
          setProducts(d.products);
        }
        if (Array.isArray(d.paymentGateways) && d.paymentGateways.length > 0) {
          setGateways(d.paymentGateways);
          const active = d.paymentGateways.find((g) => g.active);
          if (active) setSelectedGateway(active.gatewayId);
          setLoadingGateways(false);
          return;
        }
      })
      .catch(() => {});

    fetchAvailablePaymentGateways()
      .then((res) => {
        setGateways(res.gateways);
        const active = res.gateways.find((g) => g.active);
        if (active) setSelectedGateway((prev) => prev || active.gatewayId);
      })
      .catch(() => {})
      .finally(() => setLoadingGateways(false));
  }, []);

  const selectedProduct =
    products.find((p) => p.id === selectedId) || products[0];

  const handleVerifiedResult = (res: VerifiedPaymentResult) => {
    setInteractiveOrder(null);
    setOrderResult({
      orderId: res.orderId,
      invoiceNumber: res.invoiceNumber,
      totalAmount: res.totalAmount,
      provisionedTags: res.provisionedTags || [],
    });
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      navigate('/login?redirect=/order');
      return;
    }
    if (!selectedProduct) return;
    if (!selectedGateway) {
      setError('No payment gateway is currently enabled by the administrator.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const order = await createGatewayOrder({
        productId: selectedProduct.id,
        quantity,
        gateway: selectedGateway,
        shippingDetails: shipping,
        getIdToken,
      });

      if (order.gateway === 'google_upi' || order.gateway === 'easebuzz') {
        setInteractiveOrder(order);
        setSubmitting(false);
        return;
      }

      if (order.gateway === 'cashfree') {
        const verified = await runCashfreeSdkModal({ order, getIdToken });
        handleVerifiedResult(verified);
        return;
      }

      const verified = await runRazorpaySdkModal({
        order,
        description: `${selectedProduct.name} × ${quantity}`,
        prefill: {
          name: shipping.fullName || firebaseUser.displayName || undefined,
          email: firebaseUser.email || undefined,
          contact: shipping.phone || undefined,
        },
        getIdToken,
      });
      handleVerifiedResult(verified);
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
      <FeatureGate
        flag="storeOrders"
        title="Online QR Store is Paused"
        description="The online QR tag store has been temporarily disabled by your platform administrator."
      >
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

              <div className="mt-5 border-t border-[#E2E8F0] pt-4">
                <PaymentGatewaySelector
                  gateways={gateways}
                  selectedGateway={selectedGateway}
                  onSelect={setSelectedGateway}
                  loading={loadingGateways}
                />
              </div>

              {error && (
                <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              {pendingPayment && (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-bold">{pendingPayment.message}</p>
                  <p className="mt-1 font-mono text-[11px]">
                    Pending order: {pendingPayment.orderId}
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !selectedProduct || !selectedGateway}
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
                Supports Admin-enabled gateways: Razorpay, Cashfree, Easebuzz, and Google Pay / Direct UPI.
              </p>
            </div>
          </div>
        </form>
      </div>
      </FeatureGate>
      {interactiveOrder && (
        <InteractiveGatewayModal
          order={interactiveOrder}
          getIdToken={getIdToken}
          onSuccess={handleVerifiedResult}
          onPendingReconciliation={(orderId, message) => {
            setPendingPayment({ orderId, message });
            setInteractiveOrder(null);
          }}
          onClose={() => setInteractiveOrder(null)}
        />
      )}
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
