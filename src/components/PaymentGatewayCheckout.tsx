import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import type { PaymentGatewayId, PublicPaymentGatewayInfo } from '../types/index.ts';
import {
  createGatewayOrder,
  fetchAvailablePaymentGateways,
  runCashfreeSdkModal,
  runRazorpaySdkModal,
  verifyGatewayPayment,
  type CheckoutOrderResponse,
  type VerifiedPaymentResult,
} from '../services/digitalQrPayment.ts';

const GATEWAY_ICON_MAP: Record<PaymentGatewayId, React.ReactNode> = {
  razorpay: <CreditCard className="h-4 w-4 text-sky-600" />,
  cashfree: <ShieldCheck className="h-4 w-4 text-violet-600" />,
  easebuzz: <KeyRound className="h-4 w-4 text-emerald-600" />,
  google_upi: <Smartphone className="h-4 w-4 text-amber-600" />,
};

interface PaymentGatewaySelectorProps {
  gateways: PublicPaymentGatewayInfo[];
  selectedGateway: PaymentGatewayId | '';
  onSelect: (id: PaymentGatewayId) => void;
  loading?: boolean;
}

export const PaymentGatewaySelector: React.FC<PaymentGatewaySelectorProps> = ({
  gateways,
  selectedGateway,
  onSelect,
  loading = false,
}) => {
  const enabledGateways = gateways.filter((g) => g.enabled);

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
        Loading enabled payment gateways...
      </div>
    );
  }

  if (enabledGateways.length === 0) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        <div>
          <p className="font-bold">Online payments are temporarily unavailable</p>
          <p className="mt-0.5 text-amber-800">
            No payment gateways are currently enabled by the administrator.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
        Select Payment Gateway
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {enabledGateways.map((gw) => {
          const isSelected = selectedGateway === gw.gatewayId;
          const isReady = gw.configured || gw.mode === 'sandbox';
          return (
            <label
              key={gw.gatewayId}
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${
                isSelected
                  ? isReady
                    ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                    : 'border-red-300 bg-red-50/40 ring-1 ring-red-300'
                  : isReady
                    ? 'border-slate-200 bg-white hover:border-slate-300'
                    : 'border-amber-200 bg-amber-50/40 opacity-85 hover:border-amber-300'
              }`}
            >
              <input
                type="radio"
                name="payment_gateway"
                checked={isSelected}
                onChange={() => onSelect(gw.gatewayId)}
                className="mt-1 accent-slate-900"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {GATEWAY_ICON_MAP[gw.gatewayId]}
                  <span className="text-sm font-bold text-slate-900">{gw.name}</span>
                  {gw.mode === 'live' && gw.configured && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                      Live
                    </span>
                  )}
                  {gw.mode === 'live' && !gw.configured && (
                    <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-red-700">
                      Live · Keys Missing
                    </span>
                  )}
                  {gw.mode === 'sandbox' && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">
                      Test
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                  {gw.tagline}
                </p>
                {!isReady && (
                  <p className="mt-1 text-[10px] font-semibold text-red-700">
                    Add merchant keys or switch to Sandbox in Admin → Payment Gateways
                  </p>
                )}
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
};

interface InteractiveGatewayModalProps {
  order: CheckoutOrderResponse;
  getIdToken: () => Promise<string | null>;
  onSuccess: (result: VerifiedPaymentResult) => void;
  onClose: () => void;
}

export const InteractiveGatewayModal: React.FC<InteractiveGatewayModalProps> = ({
  order,
  getIdToken,
  onSuccess,
  onClose,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const uri = order.googleUpi?.upiUri;
    if (!uri) return;
    QRCode.toDataURL(uri, { width: 240, margin: 2 })
      .then((url) => setQrDataUrl(url))
      .catch(() => {});
  }, [order.googleUpi?.upiUri]);

  const handleCopyUpi = () => {
    if (!order.googleUpi?.upiId) return;
    navigator.clipboard.writeText(order.googleUpi.upiId).catch(() => {});
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 1800);
  };

  const handleVerifyGoogleUpi = async (sandboxConfirm = false) => {
    setVerifying(true);
    setError('');
    try {
      const result = await verifyGatewayPayment({
        payload: {
          orderId: order.orderId,
          mode: 'google_upi',
          utrNumber: utrNumber.trim(),
          sandboxConfirm,
        },
        invoiceNumber: order.invoiceNumber,
        totalAmount: order.totalAmount,
        getIdToken,
      });
      onSuccess(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleVerifyEasebuzz = async () => {
    setVerifying(true);
    setError('');
    try {
      const result = await verifyGatewayPayment({
        payload: {
          orderId: order.orderId,
          mode: 'easebuzz',
          txnid: order.orderId,
        },
        invoiceNumber: order.invoiceNumber,
        totalAmount: order.totalAmount,
        getIdToken,
      });
      onSuccess(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Easebuzz verification failed');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              {order.gateway === 'google_upi'
                ? 'Pay via Google Pay / Direct UPI'
                : 'Complete Payment via Easebuzz'}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Invoice {order.invoiceNumber} • Amount{' '}
              <strong className="font-mono text-slate-900">
                ₹{order.totalAmount.toLocaleString('en-IN')}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {order.gateway === 'google_upi' && order.googleUpi && (
          <div className="mt-5 grid gap-6 md:grid-cols-2 md:items-center">
            <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-5">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Google Pay UPI QR Code"
                  className="h-48 w-48 rounded-xl border border-slate-200 bg-white p-2"
                />
              ) : (
                <div className="flex h-48 w-48 items-center justify-center rounded-xl bg-white text-xs text-slate-400">
                  Generating UPI QR...
                </div>
              )}
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-mono text-slate-800">
                <span>{order.googleUpi.upiId}</span>
                <button
                  type="button"
                  onClick={handleCopyUpi}
                  className="text-slate-500 hover:text-slate-900"
                  title="Copy UPI ID"
                >
                  {copiedUpi ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <a
                href={order.googleUpi.upiUri}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                <Smartphone className="h-3.5 w-3.5" />
                Open Google Pay / UPI App
              </a>
            </div>

            <div className="space-y-4">
              <div className="rounded-xl bg-amber-50 p-3.5 text-xs text-amber-900">
                <p className="font-bold">How to complete UPI payment:</p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                  <li>Scan the QR with Google Pay, PhonePe, or Paytm.</li>
                  <li>Verify payee ({order.googleUpi.merchantName}) & amount ₹{order.totalAmount}.</li>
                  <li>Enter the 12-digit UPI UTR / Google Pay Transaction ID below.</li>
                </ol>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  UPI UTR / Google Pay Reference ID *
                </label>
                <input
                  type="text"
                  value={utrNumber}
                  onChange={(e) => setUtrNumber(e.target.value)}
                  placeholder="e.g. 432612345678"
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {error}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handleVerifyGoogleUpi(false)}
                  className="flex-1 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                >
                  {verifying ? 'Verifying...' : 'Verify UTR & Complete'}
                </button>
                {order.devTestCheckoutAvailable && (
                  <button
                    type="button"
                    disabled={verifying}
                    onClick={() => void handleVerifyGoogleUpi(true)}
                    className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Test UPI Pay
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {order.gateway === 'easebuzz' && (
          <div className="mt-5 space-y-4">
            {order.easebuzz?.configured && order.easebuzz.paymentUrl ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
                <p className="font-semibold text-slate-900">
                  1. Open the Easebuzz Hosted Checkout Page
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Complete your payment in the Easebuzz window, then return here to confirm verification.
                </p>
                <a
                  href={order.easebuzz.paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Launch Easebuzz Payment Page
                </a>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                Easebuzz is currently in Sandbox Test Mode (no live Merchant Key/Salt saved yet). Click below to run a verified Sandbox test checkout.
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={verifying}
                onClick={() => void handleVerifyEasebuzz()}
                className="rounded-xl bg-amber-400 px-5 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {verifying
                  ? 'Verifying...'
                  : order.easebuzz?.configured
                    ? 'I Completed Payment — Verify'
                    : 'Complete Easebuzz Test Payment'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface DigitalQrPayModalProps {
  tagId: string;
  userEmail?: string | null;
  userName?: string | null;
  getIdToken: () => Promise<string | null>;
  onPaid: (result: VerifiedPaymentResult) => void;
  onClose: () => void;
}

export const DigitalQrPayModal: React.FC<DigitalQrPayModalProps> = ({
  tagId,
  userEmail,
  userName,
  getIdToken,
  onPaid,
  onClose,
}) => {
  const [gateways, setGateways] = useState<PublicPaymentGatewayInfo[]>([]);
  const [selectedGateway, setSelectedGateway] = useState<PaymentGatewayId | ''>('');
  const [loadingGateways, setLoadingGateways] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [interactiveOrder, setInteractiveOrder] = useState<CheckoutOrderResponse | null>(
    null
  );

  useEffect(() => {
    setLoadingGateways(true);
    fetchAvailablePaymentGateways()
      .then((res) => {
        setGateways(res.gateways);
        const firstReady =
          res.gateways.find((g) => g.enabled && (g.configured || g.mode === 'sandbox')) ||
          res.gateways.find((g) => g.enabled);
        if (firstReady) setSelectedGateway(firstReady.gatewayId);
      })
      .catch(() => {})
      .finally(() => setLoadingGateways(false));
  }, []);

  if (interactiveOrder) {
    return (
      <InteractiveGatewayModal
        order={interactiveOrder}
        getIdToken={getIdToken}
        onSuccess={(res) => {
          setInteractiveOrder(null);
          onPaid(res);
        }}
        onClose={() => setInteractiveOrder(null)}
      />
    );
  }

  const handlePayNow = async () => {
    if (!selectedGateway) {
      setError('No payment gateway is enabled.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const order = await createGatewayOrder({
        productId: 'prod_digital_qr',
        quantity: 1,
        gateway: selectedGateway,
        tagId,
        getIdToken,
      });

      if (order.gateway === 'google_upi' || order.gateway === 'easebuzz') {
        setInteractiveOrder(order);
        setSubmitting(false);
        return;
      }

      if (order.gateway === 'cashfree') {
        const verified = await runCashfreeSdkModal({ order, getIdToken });
        onPaid(verified);
        return;
      }

      const verified = await runRazorpaySdkModal({
        order,
        description: `Digital CarPing QR Activation (${tagId})`,
        prefill: {
          name: userName || undefined,
          email: userEmail || undefined,
        },
        getIdToken,
      });
      onPaid(verified);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              Activate Digital QR Tag
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Tag ID: <span className="font-mono font-semibold">{tagId}</span> • Total:{' '}
              <strong className="font-mono text-slate-900">₹149</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <PaymentGatewaySelector
            gateways={gateways}
            selectedGateway={selectedGateway}
            onSelect={setSelectedGateway}
            loading={loadingGateways}
          />

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || loadingGateways || !selectedGateway}
              onClick={() => void handlePayNow()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-5 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
            >
              <CreditCard className="h-3.5 w-3.5" />
              {submitting ? 'Processing...' : 'Proceed to Pay ₹149'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
