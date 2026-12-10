import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  Copy,
  MessageSquare,
  PhoneCall,
  ShieldCheck,
  Send,
  Globe,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { useLanguage } from '../../contexts/LanguageContext.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { db } from '../../services/firebase.ts';
import {
  FALLBACK_ISSUE_CATEGORIES,
  generateIdBrowser,
  generateSecureTokenBrowser,
  isJsonResponse,
  sha256HexBrowser,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import type { LanguageCode } from '../../types/index.ts';
import {
  getStableMessageIdempotencyKey,
  clearStoredMessageIdempotencyKey,
} from '../../services/messageIdempotency.ts';

interface ScanPayload {
  found: boolean;
  active?: boolean;
  status?: string;
  tagId?: string;
  message?: string;
  vehicle?: {
    vehicleType: string;
    brand: string;
    model: string;
    colour: string;
    publicDescription: string;
  };
  capabilities?: {
    allowAnonymousMessages: boolean;
    allowMaskedCalls: boolean;
    maskedCallingConfigured: boolean;
    allowEmergency: boolean;
  };
  issueCategories?: Array<{
    id: string;
    label: string;
    defaultUrgency: 'low' | 'medium' | 'high' | 'emergency';
    description: string;
  }>;
}

export function ScanPage() {
  const { publicToken } = useParams<{ publicToken: string }>();
  const { language, setLanguage, t } = useLanguage();
  const { isEnabled } = useFeatureFlags();
  const langSwitcherEnabled = isEnabled('multiLanguageSwitcher');
  const anonymousChatEnabled = isEnabled('anonymousChat');
  const maskedCallingEnabled = isEnabled('maskedCalling');
  const emergencyAlertsEnabled = isEnabled('emergencyAlerts');
  const [loading, setLoading] = useState(true);
  const [scanData, setScanData] = useState<ScanPayload | null>(null);
  const [error, setError] = useState('');

  const [selectedIssue, setSelectedIssue] = useState('');
  const [gateNumber, setGateNumber] = useState('');
  const [parkingSlot, setParkingSlot] = useState('');
  const [locationDescription, setLocationDescription] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [submitted, setSubmitted] = useState<{
    alertId: string;
    referenceId: string;
    issueCategory: string;
    submittedAt: string;
    conversationToken?: string;
    conversationUrl?: string;
    conversationError?: string;
    notificationStatus: {
      inApp: { status: string; detail: string };
      email: { status: string; detail: string; mode: string };
      whatsapp: { status: string; detail: string; mode: string };
      sms: { status: string; detail: string; mode: string };
    };
  } | null>(null);

  const [copied, setCopied] = useState(false);
  const [showCallModal, setShowCallModal] = useState(false);
  const [visitorPhone, setVisitorPhone] = useState('');
  const [callConsent, setCallConsent] = useState(false);
  const [callStatus, setCallStatus] = useState('');

  useEffect(() => {
    if (!publicToken) return;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await apiFetch(`/api/scan/${encodeURIComponent(publicToken)}`);
        if (isJsonResponse(res)) {
          const d = await parseJsonResponse<ScanPayload & { error?: string }>(res);
          if (!res.ok && !d.found) {
            throw new Error(d.message || d.error || 'Tag not found');
          }
          setScanData(d);
          return;
        }

        // Static host fallback: read zero-PII publicTagIndex directly from Cloud Firestore
        const tokenHash = await sha256HexBrowser(publicToken);
        const snap = await getDoc(doc(db, 'publicTagIndex', tokenHash));
        if (!snap.exists()) {
          throw new Error('This CarPing QR tag was not recognized.');
        }
        const pub = snap.data() as Record<string, unknown>;
        if (pub.status !== 'active') {
          setScanData({
            found: true,
            active: false,
            status: String(pub.status || 'inactive'),
            tagId: String(pub.tagId || ''),
            message:
              pub.status === 'pending_activation'
                ? 'This CarPing sticker has not been activated by its owner yet.'
                : 'This CarPing QR tag is currently paused, lost, or revoked.',
          });
          return;
        }

        setScanData({
          found: true,
          active: true,
          status: 'active',
          tagId: String(pub.tagId || ''),
          vehicle: {
            vehicleType: String(pub.vehicleType || 'car'),
            brand: String(pub.brand || 'Vehicle'),
            model: String(pub.model || ''),
            colour: String(pub.colour || ''),
            publicDescription: String(pub.publicDescription || ''),
          },
          capabilities: {
            allowAnonymousMessages: anonymousChatEnabled && pub.allowAnonymousMessages !== false,
            allowMaskedCalls: false,
            maskedCallingConfigured: false,
            allowEmergency: emergencyAlertsEnabled && pub.allowEmergency !== false,
          },
          issueCategories: emergencyAlertsEnabled
            ? FALLBACK_ISSUE_CATEGORIES
            : FALLBACK_ISSUE_CATEGORIES.filter((c) => c.defaultUrgency !== 'emergency'),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Scan failed');
      } finally {
        setLoading(false);
      }
    })();
  }, [publicToken]);

  const handleSubmitAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publicToken || !selectedIssue) return;
    setSubmitting(true);
    setError('');
    try {
      const cat = scanData?.issueCategories?.find((c) => c.label === selectedIssue);
      const urgency = cat?.defaultUrgency || 'medium';
      const alertRequest = {
        issueCategory: selectedIssue,
        urgency,
        gateNumber,
        parkingSlot,
        locationDescription,
        message,
      };
      const idempotencyScope = `initial-alert:${publicToken}`;
      const idempotencyKey = await getStableMessageIdempotencyKey(
        idempotencyScope,
        alertRequest,
      );
      const res = await apiFetch(`/api/scan/${encodeURIComponent(publicToken)}/alert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...alertRequest, idempotencyKey }),
      });
      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          alertId: string;
          referenceId: string;
          issueCategory: string;
          submittedAt: string;
          conversationToken?: string;
          conversationUrl?: string;
          conversationError?: string;
          notificationStatus: {
            inApp: { status: string; detail: string };
            email: { status: string; detail: string; mode: string };
            whatsapp: { status: string; detail: string; mode: string };
            sms: { status: string; detail: string; mode: string };
          };
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Could not submit alert');
        await clearStoredMessageIdempotencyKey(idempotencyScope);
        setSubmitted(data);
        return;
      }

      // Static host fallback: submit alert & create anonymous conversation batch in Cloud Firestore
      const tokenHash = await sha256HexBrowser(publicToken);
      const pubSnap = await getDoc(doc(db, 'publicTagIndex', tokenHash));
      if (!pubSnap.exists() || pubSnap.data().status !== 'active') {
        throw new Error('This QR tag is inactive or revoked and cannot receive alerts.');
      }
      const publicTag = pubSnap.data() as Record<string, unknown>;
      const tagId = String(publicTag.tagId);
      let authoritativeAnonymousChatEnabled = false;
      try {
        const flagsSnap = await getDoc(doc(db, 'applicationSettings', 'feature_flags'));
        if (!flagsSnap.exists()) {
          authoritativeAnonymousChatEnabled = true;
        } else {
          const settings = flagsSnap.data();
          const storedFlags = settings.flags && typeof settings.flags === 'object'
            ? settings.flags as Record<string, unknown>
            : settings;
          authoritativeAnonymousChatEnabled =
            typeof storedFlags.anonymousChat === 'boolean'
              ? storedFlags.anonymousChat
              : true;
        }
      } catch {
        // Keep alert submission available, but never create chat on an unreadable flag.
        authoritativeAnonymousChatEnabled = false;
      }
      const anonymousMessagingAvailable =
        authoritativeAnonymousChatEnabled && publicTag.allowAnonymousMessages !== false;
      const routingSnap = await getDoc(doc(db, 'tagRouting', tagId));
      if (!routingSnap.exists() || routingSnap.data().status !== 'active') {
        throw new Error('Vehicle routing is inactive for this tag.');
      }
      const routing = routingSnap.data() as Record<string, unknown>;

      const alertId = generateIdBrowser('alt');
      const conversationId = anonymousMessagingAvailable ? generateIdBrowser('conv') : undefined;
      const messageId = anonymousMessagingAvailable ? generateIdBrowser('msg') : undefined;
      const visitorSecureToken = anonymousMessagingAvailable ? generateSecureTokenBrowser(24) : undefined;
      const visitorTokenHash = visitorSecureToken ? await sha256HexBrowser(visitorSecureToken) : undefined;
      const vehicleLabel =
        [publicTag.colour, publicTag.brand, publicTag.model].filter(Boolean).join(' ').trim() ||
        'Registered Vehicle';
      const initialText =
        message.trim() ||
        `Visitor reported: ${selectedIssue}${gateNumber.trim() ? ` (Gate: ${gateNumber.trim()})` : ''}${parkingSlot.trim() ? ` (Slot: ${parkingSlot.trim()})` : ''}.`;

      const batch = writeBatch(db);
      batch.set(doc(db, 'alerts', alertId), {
        alertId,
        tagId,
        vehicleId: String(routing.vehicleId || publicTag.vehicleId || tagId),
        ownerId: String(routing.ownerId),
        ...(routing.organizationId ? { organizationId: String(routing.organizationId) } : {}),
        vehicleLabel,
        issueCategory: selectedIssue,
        message: initialText.slice(0, 500),
        ...(gateNumber.trim() ? { gateNumber: gateNumber.trim().slice(0, 40) } : {}),
        ...(parkingSlot.trim() ? { parkingSlot: parkingSlot.trim().slice(0, 40) } : {}),
        ...(locationDescription.trim()
          ? { locationDescription: locationDescription.trim().slice(0, 200) }
          : {}),
        urgency,
        visitorReference: `VIS-${alertId.slice(-6).toUpperCase()}`,
        ...(conversationId ? { conversationId } : {}),
        status: 'new',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (anonymousMessagingAvailable && conversationId && messageId && visitorTokenHash) {
      batch.set(doc(db, 'conversations', conversationId), {
        conversationId,
        alertId,
        tagId,
        vehicleId: String(routing.vehicleId || publicTag.vehicleId || tagId),
        ownerId: String(routing.ownerId),
        visitorTokenHash,
        vehicleLabel,
        issueCategory: selectedIssue,
        status: 'waiting_for_owner',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'conversations', conversationId, 'messages', messageId), {
        messageId,
        conversationId,
        senderType: 'visitor',
        message: initialText.slice(0, 1000),
        deliveryStatus: 'sent',
        createdAt: serverTimestamp(),
      });

      batch.set(doc(db, 'publicConversations', visitorTokenHash), {
        visitorTokenHash,
        conversationId,
        alertId,
        vehicleLabel,
        issueCategory: selectedIssue,
        status: 'waiting_for_owner',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'publicConversations', visitorTokenHash, 'messages', messageId), {
        messageId,
        conversationId,
        senderType: 'visitor',
        message: initialText.slice(0, 1000),
        deliveryStatus: 'sent',
        createdAt: serverTimestamp(),
      });
      }

      await batch.commit();
      await clearStoredMessageIdempotencyKey(idempotencyScope);

      setSubmitted({
        alertId,
        referenceId: `CP-${alertId.slice(-6).toUpperCase()}`,
        issueCategory: selectedIssue,
        submittedAt: new Date().toISOString(),
        ...(conversationId && visitorSecureToken
          ? {
              conversationToken: visitorSecureToken,
              conversationUrl: `/conversation/${visitorSecureToken}`,
            }
          : { conversationError: 'Anonymous chat is disabled.' }),
        notificationStatus: {
          inApp: { status: 'delivered', detail: 'Alert saved to owner dashboard' },
          email: {
            status: 'unavailable',
            detail: 'External email notifications require the backend server.',
            mode: 'static',
          },
          whatsapp: {
            status: 'unavailable',
            detail: 'WhatsApp API not configured.',
            mode: 'unconfigured',
          },
          sms: {
            status: 'unavailable',
            detail: 'SMS API not configured.',
            mode: 'unconfigured',
          },
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMaskedCall = async (e: React.FormEvent) => {
    e.preventDefault();
    setCallStatus('');
    try {
      const res = await apiFetch('/api/call-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicToken,
          alertId: submitted?.alertId,
          visitorPhone,
          consent: callConsent,
        }),
      });
      const d = await parseJsonResponse<{ message?: string; error?: string }>(res);
      if (!res.ok) throw new Error(d.error || 'Call unavailable');
      setCallStatus(d.message || 'Call initiated');
    } catch (err) {
      setCallStatus(err instanceof Error ? err.message : 'Call failed');
    }
  };

  const copyConversationLink = () => {
    if (!submitted?.conversationUrl) return;
    const full = `${window.location.origin}${submitted.conversationUrl}`;
    void navigator.clipboard.writeText(full);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#0B1D33]">
      {/* Compact Mobile-First Header */}
      <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-[#0B1D33] text-white">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between px-4">
          <Link to="/" className="font-display text-lg font-extrabold tracking-tight">
            Car<span className="text-[#FFC900]">Ping</span>
          </Link>
          {langSwitcherEnabled && (
            <div className="flex items-center gap-2">
              <Globe className="h-3.5 w-3.5 text-slate-300" />
              <select
                aria-label="Language"
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                className="rounded-md bg-[#07182B] px-2 py-1 text-xs text-white border border-slate-700"
              >
                <option value="en">EN</option>
                <option value="hi">HI</option>
                <option value="mr">MR</option>
              </select>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-6 sm:py-10">
        {loading && (
          <div className="space-y-4">
            <div className="h-28 animate-pulse rounded-2xl bg-slate-200" />
            <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
          </div>
        )}

        {!loading && error && !scanData && (
          <div className="rounded-2xl border border-red-200 bg-white p-6 text-center">
            <AlertTriangle className="mx-auto h-10 w-10 text-red-600" />
            <h1 className="mt-3 font-display text-xl font-bold text-[#0B1D33]">
              QR Tag Not Found
            </h1>
            <p className="mt-2 text-sm text-[#64748B]">{error}</p>
            <Link
              to="/"
              className="mt-5 inline-block rounded-xl bg-[#0B1D33] px-5 py-2.5 text-sm font-semibold text-white"
            >
              Go to CarPing Home
            </Link>
          </div>
        )}

        {!loading && scanData && !scanData.active && (
          <div className="rounded-2xl border border-amber-200 bg-white p-6 text-center">
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-600" />
            <h1 className="mt-3 font-display text-xl font-bold text-[#0B1D33]">
              Tag Unavailable ({scanData.status?.replace('_', ' ')})
            </h1>
            <p className="mt-2 text-sm text-[#64748B]">{scanData.message}</p>
            {scanData.status === 'pending_activation' && (
              <Link
                to="/activate-tag"
                className="mt-5 inline-block rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
              >
                Owner? Activate Sticker with PIN
              </Link>
            )}
          </div>
        )}

        {!loading && scanData?.active && !submitted && (
          <form onSubmit={handleSubmitAlert} className="space-y-5">
            {/* Step 1: Vehicle Contact Card (Zero PII) */}
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
                    {t.scan.title}
                  </p>
                  <h1 className="mt-1 font-display text-xl font-extrabold text-[#0B1D33]">
                    {[scanData.vehicle?.colour, scanData.vehicle?.brand, scanData.vehicle?.model]
                      .filter(Boolean)
                      .join(' ') || 'Registered Vehicle'}
                  </h1>
                  <p className="mt-1 text-xs text-[#64748B] capitalize">
                    {scanData.vehicle?.vehicleType}
                    {scanData.vehicle?.publicDescription
                      ? ` · ${scanData.vehicle.publicDescription}`
                      : ''}
                  </p>
                </div>
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FFC900] text-[#0B1D33]">
                  <Car className="h-6 w-6" />
                </div>
              </div>
              <div className="mt-4 flex items-center gap-2 border-t border-[#E2E8F0] pt-3 text-xs text-[#64748B]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#168B8B]" />
                <span>{t.scan.privacyNotice}</span>
              </div>
            </div>

            {/* Step 2: Selectable Issue Cards */}
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
              <h2 className="font-display text-base font-bold text-[#0B1D33]">
                {t.scan.selectIssue}
              </h2>
              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(scanData.issueCategories || []).map((cat) => {
                  const active = selectedIssue === cat.label;
                  const isEmergency = cat.defaultUrgency === 'emergency';
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedIssue(cat.label)}
                      className={`min-h-[48px] rounded-xl border p-3.5 text-left transition-colors ${
                        active
                          ? isEmergency
                            ? 'border-red-600 bg-red-50 ring-2 ring-red-500'
                            : 'border-[#0B1D33] bg-[#FFFBEB] ring-2 ring-[#FFC900]'
                          : 'border-[#E2E8F0] bg-white hover:bg-[#F5F7FA]'
                      }`}
                    >
                      <p className="font-display text-sm font-bold text-[#0B1D33]">
                        {cat.label}
                      </p>
                      <p className="mt-0.5 text-xs text-[#64748B]">
                        {cat.description}
                      </p>
                    </button>
                  );
                })}
              </div>

              {selectedIssue.toLowerCase().includes('emergency') && (
                <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs leading-relaxed text-red-900">
                  <strong>Emergency Notice:</strong> {t.scan.emergencyDisclaimer}
                </div>
              )}
            </div>

            {/* Step 3: Optional Details */}
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 space-y-3">
              <h2 className="font-display text-base font-bold text-[#0B1D33]">
                {t.scan.addDetails}
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Gate / Tower (e.g. Gate 2)"
                  value={gateNumber}
                  onChange={(e) => setGateNumber(e.target.value)}
                  className="rounded-xl border border-[#E2E8F0] px-3 py-2.5 text-sm"
                />
                <input
                  type="text"
                  placeholder="Parking Slot (e.g. B1-14)"
                  value={parkingSlot}
                  onChange={(e) => setParkingSlot(e.target.value)}
                  className="rounded-xl border border-[#E2E8F0] px-3 py-2.5 text-sm"
                />
              </div>
              <input
                type="text"
                placeholder="Location hint (e.g. Near exit ramp)"
                value={locationDescription}
                onChange={(e) => setLocationDescription(e.target.value)}
                className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2.5 text-sm"
              />
              <textarea
                rows={3}
                placeholder="Optional message for the owner (no need to share your phone number)..."
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2.5 text-sm"
              />
            </div>

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {error}
              </div>
            )}

            {/* Step 4: Actions */}
            <div className="space-y-3">
              <button
                type="submit"
                disabled={submitting || !selectedIssue}
                className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#FFC900] px-5 py-3.5 text-sm font-extrabold text-[#0B1D33] shadow-sm hover:bg-[#eab800] disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {submitting ? 'Sending Private Alert...' : t.scan.sendAlert}
              </button>

              {maskedCallingEnabled && scanData.capabilities?.allowMaskedCalls && (
                <button
                  type="button"
                  onClick={() => setShowCallModal((v) => !v)}
                  className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-5 py-3 text-sm font-semibold text-[#0B1D33]"
                >
                  <PhoneCall className="h-4 w-4 text-[#168B8B]" />
                  Request Masked Call
                </button>
              )}
            </div>

            {showCallModal && (
              <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 space-y-3">
                <h3 className="font-display text-sm font-bold text-[#0B1D33]">
                  Masked Call Request
                </h3>
                <p className="text-xs text-[#64748B]">
                  Both numbers are bridged through a relay number. Your number is never shown to the owner.
                </p>
                <input
                  type="tel"
                  placeholder="Your mobile number for bridge callback"
                  value={visitorPhone}
                  onChange={(e) => setVisitorPhone(e.target.value)}
                  className="w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
                <label className="flex items-start gap-2 text-xs text-[#64748B]">
                  <input
                    type="checkbox"
                    checked={callConsent}
                    onChange={(e) => setCallConsent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>I consent to receive a masked bridge call for this parking alert.</span>
                </label>
                {callStatus && (
                  <p className="text-xs font-medium text-[#0B1D33]">{callStatus}</p>
                )}
                <button
                  type="button"
                  onClick={handleMaskedCall}
                  className="rounded-xl bg-[#0B1D33] px-4 py-2.5 text-xs font-bold text-white"
                >
                  Bridge Masked Call
                </button>
              </div>
            )}
          </form>
        )}

        {/* Step 5: Confirmation + Secure Anonymous Conversation Link */}
        {submitted && (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-5">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="h-7 w-7 shrink-0 text-[#168B8B]" />
              <div>
                <h1 className="font-display text-xl font-extrabold text-[#0B1D33]">
                  {t.scan.submittedTitle}
                </h1>
                <p className="mt-1 text-xs text-[#64748B]">
                  Reference ID:{' '}
                  <strong className="font-mono-tabular text-[#0B1D33]">
                    {submitted.referenceId}
                  </strong>{' '}
                  · {submitted.issueCategory}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4 space-y-2 text-xs">
              <p className="font-semibold text-[#0B1D33]">Notification Dispatch Status</p>
              <p className="text-[#64748B]">
                Dashboard: <strong className="text-[#0B1D33]">{submitted.notificationStatus.inApp.detail}</strong>
              </p>
              <p className="text-[#64748B]">
                Email: <span>{submitted.notificationStatus.email.detail}</span>
              </p>
              <p className="text-[#64748B]">
                WhatsApp: <span>{submitted.notificationStatus.whatsapp.detail}</span>
              </p>
            </div>

            {anonymousChatEnabled && scanData?.capabilities?.allowAnonymousMessages && submitted.conversationUrl ? (
              <div className="space-y-3">
                <Link
                  to={submitted.conversationUrl}
                  className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#FFC900] px-5 py-3.5 text-sm font-extrabold text-[#0B1D33] hover:bg-[#eab800]"
                >
                  <MessageSquare className="h-4 w-4" />
                  {t.scan.openChat}
                </Link>
                <button
                  type="button"
                  onClick={copyConversationLink}
                  className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-2.5 text-xs font-semibold text-[#0B1D33]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copied ? 'Private Link Copied!' : 'Copy Private Conversation Link to Reopen Later'}
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
                Your alert has been dispatched to the vehicle owner. Anonymous live chat is currently disabled by the administrator.
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
