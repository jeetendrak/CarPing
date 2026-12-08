# CarPing Split Production Deployment Guide

This guide walks through deploying **CarPing** in a split production architecture while preserving all existing UI, business logic, payment integrations, and Firebase data:

| Component | Host | Production URL | Source Trigger |
|---|---|---|---|
| **Frontend (React + Vite Static)** | Hostinger Premium | `https://carping.learncraft.in` | GitHub Actions on push to `main` → `public_html/carping/` |
| **Backend (Express + TypeScript)** | Render Web Service | `https://api.carping.learncraft.in` | Render auto-deploy on push to `main` (`render.yaml`) |
| **Database & Auth** | Google Firebase | Project `gen-lang-client-0377207349` | Firestore DB `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b` (`asia-south1`) |
| **Parent WordPress Site** | Hostinger Premium | `https://learncraft.in` | Isolated in `public_html/` root — **never touched** |

---

## 1. Architecture Overview

- **Frontend (`https://carping.learncraft.in`)**: Built into static assets (`dist/`) and served by Hostinger Apache from `public_html/carping/`. Client-side React Router routes (`/scan/:token`, `/dashboard/*`, `/admin/*`, `/activate-tag`, etc.) are rewritten cleanly to `index.html` by `/public/.htaccess` (copied into `dist/.htaccess`). All API calls use `/src/services/apiClient.ts` targeting `VITE_API_BASE_URL` (`https://api.carping.learncraft.in`).
- **Backend (`https://api.carping.learncraft.in`)**: Runs `tsx server.ts` on Render (`npm start`), listens on `process.env.PORT` bound to `0.0.0.0`, enforces CORS (`https://carping.learncraft.in`), serves `/api/*` endpoints (with JSON 404/error responses — never HTML), and does **not** serve React `dist/` in production.
- **Database & Auth (Firebase)**: Continues using the existing Firestore database (`ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b`), `/firestore.rules`, and Firebase Authentication (Email/Password + Google Sign-In).

---

## 2. Step-by-Step Deployment Setup

### Step 1: Push Code to GitHub
1. Ensure your local changes (including `render.yaml`, `.github/workflows/*`, `public/.htaccess`, `package.json`, `package-lock.json`, and updated `src/` & `server.ts`) are committed and pushed to your GitHub repository's `main` branch.

### Step 2: Provision Render Backend (`api.carping.learncraft.in`)
1. Log in to **Render Dashboard** → **New + → Blueprint** (or **Web Service** connected to your GitHub repo).
2. Select your CarPing repository; Render automatically reads `/render.yaml`:
   - **Runtime:** Node 24.12.0 or later in the Node 24 line (via `NODE_VERSION` and `package.json` `engines`)
   - **Branch:** `main` (`autoDeploy: true`)
   - **Build Command:** `npm ci --omit=dev`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
3. In Render Service → **Environment**, set the required secrets (see `ENVIRONMENT_VARIABLES.md` for full details):
   - `NODE_ENV` = `production`
   - `CARPING_ENV` = `production` (required; there is no implicit environment default)
   - `APP_URL` = `https://carping.learncraft.in`
   - `CORS_ALLOWED_ORIGINS` = `https://carping.learncraft.in`
   - `FIREBASE_SERVICE_ACCOUNT_KEY` = Single-line JSON from Firebase Console → Project Settings → Service Accounts
   - `CARPING_PIN_PEPPER` = Unique random 32+ byte secret (`openssl rand -hex 32`); production startup fails if missing or shorter than 32 bytes
   - Optional notification/payment env vars (`EMAIL_SMTP_URL`, `EMAIL_FROM`, Razorpay/Cashfree/Easebuzz/Google UPI keys, WhatsApp/SMS/Calling).
4. Note your Render service hostname (e.g., `carping-api.onrender.com`).

### Step 3: DNS Setup for Subdomains (Do Not Break `learncraft.in`)
Open your DNS zone manager for `learncraft.in` (Hostinger DNS or Cloudflare):
1. **Frontend Subdomain (`carping.learncraft.in`)**:
   - Point `carping` to your Hostinger hosting IP (A record) as configured when creating the subdomain in Hostinger hPanel. **Do not modify** the `@` or `www` records for `learncraft.in`!
2. **Backend API Subdomain (`api.carping.learncraft.in`)**:
   - Add a **CNAME** record:
     - **Name / Host:** `api.carping`
     - **Target / Points to:** `<your-render-service>.onrender.com` (for example `carping-api.onrender.com`)
     - **TTL:** Auto / `300` (if using Cloudflare, start with **DNS Only** during SSL issuance).
   - **Important:** Do **NOT** touch any MX, TXT/SPF/DKIM, or root `@` records for `learncraft.in`.
3. In Render → Service → **Settings → Custom Domains**, add `api.carping.learncraft.in` and verify the TLS certificate is issued (`Verified`).
4. Verify Hostinger SSL is active (`https://carping.learncraft.in`) in Hostinger hPanel → **Security → SSL**.

### Step 4: Hostinger Subdomain Folder & WordPress Isolation
1. In Hostinger hPanel → **Domains → Subdomains**, create **`carping.learncraft.in`** with **Custom Folder** = `public_html/carping` (or `domains/learncraft.in/public_html/carping` depending on your account layout).
2. Confirm that `public_html/` contains your WordPress site (`wp-config.php`, `wp-content/`, etc.) and remains completely untouched.
3. Confirm `dist/.htaccess` is deployed inside `public_html/carping/.htaccess` by GitHub Actions so React Router deep links (`/scan/...`, `/dashboard/tags`, `/admin`) resolve to `index.html` cleanly without hitting WordPress's root `.htaccess`.

### Step 5: Configure GitHub Actions & Deploy Frontend
Follow `/GITHUB_DEPLOYMENT_SETUP.md` to add:
- **GitHub Variable:** `VITE_API_BASE_URL` = `https://api.carping.learncraft.in`
- **GitHub Secrets:** `HOSTINGER_SFTP_HOST`, `HOSTINGER_SFTP_USER`, `HOSTINGER_DEPLOY_PATH` (`public_html/carping`), `HOSTINGER_SFTP_KNOWN_HOSTS`, and `HOSTINGER_SFTP_PRIVATE_KEY`.

Push to `main` (or trigger **Run workflow** in GitHub Actions) to build and upload `dist/` to `public_html/carping/`.

---

## 3. Firebase & Google OAuth Production Checklist (Manual Steps)

Do **not** skip these steps or Google Sign-In / Auth will return `auth/unauthorized-domain`:

1. **Firebase Authorized Domains:**
   - Open [Firebase Console](https://console.firebase.google.com/) → Project **`gen-lang-client-0377207349`** → **Authentication → Settings → Authorized domains**.
   - Click **Add domain** and add:
     - `carping.learncraft.in`
     - *(Optional if verifying backend domain directly)* `api.carping.learncraft.in`
   - Keep `gen-lang-client-0377207349.firebaseapp.com` and `localhost` listed.
2. **Firebase Sign-In Providers:**
   - Under **Authentication → Sign-in method**, confirm **Google** and **Email/Password** are enabled.
3. **Google Cloud OAuth Client:**
   - Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials) for project `gen-lang-client-0377207349`.
   - Open OAuth 2.0 Client ID `564389516591-jrapj38gm596qk64onjv1ha4d1thbqoo.apps.googleusercontent.com`.
   - Ensure **Authorized JavaScript origins** includes:
     - `https://carping.learncraft.in`
   - Ensure **Authorized redirect URIs** includes:
     - `https://gen-lang-client-0377207349.firebaseapp.com/__/auth/handler`
     - `https://carping.learncraft.in/__/auth/handler` (if custom auth domain is ever used)
4. **Firestore Rules Deployment:**
   - Production rules and indexes target the named Firestore database configured in `firebase.json`. After reviewing a rules/index change, deploy explicitly with `firebase deploy --config firebase.json --only firestore:rules,firestore:indexes --project gen-lang-client-0377207349`. This command is not part of the application deployment workflow.

---

## 4. Payment Gateways & Webhook Setup + Sandbox Checklist

CarPing supports configuring gateways either via Super Admin UI (**Admin Portal → Payment Gateways**, saved securely in Firestore `serverSecrets/payment_gateways`) or via Render environment variables:

| Gateway | Callback / Webhook Endpoint on Render | Notes |
|---|---|---|
| **Razorpay** | `https://api.carping.learncraft.in/api/webhooks/razorpay` | Events: `payment.captured`, `order.paid`, `payment.failed`. Copy Webhook Secret into Admin UI or `RAZORPAY_WEBHOOK_SECRET`. |
| **Cashfree** | `https://api.carping.learncraft.in/api/webhooks/cashfree` | Copy Client Secret / Webhook Secret into Admin UI or `CASHFREE_WEBHOOK_SECRET`. |
| **Easebuzz** | Return URLs: `https://carping.learncraft.in/payment/success` and `https://carping.learncraft.in/payment/failed` | Initiates via Express `/api/payments/create-order` using `APP_URL`, verified via `/api/payments/verify`. |
| **Google Pay / Direct UPI** | Direct UPI QR + UTR / server verify (`/api/payments/verify`) | Configure Merchant VPA (`GOOGLE_UPI_VPA`) and Merchant Name in Admin UI or Render env. |

### Manual Sandbox Verification Checklist (Run Before Switching to Live Keys)
> Real payment transactions cannot be verified automatically by CI. Run these manual checks in sandbox/test mode:
- [ ] Enable desired gateway(s) in **Admin Portal → Payment Gateways** using sandbox/test credentials.
- [ ] Verify `/api/payments/gateways` returns the enabled gateway(s) cleanly from `https://api.carping.learncraft.in`.
- [ ] Run a test Digital QR activation payment (`₹149`) from `https://carping.learncraft.in/dashboard/tags` for Razorpay / Cashfree / Easebuzz / UPI.
- [ ] Confirm `/api/payments/verify` returns `200 OK` JSON, invoice is generated in Firestore `orders`, and the Digital QR transitions to `active`.
- [ ] Send a Razorpay / Cashfree test webhook event to `https://api.carping.learncraft.in/api/webhooks/razorpay` (or `/cashfree`) and confirm `200 OK` JSON response in gateway webhook logs.

---

## 5. Verification, Testing & Split-Deploy Failure Cases

After deploying both Hostinger frontend and Render backend, verify:

1. **Backend Health & 404 Hygiene:**
   - `curl -i https://api.carping.learncraft.in/api/health` → `200 OK`, `Content-Type: application/json` (must NOT contain secrets).
   - `curl -i https://api.carping.learncraft.in/` → `200 OK` JSON service notice (must NOT return React HTML).
   - `curl -i https://api.carping.learncraft.in/api/does-not-exist` → `404` JSON `{ "error": "API endpoint not found" }`.
2. **CORS Enforcement:**
   - `curl -i -H "Origin: https://carping.learncraft.in" https://api.carping.learncraft.in/api/health` → includes `Access-Control-Allow-Origin: https://carping.learncraft.in`.
   - `curl -i -H "Origin: https://evil.example.com" https://api.carping.learncraft.in/api/health` → `403` JSON `{ "error": "CORS origin not allowed" }`.
3. **Frontend & SPA Routing:**
   - Open `https://carping.learncraft.in` and hard-refresh deep links (`/login`, `/order`, `/dashboard/tags`, `/admin`) → `200 OK` via `dist/.htaccess` without WordPress 404.
   - Open `https://learncraft.in` → parent WordPress site still loads normally.
4. **Split-Deploy Failure Handling:**
   - If Render backend is temporarily sleeping (free tier) or returning HTTP 502/HTML, `src/services/apiClient.ts` surfaces a structured non-HTML error message instead of crashing `JSON.parse()` with `Unexpected token '<'`.
   - For always-on production, use Render **Starter** (or higher) plan as specified in `render.yaml` to avoid cold-start delays on webhooks and QR scans.

---

## 6. Troubleshooting & Rollback

- **CORS Error in Browser Console:** Confirm `CORS_ALLOWED_ORIGINS` and `APP_URL` on Render both equal `https://carping.learncraft.in` (exact scheme + host, no trailing slash).
- **`VITE_API_BASE_URL` Missing / Wrong API Host:** Check GitHub Repository Variables (`VITE_API_BASE_URL=https://api.carping.learncraft.in`) and re-run **Deploy CarPing Frontend to Hostinger**. Note: Hostinger `.htaccess` explicitly returns `404` for `/api/*` so misconfigured requests fail loudly instead of returning `index.html`.
- **`auth/unauthorized-domain` on Google Sign-In:** Add `carping.learncraft.in` in Firebase Console → Authentication → Settings → Authorized domains.
- **WordPress or Subdomain 404s:** Verify `public_html/carping/.htaccess` exists and Hostinger subdomain root points to `public_html/carping`.
- **Rollback Frontend:** In GitHub → **Actions**, re-run the workflow on the previous healthy commit (or `git revert <commit>` and push to `main`).
- **Rollback Backend:** In Render Dashboard → **Events / Deploys**, click **Rollback to this deploy** on the last healthy deployment (or `git revert` and push to `main`).

## 7. Staging Deployment and Rollback

### Staging configuration

Anonymous visitor push remains disabled unless `VISITOR_PUSH_ENABLED=true` and valid VAPID and versioned encryption-key configuration is installed in the Render backend environment. Keep private VAPID and encryption keys in Render's secret store; never configure them as Vercel or VITE variables. No real keys are included in this repository.

Phase 2 stores encrypted subscriptions and per-conversation consent bindings. Phase 3 provides secure read-only conversation restoration. Phase 4 atomically writes a private outbox job with a newly committed owner reply and runs a bounded worker inside the existing Render API process. The worker sends only the generic notification text `You have a new reply on CarPing.` and an opaque, short-lived restoration event reference; it does not send message text or conversation identity. The worker is gated to Render, Node production mode, an explicit staging/production environment, and complete push configuration. It scans immediately, then polls every 30 seconds while idle and every 5 seconds while work remains; leases coordinate replicas. Keep the switch false until a separate staging setup and review is complete. Before enabling push, explicitly configure and verify Firestore TTL for the `privatePushSubscriptions`, `conversationBindings`, `privatePushOutbox`, `deliveries`, and `privatePushRestorationEvents` collection groups using each schema's `expiresAt` field. The `deliveries` policy applies to all subcollections with that ID and must be reviewed at collection-group scope. TTL is asynchronous cleanup only and never authorizes access. No hosted TTL policy, secret, or setting is assumed or configured by this change.

- Use the separate Render staging blueprint in `render.staging.yaml`; it targets the staging branch and has auto-deploy disabled.
- Configure the Vercel Preview environment for `meta-webhook-staging` with `VITE_CARPING_ENV` set to `staging` and `VITE_API_BASE_URL` set to the actual Render staging API origin. Do not substitute the production API origin. The repository intentionally does not guess the Render hostname.
- Configure Render with `CARPING_ENV`, staging `APP_URL` and `CORS_ALLOWED_ORIGINS`, a staging-project `FIREBASE_SERVICE_ACCOUNT_KEY`, and a staging-only `CARPING_PIN_PEPPER`. Configure Meta webhook secrets only if the callback is being tested.
- Use Node `>=24.12.0 <25` for local development, CI, the Hostinger GitHub Actions build, Render build/runtime and Vercel frontend builds. The locked Firebase client packages and rules-test package declare Node `>=24.12.0`; Firebase Admin 14.5.1 itself declares Node `>=22`. The build and focused subscription tests were validated under Node 24.22.3. Confirm the deployed Render and Vercel runtimes after any future deployment; this change does not deploy or change hosted settings.
- `firebase.json` maps production to its named database; `firebase.staging.json` maps staging to `(default)`; `firebase.emulator.json` contains loopback emulator settings. Use the config matching the explicit Firebase project and environment.
- Before any staging Firestore rollout, review the local rules and all twelve index definitions, then explicitly target the staging project and its default database mapping with `firebase deploy --config firebase.staging.json --only firestore:rules,firestore:indexes --project carping-staging`. Never rely on an implicit Firebase project selection.

### Staging rollback

1. **Frontend:** In the staging Vercel project, restore the previous healthy staging deployment. Restore its Preview environment settings, including the staging selector and the previously confirmed staging API origin. Do not promote or roll back through the production Vercel project.
2. **API:** In the Render staging service's deployment history, restore the previous healthy staging deployment. Confirm the staging `CARPING_ENV`, `APP_URL`, `CORS_ALLOWED_ORIGINS`, service account, and PIN pepper remain the intended staging settings.
3. **Firestore rules and indexes:** Restore only a previously reviewed rules/index configuration and explicitly target project `carping-staging`, for example with `firebase deploy --config firebase.staging.json --only firestore:rules,firestore:indexes --project carping-staging`. The repository does not verify that historical rules/index snapshots exist. Index creation or removal can take time and must be checked separately.
4. **Staging data:** No staging backup or export is confirmed by this repository. Application rollback does not restore Firestore data. Establish the staging data recovery method before tests that create or alter persistent records; do not assume a rollback can undo those writes.

This procedure is for staging only. Existing production rollback instructions above remain unchanged.

## Render Key Value staging setup (manual; adapter implemented)

The Redis-compatible shared limiter is implemented and validated with mocked Redis-client tests. No hosted service or settings were changed by this work. To enable shared counters in staging, create and configure the staging store manually:

1. In the Render Dashboard, select **New** → **Key Value**.
2. Set the name to `carping-rate-limit` (if available in the workspace).
3. Select the same workspace and region as `carping-api-staging` so the API can use private networking.
4. Select the **Free** plan and verify the displayed plan is 25 MB with a 50-connection limit.
5. Keep external connections disabled. The API should use the internal connection URL.
6. Review the actual Maxmemory Policy options. Prefer `noeviction` for counters if the option is available; if it is unavailable, pause and review the eviction behavior before relying on the store.
7. Confirm that Free has no disk-backed persistence. Counters can be lost on restart, maintenance, or upgrade; do not use this plan for production.
8. Review the configuration, then select **Create Key Value**. This task did not create the service.
9. When available, open the instance's **Connect** menu and copy its internal connection URL directly into the Render staging API service's secret environment settings. Do not paste it into source, a blueprint, terminal logs, or documentation.
10. Set `CARPING_RATE_LIMIT_STORE=redis` on the staging API and set `REDIS_URL` to the service's internal connection URL using Render's secret environment editor. Restart/redeploy the staging API through the normal reviewed process, then verify `/api/health` reports the store ready and perform shared-counter checks before relying on distributed limits. The checked-in staging Blueprint remains explicitly `local` so the currently deployed staging service is not broken before this manual setup.

Render documents Free Key Value as 25 MB / 50 connections with no persistence; paid plans support persistence and larger compute plans. Check current plan details and pricing in Render before any production decision. Production must use a paid shared backend and explicitly select Redis; local fallback is rejected at startup. Upgrading the same Free service clears its data, so perform a post-upgrade connectivity, load, persistence, and failure-policy check. No hosted resource, environment variable, or deployment was changed in this task.
