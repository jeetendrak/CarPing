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
- `CARPING_PIN_PEPPER` — Strong 32+ byte secret pepper for physical PIN hashing
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` — Live Razorpay payments
- WhatsApp two-way messaging is deferred; the current notification adapter reports unavailable and does not send Cloud API messages.
- `SMS_PROVIDER_API_KEY`, `EMAIL_SMTP_URL` — SMS & Email providers
- `MASKED_CALLING_PROVIDER`, `MASKED_CALLING_API_KEY`, `MASKED_CALLING_RELAY_NUMBER` — Masked calling telephony bridge
