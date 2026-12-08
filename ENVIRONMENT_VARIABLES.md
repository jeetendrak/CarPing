# CarPing Environment Variables

This reference lists variable names and purposes only. Configure secret values in the hosting provider's secret store. Never place server credentials in a `VITE_*` variable; Vite embeds those values in browser assets.

## Public frontend build variables

| Name | Purpose | Configuration scope |
|---|---|---|
| `VITE_CARPING_ENV` | Selects the staging or production Firebase client configuration. Staging builds require `staging`; production defaults to the production applet configuration. | Vercel Preview; optional for production builds |
| `VITE_API_BASE_URL` | Selects the Express API origin used by the frontend. Staging requires the actual staging API origin and rejects the production CarPing API host. | Hostinger or Vercel build |

For the `meta-webhook-staging` Vercel Preview deployment, configure both variables as Preview-only values. `VITE_API_BASE_URL` must be supplied from the actual Render staging service configuration; this repository intentionally does not invent that hostname. Preview builds fail unless the staging branch and staging variables are selected. The Hostinger production workflow uses the GitHub Actions `VITE_API_BASE_URL` variable when set and otherwise defaults to the production API origin.

## Server runtime variables

| Name | Purpose | Configuration scope |
|---|---|---|
| `NODE_ENV` | Selects production server behavior on Render and disables Vite development middleware. | Render runtime |
| `NODE_VERSION` | Pins the Render runtime to Node 24.12.0. | Render runtime |
| `CARPING_ENV` | Explicitly selects and validates the server Firebase environment (`staging` or `production`); startup fails if absent or invalid. | Render runtime |
| `PORT` | HTTP listen port; normally injected by the hosting platform. | Render runtime |
| `APP_URL` | Canonical frontend origin used for return links and environment-specific CORS validation. | Render runtime |
| `CORS_ALLOWED_ORIGINS` | Explicit comma-separated browser origins allowed to call the API. Development accepts loopback origins only; staging requires HTTPS origins and must include `APP_URL`. | Render/runtime/local development |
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

## Anonymous visitor push subscription configuration

| Name | Purpose | Configuration scope |
|---|---|---|
| VISITOR_PUSH_ENABLED | Enables visitor subscription management and owner-reply delivery only when set exactly to true and all required keys validate. Leave false until explicitly configured. | Render runtime |
| WEB_PUSH_VAPID_PUBLIC_KEY | VAPID P-256 public key returned by the public configuration endpoint when enabled. | Render runtime |
| WEB_PUSH_VAPID_PRIVATE_KEY | Server-only VAPID private key. Never expose it to a frontend build. | Render secret store |
| WEB_PUSH_VAPID_SUBJECT | VAPID contact subject using a mailto address or HTTPS origin. | Render runtime |
| WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEYRING | JSON object mapping positive key versions to base64url-encoded 32-byte AES keys. Keep every version needed to decrypt stored records. | Render secret store |
| WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION | Positive decimal version from the key ring used for new subscription encryption. | Render runtime |
| WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY | Legacy compatibility key; used as version 1 only when no key ring is configured. | Render secret store |

Visitor push is disabled by default. If enabled, all VAPID values and the current encryption key must validate; the public endpoint returns only the enabled state and VAPID public key. Keep VAPID private and encryption keys exclusively in the backend secret store. Do not put these values in Vite variables or commit actual keys. Phase 2 stores encrypted browser subscription material and per-conversation consent bindings. Phase 4 atomically creates an owner-reply outbox job with a newly committed owner message, then a bounded background worker sends a generic notification to active subscriptions bound to that conversation. No message content is included in the push payload. The worker starts only in a Render production-mode process with explicit staging/production environment and complete push configuration; it scans immediately, then polls every 30 seconds while idle and every 5 seconds while work remains. No keys or hosted settings are configured by this source change.

### Encryption key rotation

The legacy `WEB_PUSH_SUBSCRIPTION_ENCRYPTION_KEY` is version 1. To rotate safely, first configure a key ring containing version 1 and the new version, while keeping the current version at 1. Verify the service remains enabled and version-1 records decrypt in a controlled server-side check. Then set `WEB_PUSH_SUBSCRIPTION_ENCRYPTION_CURRENT_VERSION` to the new version; new records use that version while older versions remain decryptable. Re-encrypt retained records using an audited, idempotent server-side migration that decrypts with each record's `keyVersion`, authenticates the existing AAD, encrypts with the current version and updates both the envelope and top-level version in one transaction. Verify no retained records use the old version before removing its key. If a required key version is missing, decryption fails closed; never substitute another key or expose plaintext to a browser. No migration is implemented in Phase 2.

### Subscription retention and cleanup

Active parent and binding records expire 90 days after the last explicit consent/registration. Expired records are inactive immediately in application logic. Revoking the last binding or the whole device removes encrypted endpoint/key material immediately and retains a minimal revoked parent tombstone for 90 days; bindings retain only their capability hash, conversation link, status, generation and timestamps until their own expiry. Conversation-binding revocation reconciles at most 101 currently active binding records in its transaction and persists a conservative count when the per-device binding set exceeds that bound. The reconciliation query requires the `conversationBindings` composite index on `generation ASC, status ASC, expiresAt ASC`. Configure Firestore TTL explicitly for the `privatePushSubscriptions` and `conversationBindings` collection groups on `expiresAt`. Firestore TTL is asynchronous and deleting a parent does not cascade into subcollections, so both collection groups need a policy. TTL is cleanup only: API authorization must continue checking status, generation and expiry. Verify the index and TTL policies before enabling collection; Phase 2 does not assume they exist.

Phase 4 creates one seven-day `privatePushOutbox` job per newly committed owner reply when push is explicitly enabled. Jobs contain only conversation/message references and processing metadata. Delivery records are private subcollection documents with the same seven-day expiry. The worker claims jobs transactionally with a ten-minute lease, processes one job at a time in bounded pages of ten subscriptions, and retries transient delivery failures at most five times per device with capped exponential backoff; a crashed lease becomes eligible again after expiry. Each eligible subscription receives a deterministically reused 24-hour restoration event before delivery is attempted. Configure Firestore TTL explicitly for collection groups `privatePushOutbox` (`expiresAt`), `deliveries` (`expiresAt`), and `privatePushRestorationEvents` (`expiresAt`), in addition to the existing subscription and conversation-binding expiry policies. The `deliveries` policy applies to every subcollection with that collection ID, so confirm the collection-group scope before enabling it. TTL is asynchronous cleanup only; all application authorization and worker eligibility checks enforce status and expiry without relying on TTL. No hosted TTL policy or push configuration is assumed or configured.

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
| `EMAIL_SMTP_URL` | SMTP connection configuration; email is sent only when this is configured. | Secret |
| `EMAIL_FROM` | Email sender identity. | Non-secret configuration |
| `META_WHATSAPP_MODE` | Must be `sandbox` to enable the Meta test sender in a non-production runtime. Keep unset until post-deployment sandbox authorization. | Non-secret configuration |
| `WHATSAPP_API_TOKEN` | Meta Graph API sandbox credential. Do not configure before post-deployment sandbox testing; production runtimes reject outbound Meta sends. | Secret |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta sandbox sender ID; must also appear in the exact sender allowlist. | Non-secret identifier |
| `META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS` | Comma-separated allowlist of verified Meta sandbox sender IDs. | Non-secret configuration |
| `META_WHATSAPP_RECIPIENT_HMAC_SECRET` | Protects recipient references for the sandbox integration. | Secret |
| `META_WHATSAPP_GRAPH_API_VERSION` | Versioned Meta Graph API path, such as `vN.N`. | Non-secret configuration |
| `META_WHATSAPP_TEMPLATE_NAME` | Must match the approved sandbox template contract. | Non-secret configuration |
| `META_WHATSAPP_TEMPLATE_LANGUAGE` | Language code for the approved sandbox template. | Non-secret configuration |
| `SMS_PROVIDER_API_KEY` | No SMS delivery adapter is implemented; MSG91 is excluded. Do not configure. | Not used |
| `MASKED_CALLING_PROVIDER` | No masked-calling delivery adapter is implemented; Exotel is excluded. Do not configure. | Not used |
| `MASKED_CALLING_API_KEY` | No masked-calling delivery adapter is implemented; Exotel is excluded. Do not configure. | Not used |
| `MASKED_CALLING_RELAY_NUMBER` | No masked-calling delivery adapter is implemented; Exotel is excluded. Do not configure. | Not used |
| `GEMINI_API_KEY` | Reserved server-side AI credential; unused by current runtime paths unless a future feature enables it. | Secret; not currently required |

Meta WhatsApp outbound delivery is deferred until after deployment and is sandbox-only. The production Render Blueprint does not configure Meta sender credentials or the sandbox mode switch. MSG91 SMS and Exotel masked calling remain excluded.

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

The public browser Firebase settings are stored in `firebase-applet-config.json` and `firebase-applet-config.staging.json`. Production runtime and deployment use the named Firestore database `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b`. Staging uses `(default)` with the separate `firebase.staging.json` deployment mapping. Server staging selection is controlled by `CARPING_ENV`; browser staging selection is controlled by `VITE_CARPING_ENV` or Vite's staging build mode. Firestore rules and indexes are configured separately from environment variables. Use `firebase.json` for production deployment and `firebase.emulator.json` for local loopback emulators.

## Rate limiting operations

The application selects its rate-limit store explicitly through `CARPING_RATE_LIMIT_STORE`. `local` uses the bounded, expiring in-process adapter and is permitted only for local development and explicitly temporary staging. It does not share counters across instances or restarts. `redis` uses the shared Redis-compatible store and is required in production; startup fails if the production selector or `REDIS_URL` is missing or unsafe. The production Render Blueprint selects Redis and declares `REDIS_URL` as a non-synced secret. The staging Blueprint remains on local mode until an operator creates and configures a staging Key Value service, so current staging behavior is not changed by this source update.

Redis counters use an atomic Lua increment/expiry operation and versioned SHA-256-derived keys (`carping:ratelimit:v1:<sha256(logical-key)>`). The client has bounded queue, timeout and reconnect settings. It never logs connection details. If Redis is unavailable, protected requests fail closed with a stable 503; `/api/health` reports only store mode and readiness. Preserve the current route thresholds and window durations.

The approved Render Key Value Free plan is for staging/testing only (25 MB, 50 connections, no disk persistence). Treat counters as disposable because restart, maintenance or plan upgrade may clear them. Use the same-region internal URL and keep external connections disabled. Production requires a paid shared backend. A real Redis/Valkey integration test remains an operational validation item; current adapter tests use a mocked Redis client.
