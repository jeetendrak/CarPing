# CarPing Environment Variables Reference

This document inventories every environment variable and configuration value used across the split CarPing deployment:
- **Frontend (Static React + Vite)** hosted at `https://carping.learncraft.in` (Hostinger Premium)
- **Backend (Express + TypeScript)** hosted at `https://api.carping.learncraft.in` (Render Web Service)

> **Security Rule:** Never place private credentials (`FIREBASE_SERVICE_ACCOUNT_KEY`, `CARPING_PIN_PEPPER`, gateway secrets, SMTP URLs, or `GEMINI_API_KEY`) in any `VITE_*` variable. Vite bundles every `VITE_*` variable into client-side JavaScript inside `dist/`.

During PIN-pepper rollout, unset `CARPING_PIN_PEPPER` preserves legacy version 1 verification and generation, with a production warning. Once configured, it must contain at least 32 bytes and new PIN credentials use version 2. Existing credentials without `pinHashVersion` remain version 1; they are not migrated.

---

## 1. Environment Variable Matrix

| Variable Name | Purpose | Required / Optional | Where to Obtain | Scope | Secret or Public | Where Configured |
|---|---|---|---|---|---|---|
| `VITE_API_BASE_URL` | Origin of the CarPing Express backend (`https://api.carping.learncraft.in`), without trailing `/` or `/api` | **Required** in production | Your Render custom domain (`https://api.carping.learncraft.in`) | Frontend | Public | GitHub Actions Repository **Variable** (`vars.VITE_API_BASE_URL`) |
| `NODE_ENV` | Runs Express in production mode (`production`), disabling Vite dev middleware | **Required** | Literal string `production` | Backend | Public | `render.yaml` / Render **Environment** |
| `PORT` | HTTP listen port for Express (`0.0.0.0`) | Auto-injected by Render (defaults to `3000` locally) | Injected automatically by Render | Backend | Public | Render runtime (optional in `.env`) |
| `APP_URL` | Canonical frontend origin (`https://carping.learncraft.in`), used for Easebuzz return URLs and CORS | **Required** | Your Hostinger CarPing subdomain (`https://carping.learncraft.in`) | Backend | Public | `render.yaml` / Render **Environment** |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowlist of origins permitted to call `/api/*` | **Required** in production | Set to `https://carping.learncraft.in` | Backend | Public | `render.yaml` / Render **Environment** |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Single-line JSON credentials for Firebase Admin SDK (Auth verification, user management, Firestore Admin writes) | **Required** in production | Firebase Console → Project Settings → Service Accounts → Generate new private key | Backend | **Secret** | Render **Secret / Env Var** |
| `CARPING_PIN_PEPPER` | 32+ byte random server-side pepper for hashing physical QR 12-char activation PINs | **Required** in production | Generate locally via `openssl rand -hex 32` | Backend | **Secret** | Render **Secret / Env Var** |
| `RAZORPAY_KEY_ID` | Razorpay API Key ID (env fallback; also configurable via Super Admin → Payment Gateways UI) | Optional (required if enabling Razorpay via env) | Razorpay Dashboard → Account & Settings → API Keys | Backend | Public/ID | Render **Env Var** or Admin UI |
| `RAZORPAY_KEY_SECRET` | Razorpay API Key Secret for order creation and signature verification | Optional (required if enabling Razorpay via env) | Razorpay Dashboard → Account & Settings → API Keys | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `RAZORPAY_WEBHOOK_SECRET` | Secret used to verify `x-razorpay-signature` on `/api/webhooks/razorpay` | Optional (recommended for live Razorpay) | Razorpay Dashboard → Webhooks | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `CASHFREE_APP_ID` | Cashfree Payment Gateway App ID | Optional (required if enabling Cashfree via env) | Cashfree Merchant Dashboard → Developers → API Keys | Backend | Public/ID | Render **Env Var** or Admin UI |
| `CASHFREE_SECRET_KEY` | Cashfree Payment Gateway Secret Key | Optional (required if enabling Cashfree via env) | Cashfree Merchant Dashboard → Developers → API Keys | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `CASHFREE_WEBHOOK_SECRET` | Secret used to verify `x-webhook-signature` on `/api/webhooks/cashfree` | Optional (recommended for live Cashfree) | Cashfree Merchant Dashboard → Developers → Webhooks | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `EASEBUZZ_KEY` | Easebuzz Merchant Key | Optional (required if enabling Easebuzz via env) | Easebuzz Dashboard → Settings / Integration Keys | Backend | Public/ID | Render **Env Var** or Admin UI |
| `EASEBUZZ_SALT` | Easebuzz Salt for SHA-512 hash calculation & verification | Optional (required if enabling Easebuzz via env) | Easebuzz Dashboard → Settings / Integration Keys | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `GOOGLE_UPI_VPA` | Merchant UPI ID (VPA) for Google Pay / Direct UPI QR payments | Optional (required if enabling Direct UPI via env) | Merchant bank / UPI business account | Backend | Public/ID | Render **Env Var** or Admin UI |
| `GOOGLE_UPI_GATEWAY_KEY` | Optional UPI verification gateway key / merchant token | Optional | UPI aggregator / merchant dashboard | Backend | **Secret** | Render **Secret / Env Var** or Admin UI |
| `GOOGLE_UPI_MERCHANT_NAME` | Merchant display name on UPI intent/QR | Optional (defaults to `CarPing India`) | Your business / society brand name | Backend | Public | `render.yaml` / Render **Env Var** or Admin UI |
| `GOOGLE_UPI_MERCHANT_CODE` | 4-digit UPI Merchant Category Code (MCC) | Optional (defaults to `5999`) | Merchant bank / UPI onboarding | Backend | Public | `render.yaml` / Render **Env Var** or Admin UI |
| `EMAIL_SMTP_URL` | SMTP connection URI (`smtps://user:pass@smtp.hostinger.com:465`) for alert, ticket & invite emails | Optional | Email provider (Hostinger Email, Resend SMTP, Postmark, SES) | Backend | **Secret** | Render **Secret / Env Var** |
| `EMAIL_FROM` | Sender header (`CarPing Alerts <no-reply@carping.learncraft.in>`) | Optional (defaults to `CarPing Alerts <no-reply@carping.in>`) | Verified sender address on your SMTP provider | Backend | Public | Render **Env Var** |
| `WHATSAPP_API_TOKEN` | Meta WhatsApp Cloud API permanent/system access token | Optional | Meta for Developers → WhatsApp → API Setup | Backend | **Secret** | Render **Secret / Env Var** |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta WhatsApp Business Phone Number ID | Optional | Meta for Developers → WhatsApp → API Setup | Backend | Public/ID | Render **Env Var** |
| `SMS_PROVIDER_API_KEY` | SMS provider API key for owner alert dispatch | Optional | SMS gateway provider (e.g. MSG91 / Twilio / Textlocal) | Backend | **Secret** | Render **Secret / Env Var** |
| `MASKED_CALLING_PROVIDER` | Masked telephony provider identifier | Optional | Cloud telephony provider (e.g. Exotel / Twilio) | Backend | Public | Render **Env Var** |
| `MASKED_CALLING_API_KEY` | Masked telephony API credential | Optional | Cloud telephony dashboard | Backend | **Secret** | Render **Secret / Env Var** |
| `MASKED_CALLING_RELAY_NUMBER` | Virtual relay phone number bridged between visitor and owner | Optional | Cloud telephony dashboard | Backend | Public | Render **Env Var** |
| `GEMINI_API_KEY` | Reserved server-side Gemini API key (unused at runtime unless future AI features are enabled) | Optional | Google AI Studio | Backend | **Secret** | Render **Secret / Env Var** (if enabled later) |

---

## 2. GitHub Actions Variables & Secrets (Frontend CI/CD)

Configure these in **GitHub Repository → Settings → Secrets and variables → Actions**:

| Name | Type | Purpose | Example / Expected Format |
|---|---|---|---|
| `VITE_API_BASE_URL` | **Variable** | Backend API origin baked into frontend build | `https://api.carping.learncraft.in` |
| `HOSTINGER_SFTP_PORT` | **Variable** (optional) | SSH/SFTP port on Hostinger | `65002` (default used by workflow if omitted) |
| `HOSTINGER_SFTP_HOST` | **Secret** | Hostinger SSH/SFTP hostname or IP | From Hostinger hPanel → Files → FTP Accounts / SSH Access |
| `HOSTINGER_SFTP_USER` | **Secret** | Hostinger SFTP username | e.g. `u123456789` |
| `HOSTINGER_DEPLOY_PATH` | **Secret** | Remote CarPing subdomain directory on Hostinger | `public_html/carping` or `domains/learncraft.in/public_html/carping` (**never** `public_html`) |
| `HOSTINGER_SFTP_KNOWN_HOSTS` | **Secret** | Hostinger SSH host key fingerprint line(s) for strict verification | Output of `ssh-keyscan -p 65002 <HOSTINGER_SFTP_HOST>` |
| `HOSTINGER_SFTP_PRIVATE_KEY` | **Secret** (preferred) | OpenSSH private key matching the public key uploaded in Hostinger hPanel | Contents of `~/.ssh/carping_hostinger_deploy` |
| `HOSTINGER_SFTP_PASSWORD` | **Secret** (fallback only) | SFTP password if not using an SSH key | Set **only** if `HOSTINGER_SFTP_PRIVATE_KEY` is omitted |

---

## 3. Firebase Client Configuration

### Vercel frontend deployments

Vercel builds are identified at build time from `VERCEL=1` and/or `VERCEL_ENV`; Vite embeds only a boolean Vercel-build marker and the environment name. `VERCEL_ENV=preview` classifies Preview, `VERCEL_ENV=production` classifies Production, and Vercel's `development` value is treated as local development. If a Vercel marker is present but `VERCEL_ENV` is missing or unrecognized, the app blocks initialization.

Set `VITE_CARPING_ENV=staging` and `VITE_API_BASE_URL=https://carping-api-staging.onrender.com` in the Vercel **Preview** environment. Preview initialization also requires the imported Firebase client config to use project `carping-staging` and contain non-empty `apiKey`, `authDomain`, `projectId`, and `appId`. Missing or incorrect values block API/Firebase initialization. Storage bucket and messaging sender ID are not required by this app's Auth and Firestore client initialization.

For Vercel **Production**, use `VERCEL_ENV=production` (provided by Vercel) with the existing production API origin and production Firebase client config. Production does not require the staging marker, and this guard does not change its existing selection behavior. Do not put production secrets in frontend variables.

Local development and ordinary tests, with no Vercel build marker, retain their existing behavior and are not classified as Preview.

Public Firebase Web SDK values (Project `gen-lang-client-0377207349`, Firestore database `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b`, Auth domain `gen-lang-client-0377207349.firebaseapp.com`) are stored in `/firebase-applet-config.json`. These are public Firebase client identifiers protected by Firebase Security Rules (`/firestore.rules`) and Firebase Console **Authorized Domains**.
