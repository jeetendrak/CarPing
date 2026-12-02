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
| `CARPING_ENV` | Selects and validates the server Firebase environment (`staging` or `production`). | Render runtime |
| `PORT` | HTTP listen port; normally injected by the hosting platform. | Render runtime |
| `APP_URL` | Canonical frontend origin used for return links and environment-specific CORS validation. | Render runtime |
| `CORS_ALLOWED_ORIGINS` | Explicit comma-separated browser origins allowed to call the API. Staging requires HTTPS origins and must include `APP_URL`. | Render runtime |

Staging must set `CARPING_ENV` to `staging`, use the staging Firebase client configuration, and configure only staging frontend origins in `APP_URL` and `CORS_ALLOWED_ORIGINS`. Production retains the existing production frontend origin and any explicitly configured HTTPS origins.

## Server-only Firebase and security secrets

| Name | Purpose | Configuration scope |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Firebase Admin SDK credential used for server-side Auth and Firestore operations. The credential project must match the selected Firebase project. | Render secret store |
| `CARPING_PIN_PEPPER` | Server-only pepper for activation PIN security; use a unique value of at least 32 bytes per environment. | Render secret store |
| `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Secret used to verify Meta's webhook subscription challenge. | Render secret store |
| `META_WHATSAPP_APP_SECRET` | Secret used to verify Meta callback signatures. | Render secret store |

The staging Firebase service account must belong to the staging project. Do not copy production service-account credentials or the production PIN pepper into staging.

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
| `WHATSAPP_API_TOKEN` | WhatsApp Cloud API access token for outbound provider operations. | Secret |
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
