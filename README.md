# CarPing — Privacy-First Vehicle Communication Platform

**Tagline:** Scan. Alert. Connect.  
**Market:** India (INR ₹) · **Languages:** English, Hindi (हिन्दी), Marathi (मराठी)

## Firebase Architecture
- **Firebase Project ID:** `gen-lang-client-0377207349`
- **Firestore Database ID:** `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b`
- **Firestore Region:** Mumbai (`asia-south1`)
- **Security Rules:** `firestore.rules` (Default-deny, strict schema validation, zero-PII public lookup indexes, salted-peppered activation PIN hashes, multi-tenant organization isolation)
- **Indexes:** `firestore.indexes.json`

## Core Modules Implemented
1. **Public Website & Store (`/`, `/how-it-works`, `/features`, `/use-cases`, `/pricing`, `/order`, `/faq`, `/contact`)**
2. **Authentication & 4-Step Vehicle Onboarding (`/login`, `/register`)** — Google Sign-In, Email/Password with verification & password reset
3. **Physical QR Activation PIN Security (`/activate-tag`)** — Separate 12-character one-time PIN (excludes O/0/I/1), never stored in plaintext or QR data, 5-attempt lockout
4. **Digital & Printable QR Stickers (`/dashboard/tags`)** — Real QR generation (`qrcode`), PNG, single-sticker PDF, and 4-up A4 print sheet PDF (`jspdf`)
5. **Anonymous Visitor Scanning & Two-Way Messaging (`/scan/:publicToken`, `/conversation/:secureToken`)** — No visitor login required, zero PII exposure, token-hashed conversation links
6. **Owner Dashboard (`/dashboard/*`)** — Multiple vehicles, family household sharing, real-time alerts & inbox, emergency contacts, document expiry reminders, orders, settings
7. **Organization & Security Guard Portal (`/organization/dashboard`)** — Housing societies, offices, fleets, CSV bulk vehicle onboarding, guard incident logging
8. **Super Admin Portal (`/admin`)** — Platform analytics, bulk physical sticker & one-time PIN card generation, hashed credential status monitor, audit logs

## Optional External Provider Credentials
Configure these in `.env` / Cloud Run secrets for production delivery:
- `FIREBASE_SERVICE_ACCOUNT_KEY` — Firebase Admin SDK service account JSON
- `CARPING_PIN_PEPPER` — Required for production API startup: random secret of at least 32 UTF-8 bytes, stored in the deployment secret manager
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` — Live Razorpay payments
- `EMAIL_SMTP_URL` — Existing email provider (SMTP delivery)

### Notification providers — Stage 5 mock-only

WhatsApp (Meta Cloud API), SMS (MSG91), and masked calling (Exotel) use isolated
provider adapters and durable server-authored notification records. `CARPING_NOTIFICATION_MODE`
defaults to `mock`. All outbound Meta, MSG91, and Exotel transport is deliberately
blocked in this phase, even if credentials are present. Mock responses are labeled
`simulated`; they never mean sent, delivered, or connected. The single outbound
transport boundary throws before making a request.

Meta templates are fixed to CarPing's alert parameter mapping; arbitrary template
names and user-written message bodies are not accepted. Meta delivery callbacks
require the raw-body `X-Hub-Signature-256` HMAC and the configured verification token.
MSG91 SMS uses its v5 Flow API template ID and DLT template ID; the current MSG91
v2/v3 SMS delivery report formats are parsed and correlated by provider request ID.
The documented v4 example lacks a request ID, so it is not accepted for correlation.
As MSG91
does not document a signed SMS delivery callback, the handler requires a separate
unguessable callback token, a confirmed source IP allowlist, and a previously mapped
provider request. MSG91 source ranges are not embedded or guessed; obtain them from
the provider before enabling callback delivery.
The approved MSG91 flow must map its five variables in this order: alert reference,
vehicle label, issue category, urgency, and dashboard path (`VAR1` through `VAR5`).
Exotel call status callbacks require both a callback token and an exact source IP
allowlist. Callback tokens use an `Authorization: Bearer` header and are not placed
in callback URLs. The app checks the TCP socket peer address and ignores forwarded-IP
headers. Callback routes fail closed unless `CARPING_CALLBACK_IP_MODE` is exactly
`direct_peer` and every allowlist entry is a literal IP address. The checked-in Render
manifest does not establish whether providers connect directly or through a proxy;
do not set this mode until the actual ingress path and source address are verified.
Behind a proxy, callbacks remain blocked unless a separately reviewed trusted-ingress
design is implemented. Exotel source ranges must be confirmed with its support team.

Masked-call alerts must match the tag's current owner, remain in `new`, `acknowledged`,
or `in_progress`, and be no older than 15 minutes. Mock call records store
`participantConsentStatus: unverified`; the caller's consent checkbox does not prove
control of the submitted number. Exotel request building and provider-ID attachment
require verified consent. A server-side phone-control verification workflow and its
durable verification record are required before real calling can be implemented.

No provider accounts, credentials, templates, callback URLs, sandbox settings, or
paid services were configured for this phase. Before any future sandbox phase,
obtain approval for the provider accounts and credentials; complete Meta business
verification and template approval; complete MSG91 sender/header and Indian DLT
entity/template registration; confirm the Exotel account region, enabled virtual
number, masking flow, and callback source IPs; then configure callback secrets in a
backend secret manager. Provider callback registration and sandbox communication
require separate user authorization. See the official [Meta WhatsApp Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview),
[MSG91 SMS API](https://docs.msg91.com/en/sms/send-sms), [MSG91 SMS delivery reports](https://msg91.com/help/webhooks/how-can-i-get-the-delivery-reports-on-my-webhook-url),
and [Exotel call and webhook security docs](https://developer.exotel.com/docs/references/authentication).

The current provider implementation only simulates notification/call requests.
Provider acceptance/delivery status and live call operations remain future work
until real transport is separately authorized and the provider-specific setup above
is complete.

The shared notification transport boundary rejects Meta, MSG91, and Exotel requests
before network I/O. Do not add direct provider `fetch`, SDK, or HTTP-client calls;
real transport requires separate authorization and a reviewed implementation.

Message statuses follow `simulated` in mock mode; a future provider response may
advance to `accepted`, while provider callbacks advance to `sent`, `delivered`, or
`failed`. Call statuses follow `simulated`, then `requested`/`initiated`, `ringing`,
`answered`, and `completed` or `failed`. Terminal success/failure does not regress;
unknown states remain unknown. Callback receipts and stable notification IDs provide
deduplication. Stage 5 has no retry worker; reliable retries require a separately
tested bounded-backoff worker/outbox before any provider transport is enabled.

### Production API Startup Requirements

Set `NODE_ENV=production` explicitly for every production API process. The startup
guard checks this value and exits before opening its listener if `CARPING_PIN_PEPPER`
is missing or shorter than 32 UTF-8 bytes. Do not put the production pepper in this
repository or in a frontend `VITE_*` variable. The checked-in Render production and
staging manifests declare `NODE_ENV=production` and require `CARPING_PIN_PEPPER` to
be supplied outside the manifest. Verify the actual deployment environment separately.
