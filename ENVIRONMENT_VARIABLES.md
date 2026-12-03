# CarPing Environment Variables

This reference lists variable names and purposes only. Configure secret values in the hosting provider's secret store. Never place server credentials in a `VITE_*` variable; Vite embeds those values in browser assets.

## Public frontend build variables

| Name | Purpose | Configuration scope |
|---|---|---|
| `VITE_CARPING_ENV` | Selects the staging or production Firebase client configuration. Staging builds require `staging`. | Vercel Preview / Production build environment |
| `VITE_API_BASE_URL` | Selects the Express API origin used by the frontend. Staging requires the actual staging API origin and rejects the production CarPing API host. | Vercel Preview / Production build environment |

For the `meta-webhook-staging` Vercel Preview deployment, configure both variables as Preview-only values. `VITE_API_BASE_URL` must be supplied from the actual Render staging service configuration; this repository intentionally does not invent that hostname. Preview builds fail unless the staging branch and staging variables are selected.

## Server runtime variables

| Name | Purpose | Configuration scope |
|---|---|---|
| `NODE_ENV` | Selects production server behavior on Render and disables Vite development middleware. | Render runtime |
| `CARPING_ENV` | Explicitly selects and validates the server Firebase environment (`staging` or `production`); startup fails if absent or invalid. | Render runtime |
| `PORT` | HTTP listen port; normally injected by the hosting platform. | Render runtime |
| `APP_URL` | Canonical frontend origin used for return links and environment-specific CORS validation. | Render runtime |
| `CORS_ALLOWED_ORIGINS` | Explicit comma-separated browser origins allowed to call the API. Staging requires HTTPS origins and must include `APP_URL`. | Render runtime |
| `CARPING_RATE_LIMIT_STORE` | Explicitly selects `local` or `redis`. Production startup requires `redis`; local development and temporary staging may explicitly use `local`. | Render runtime |
| `REDIS_URL` | Redis/Valkey connection URL for shared rate-limit counters. Required when `CARPING_RATE_LIMIT_STORE=redis`; keep it in the hosting secret store and never log it. | Render secret store |

Every deployed service must set `CARPING_ENV` explicitly. Staging must set it to `staging`, use the staging Firebase client configuration, and configure only staging frontend origins in `APP_URL` and `CORS_ALLOWED_ORIGINS`. Production must set it to `production` and retain the existing production frontend origin plus only explicitly approved HTTPS origins. There is no production default.

## Server-only Firebase and security secrets

| Name | Purpose | Configuration scope |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Firebase Admin SDK credential used for server-side Auth and Firestore operations. The credential project must match the selected Firebase project. | Render secret store |
| `CARPING_PIN_PEPPER` | Required server-only pepper for new activation PIN hashes; use a unique value of at least 32 bytes per environment. Production startup fails if it is missing or weak. | Render secret store |
| `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Secret used to verify Meta's webhook subscription challenge. | Render secret store |
| `META_WHATSAPP_APP_SECRET` | Secret used to verify Meta callback signatures. | Render secret store |

The staging Firebase service account must belong to the staging project. Do not copy production service-account credentials or the production PIN pepper into staging.

Legacy activation credentials with hash version 1 remain verifiable with the compatibility key embedded for that legacy format. New production credentials use version 2 and require the configured pepper. Keep the legacy verifier until existing records have been safely migrated or retired.

## Optional payment configuration

| Name | Purpose |
|---|---|
| `RAZORPAY_KEY_ID` | Razorpay account identifier. |
| `RAZORPAY_KEY_SECRET` | Razorpay order and signature credential. |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay callback signature verification. |
| `CASHFREE_APP_ID` | Cashfree application identifier. |
| `CASHFREE_SECRET_KEY` | Cashfree API credential. |
| `CASHFREE_WEBHOOK_SECRET` | Cashfree callback signature verification. |
| `EASEBUZZ_KEY` | Easebuzz merchant identifier. |
| `EASEBUZZ_SALT` | Easebuzz request and response signing secret. |
| `GOOGLE_UPI_VPA` | Merchant UPI address. |
| `GOOGLE_UPI_GATEWAY_KEY` | Optional UPI verification gateway credential. |
| `GOOGLE_UPI_MERCHANT_NAME` | Merchant display name. |
| `GOOGLE_UPI_MERCHANT_CODE` | Merchant category code. |

Payment settings are optional unless the corresponding gateway is enabled. Some gateway settings can also be managed through the server-side admin configuration. Use sandbox credentials for staging payment tests.

## Optional notification configuration

| Name | Purpose | Secret handling |
|---|---|---|
| `EMAIL_SMTP_URL` | SMTP connection configuration. | Secret |
| `EMAIL_FROM` | Email sender identity. | Non-secret configuration |
| `WHATSAPP_API_TOKEN` | Reserved for a future WhatsApp Cloud API sender; outbound WhatsApp chat is currently unimplemented and reported unavailable. | Secret |
| `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp Business phone number identifier. | Non-secret identifier |
| `SMS_PROVIDER_API_KEY` | SMS provider credential. | Secret |
| `MASKED_CALLING_PROVIDER` | Masked calling provider selection. | Non-secret configuration |
| `MASKED_CALLING_API_KEY` | Masked calling provider credential. | Secret |
| `MASKED_CALLING_RELAY_NUMBER` | Configured masked-call relay number. | Non-secret identifier |
| `GEMINI_API_KEY` | Reserved server-side AI credential; unused by current runtime paths unless a future feature enables it. | Secret; not currently required |

## Local emulator variables

| Name | Purpose | Safety rule |
|---|---|---|
| `FIRESTORE_EMULATOR_HOST` | Directs the server Admin SDK to the local Firestore emulator. | Loopback only; do not set on Render or production. |
| `FIREBASE_AUTH_EMULATOR_HOST` | Directs the server Admin SDK to the local Auth emulator. | Loopback only; use with the Firestore emulator during local development. |

The browser's local emulator switches are `VITE_USE_FIRESTORE_EMULATOR` and `VITE_USE_FIREBASE_AUTH_EMULATOR`; both are honored only by Vite development builds and must be enabled together. The emulator endpoints are fixed to loopback in source.

## Optional Hostinger frontend deployment credentials

These are used only by the existing GitHub Actions Hostinger workflow, not by Vercel or Render:

| Name | Purpose |
|---|---|
| `HOSTINGER_SFTP_PORT` | Optional SSH/SFTP port setting. |
| `HOSTINGER_SFTP_HOST` | Hostinger SSH/SFTP endpoint. |
| `HOSTINGER_SFTP_USER` | Hostinger deployment account. |
| `HOSTINGER_DEPLOY_PATH` | Destination directory for the static frontend. |
| `HOSTINGER_SFTP_KNOWN_HOSTS` | SSH host key verification data. |
| `HOSTINGER_SFTP_PRIVATE_KEY` | Preferred SFTP authentication credential. |
| `HOSTINGER_SFTP_PASSWORD` | Optional alternative SFTP credential. |

## Firebase configuration files

The public browser Firebase settings are stored in `firebase-applet-config.json` and `firebase-applet-config.staging.json`. Server staging selection is controlled by `CARPING_ENV`; browser staging selection is controlled by `VITE_CARPING_ENV` or Vite's staging build mode. Firestore rules and indexes are configured separately from environment variables. See `firebase.json` for deployment mappings and `firebase.emulator.json` for local emulator settings.

## Rate limiting operations

The application selects its rate-limit store explicitly through `CARPING_RATE_LIMIT_STORE`. `local` uses the bounded, expiring in-process adapter and is permitted only for local development and explicitly temporary staging. It does not share counters across instances or restarts. `redis` uses the shared Redis-compatible store and is required in production; startup fails if the production selector or `REDIS_URL` is missing or unsafe. The production Render Blueprint selects Redis and declares `REDIS_URL` as a non-synced secret. The staging Blueprint remains on local mode until an operator creates and configures a staging Key Value service, so current staging behavior is not changed by this source update.

Redis counters use an atomic Lua increment/expiry operation and versioned SHA-256-derived keys (`carping:ratelimit:v1:<sha256(logical-key)>`). The client has bounded queue, timeout and reconnect settings. It never logs connection details. If Redis is unavailable, protected requests fail closed with a stable 503; `/api/health` reports only store mode and readiness. Preserve the current route thresholds and window durations.

The approved Render Key Value Free plan is for staging/testing only (25 MB, 50 connections, no disk persistence). Treat counters as disposable because restart, maintenance or plan upgrade may clear them. Use the same-region internal URL and keep external connections disabled. Production requires a paid shared backend. A real Redis/Valkey integration test remains an operational validation item; current adapter tests use a mocked Redis client.
