import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { Check, ChevronDown, Send } from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import type { CatalogProduct } from '../../types/index.ts';
import { useLanguage } from '../../contexts/LanguageContext.tsx';
import { db } from '../../services/firebase.ts';
import {
  DEFAULT_CATALOG_PRODUCTS,
  generateIdBrowser,
  isJsonResponse,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';

export function HowItWorksPage() {
  const { t } = useLanguage();
  return (
    <PublicLayout>
      <div className="mx-auto max-w-5xl px-4 py-16 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
          How It Works
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33] sm:text-4xl">
          {t.howItWorksTitle}
        </h1>
        <p className="mt-3 max-w-2xl text-base text-[#64748B]">
          CarPing protects your mobile number while making sure anyone can notify you immediately about parking issues, open windows, headlights, or emergencies.
        </p>

        <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2">
          {t.steps.map((step) => (
            <div
              key={step.num}
              className="rounded-2xl border border-[#E2E8F0] bg-white p-6"
            >
              <p className="font-mono-tabular text-sm font-bold text-[#168B8B]">
                Step {step.num}
              </p>
              <h2 className="mt-2 font-display text-xl font-bold text-[#0B1D33]">
                {step.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#64748B]">
                {step.desc}
              </p>
            </div>
          ))}
        </div>

        <div className="mt-12 rounded-2xl bg-[#0B1D33] p-8 text-white">
          <h2 className="font-display text-2xl font-bold">
            Why Physical Stickers Require a Separate Activation PIN
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-300">
            Unlike generic QR stickers that anyone could photograph and claim before delivery, every physical CarPing sticker ships with a cryptographically random 12-character activation PIN printed on a separate sealed card inside the package. The PIN is never encoded in the QR code and never stored in plaintext.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              to="/order"
              className="rounded-xl bg-[#FFC900] px-5 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
            >
              Get Your QR Tag
            </Link>
            <Link
              to="/activate-tag"
              className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-semibold text-white hover:bg-[#07182B]"
            >
              Activate Sticker with PIN
            </Link>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}

export function FeaturesPage() {
  const features = [
    { title: 'Privacy-Protected Contact', desc: 'Your mobile number is never shown on stickers, scan pages, or visitor chats.' },
    { title: 'Secure Sticker Activation', desc: '12-character one-time PIN supplied separately prevents pre-claim hijacking.' },
    { title: 'Anonymous Two-Way Messaging', desc: 'Token-hashed conversation links let visitors and owners chat securely without logins.' },
    { title: 'Masked Calling Adapter', desc: 'Provider-ready telephony bridge keeps both numbers hidden when configured, and falls back to chat seamlessly.' },
    { title: 'Parking Alerts', desc: 'One-tap cards for wrong parking, blocked cars, blocked gates, headlights left on, and open windows.' },
    { title: 'WhatsApp & Email Notifications', desc: 'Modular alert channels with owner opt-in preferences and delivery audit logs.' },
    { title: 'Emergency Contact Escalation', desc: 'Designate trusted emergency contacts with explicit consent and 112 safety guidance.' },
    { title: 'Document Expiry Reminders', desc: 'Automated 30, 15, 7, and 1-day tracking for Insurance, PUC, Permit, and Fitness certificates.' },
    { title: 'Multiple Vehicles', desc: 'Manage cars, bikes, scooters, EVs, and commercial vehicles under a single CarPing account.' },
    { title: 'Family Vehicle Sharing', desc: 'Invite household members with scoped roles (Co-Manager, Alert Responder, Alert Viewer).' },
    { title: 'Instant Digital QR Tags', desc: 'Generate and activate a digital QR tag immediately after checkout without waiting for courier delivery.' },
    { title: 'Printable QR Stickers', desc: 'Export high-resolution PNG, single-sticker PDF, or 4-up A4 print sheets with quiet zones.' },
    { title: 'Housing Society Management', desc: 'Blocks, parking slots, resident directory, and dedicated Security Guard incident portal.' },
    { title: 'Fleet Management', desc: 'CSV bulk vehicle import, vehicle groups, and driver alert tracking.' },
    { title: 'Bulk QR Generation', desc: 'Generate up to hundreds of serialized stickers with separate packaging PIN cards.' },
  ];

  return (
    <PublicLayout>
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
          Platform Capabilities
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33] sm:text-4xl">
          Every Tool Needed for Private Vehicle Communication
        </h1>
        <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f, idx) => (
            <div key={f.title} className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
              <p className="font-mono-tabular text-xs font-semibold text-[#168B8B]">
                {String(idx + 1).padStart(2, '0')}
              </p>
              <h2 className="mt-2 font-display text-lg font-bold text-[#0B1D33]">
                {f.title}
              </h2>
              <p className="mt-2 text-sm text-[#64748B]">{f.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </PublicLayout>
  );
}

export function UseCasesPage() {
  const cases = [
    {
      title: 'Apartments and Housing Societies',
      desc: 'Residents notify fellow residents of double-parking or blocked slots without posting mobile numbers on lobby boards. Security guards log incidents with full audit trails.',
    },
    {
      title: 'Offices & Tech Parks',
      desc: 'Employees, facility managers, and reception security reach vehicle owners swiftly during basement parking rushes or EV charging bay rotation.',
    },
    {
      title: 'Public & Market Parking',
      desc: 'Report wrong parking, blocked driveways, open car windows before rain, or headlights left on—with zero fear of harassment or spam calls later.',
    },
    {
      title: 'Commercial Fleet Management',
      desc: 'Bulk-register vehicles via CSV, print custom-branded QR stickers, track inventory lifecycle, and route alerts to fleet supervisors.',
    },
  ];
  return (
    <PublicLayout>
      <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
          Use Cases
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33] sm:text-4xl">
          Designed for Everyday Parking & Enterprise Operations
        </h1>
        <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2">
          {cases.map((c) => (
            <div key={c.title} className="rounded-2xl border border-[#E2E8F0] bg-white p-8">
              <h2 className="font-display text-xl font-bold text-[#0B1D33]">{c.title}</h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B]">{c.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </PublicLayout>
  );
}

export function PricingPage() {
  const [products, setProducts] = useState<CatalogProduct[]>(DEFAULT_CATALOG_PRODUCTS);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch('/api/catalog')
      .then(async (r) => {
        if (!r.ok || !isJsonResponse(r)) return;
        const data = await parseJsonResponse<{ products?: CatalogProduct[] }>(r);
        if (Array.isArray(data.products) && data.products.length > 0) {
          setProducts(data.products);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <PublicLayout>
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
            Transparent INR Pricing
          </p>
          <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33] sm:text-4xl">
            Choose Digital Instant QR or Weatherproof Physical Stickers
          </h1>
        </div>

        {loading ? (
          <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-72 animate-pulse rounded-2xl bg-slate-200" />
            ))}
          </div>
        ) : (
          <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {products.map((p) => (
              <div
                key={p.id}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-6 ${
                  p.recommended ? 'border-[#0B1D33] ring-2 ring-[#FFC900]' : 'border-[#E2E8F0]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                      {p.name}
                    </h2>
                    {p.recommended && (
                      <span className="text-xs font-bold text-[#168B8B]">Popular</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-[#64748B]">{p.tagline}</p>
                  <p className="mt-5 font-mono-tabular text-3xl font-extrabold text-[#0B1D33]">
                    ₹{p.priceInr.toLocaleString('en-IN')}
                  </p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    {p.requiresShipping
                      ? p.shippingFeeInr > 0
                        ? `+ ₹${p.shippingFeeInr} shipping`
                        : 'Free shipping included'
                      : 'Instant digital delivery'}
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-[#0B1D33]">
                    {p.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#168B8B]" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <Link
                  to={`/order?product=${encodeURIComponent(p.id)}`}
                  className={`mt-8 inline-flex w-full items-center justify-center rounded-xl px-4 py-3 text-sm font-bold transition-colors ${
                    p.recommended
                      ? 'bg-[#FFC900] text-[#0B1D33] hover:bg-[#eab800]'
                      : 'bg-[#0B1D33] text-white hover:bg-[#07182B]'
                  }`}
                >
                  Select {p.name}
                </Link>
              </div>
            ))}
          </div>
        )}
      </div>
    </PublicLayout>
  );
}

const FAQS = [
  { q: 'How does CarPing work?', a: 'Attach your CarPing QR sticker to your car or bike. When someone scans it with their phone camera, a mobile web page opens where they can pick an issue and send an instant private alert or start an anonymous two-way chat.' },
  { q: 'Why is an activation PIN supplied?', a: 'Every physical sticker ships with a separate 12-character activation PIN inside the sealed package so nobody who photographs an unactivated sticker can claim it under their account.' },
  { q: 'Can someone claim my sticker before I activate it?', a: 'No. Physical stickers remain in Pending Activation status until the rightful owner logs in and submits the single-use 12-character PIN.' },
  { q: 'Does a visitor need an app?', a: 'No app and no registration are required for anyone scanning your CarPing QR tag.' },
  { q: 'Is my phone number visible?', a: 'Never. Your personal mobile number, email, flat number, and private registration details are hidden from public scan pages.' },
  { q: 'Can someone message me anonymously?', a: 'Yes. Every alert automatically creates a token-hashed private conversation thread where both parties can exchange messages without sharing phone numbers.' },
  { q: 'Can someone call me?', a: 'Only if you enable masked calling in your vehicle settings AND a telephony bridge provider is configured on the deployment.' },
  { q: 'Can I disable calls?', a: 'Yes. You can toggle calls off independently while keeping alerts and anonymous messaging active.' },
  { q: 'Can I manage family vehicles?', a: 'Yes. One CarPing account supports multiple cars, bikes, and scooters, plus household sharing with role-based permissions.' },
  { q: 'Can societies use CarPing?', a: 'Yes. Housing societies and offices get dedicated dashboards, block/slot directories, bulk sticker inventory, and a Security Guard portal.' },
  { q: 'Can I download a digital QR?', a: 'Yes. You can generate digital QR tags and download high-res PNGs, single-sticker PDFs, or 4-up A4 sheets from your dashboard.' },
  { q: 'Can I print my own replacement?', a: 'Yes. Authenticated owners can reprint or download replacement digital QR sheets anytime from the QR Tags section.' },
  { q: 'What if my sticker is lost?', a: 'Mark the tag as Lost or Revoked in your dashboard with one click to immediately block any scans on that sticker.' },
  { q: 'What if I sell my vehicle?', a: 'Revoke the existing tag or mark the vehicle as Sold. Old owner conversations and personal contact details are never transferred automatically.' },
  { q: 'Does QR scanning work offline?', a: 'Scanning the QR code opens a web URL that requires mobile internet connectivity to submit alerts and receive replies.' },
];

export function FaqPage() {
  const [openIdx, setOpenIdx] = useState<number | null>(0);
  return (
    <PublicLayout>
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
          Frequently Asked Questions
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33]">
          Everything About CarPing Privacy, Activation & Usage
        </h1>
        <div className="mt-10 divide-y divide-[#E2E8F0] rounded-2xl border border-[#E2E8F0] bg-white">
          {FAQS.map((item, idx) => {
            const isOpen = openIdx === idx;
            return (
              <div key={item.q} className="p-5">
                <button
                  type="button"
                  onClick={() => setOpenIdx(isOpen ? null : idx)}
                  className="flex w-full items-center justify-between gap-4 text-left"
                >
                  <span className="font-display text-base font-bold text-[#0B1D33]">
                    {item.q}
                  </span>
                  <ChevronDown
                    className={`h-5 w-5 shrink-0 text-[#64748B] transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <p className="mt-3 text-sm leading-relaxed text-[#64748B]">
                    {item.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </PublicLayout>
  );
}

export function ContactPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<{ ok?: boolean; msg?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setStatus({});
    try {
      const res = await apiFetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, subject, message }),
      });
      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{ ticketId?: string; error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to send inquiry');
        setStatus({
          ok: true,
          msg: `Support ticket ${data.ticketId} recorded. Our team will reach out via email.`,
        });
      } else {
        const ticketId = generateIdBrowser('tkt');
        await setDoc(doc(db, 'supportTickets', ticketId), {
          ticketId,
          name: name.trim(),
          email: email.trim(),
          subject: subject.trim(),
          message: message.trim(),
          status: 'open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setStatus({
          ok: true,
          msg: `Support ticket ${ticketId} recorded. Our team will reach out via email.`,
        });
      }
      setName('');
      setEmail('');
      setSubject('');
      setMessage('');
    } catch (err) {
      setStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Submission failed',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
          Contact & Society Onboarding
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold text-[#0B1D33]">
          Get in Touch with CarPing
        </h1>
        <p className="mt-2 text-sm text-[#64748B]">
          Questions about bulk society stickers, fleet onboarding, or lost activation cards? Send us a message.
        </p>

        <form
          onSubmit={handleSubmit}
          className="mt-8 space-y-5 rounded-2xl border border-[#E2E8F0] bg-white p-6 sm:p-8"
        >
          {status.msg && (
            <div
              className={`rounded-xl border p-4 text-sm ${
                status.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-red-200 bg-red-50 text-red-900'
              }`}
            >
              {status.msg}
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">Full Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm focus:border-[#0B1D33] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm focus:border-[#0B1D33] focus:outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">Subject</label>
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g. Society onboarding for 200 flats"
              className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm focus:border-[#0B1D33] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0B1D33]">Message</label>
            <textarea
              rows={4}
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm focus:border-[#0B1D33] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-6 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-60"
          >
            <Send className="h-4 w-4" />
            {submitting ? 'Sending...' : 'Submit Ticket'}
          </button>
        </form>
      </div>
    </PublicLayout>
  );
}

export function LegalPage({ type }: { type: 'privacy' | 'terms' }) {
  return (
    <PublicLayout>
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8 sm:p-10">
          <h1 className="font-display text-3xl font-extrabold text-[#0B1D33]">
            {type === 'privacy' ? 'CarPing Privacy Policy' : 'CarPing Terms & Conditions'}
          </h1>
          <p className="mt-2 text-xs text-[#64748B]">
            Effective Date: November 2026 · Jurisdiction: India
          </p>
          {type === 'privacy' ? (
            <div className="mt-6 space-y-4 text-sm leading-relaxed text-[#0B1D33]">
              <p>
                CarPing is engineered on strict data minimization. Public QR scan pages never expose owner phone numbers, email addresses, registration plates, or residential flat numbers.
              </p>
              <p>
                Anonymous visitors can submit parking alerts and exchange messages without registering an account. For abuse prevention, rate limiting, and legal compliance, limited technical request metadata (such as hashed session identifiers and rate-limit IP counters) may be temporarily processed.
              </p>
              <p>
                Physical sticker activation PINs are stored exclusively as salted, server-peppered cryptographic hashes and are permanently invalidated immediately after single-use activation.
              </p>
            </div>
          ) : (
            <div className="mt-6 space-y-4 text-sm leading-relaxed text-[#0B1D33]">
              <p>
                CarPing provides privacy-protected vehicle alerting and anonymous messaging. For life-threatening emergencies, fire, accidents, or trapped persons, users must contact official emergency services (112) or local security first.
              </p>
              <p>
                Vehicle owners are responsible for keeping tag statuses current and revoking tags when a sticker is lost or a vehicle is sold. Misuse, harassment, or automated spam on public scan endpoints results in immediate rate-limiting and conversation suspension.
              </p>
            </div>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}
