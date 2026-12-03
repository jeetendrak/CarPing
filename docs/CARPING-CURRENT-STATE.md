# CarPing Current State and Production Security Notes

## Repository baseline

- Repository: `https://github.com/jeetendrak/CarPing.git`
- Working branch for this remediation: `meta-webhook-staging`
- Baseline commit at remediation start: `ac8c6db50911ed673d28d8d6f129b9448904e4dc`
- Remediation changes are local and uncommitted. This document does not claim they are deployed.

## Architecture

- The React/Vite frontend is built as static assets. Production deployment documentation describes Hostinger; the staging branch uses a Vercel Preview frontend.
- The Express/TypeScript API runs on Render using `npm start` and serves `/api/*` routes.
- Firebase Authentication and Firestore provide identity and application storage. The browser uses Firebase client configuration; server routes verify Firebase ID tokens and use Firebase Admin SDK where configured.
- Anonymous QR visitors receive a 24-byte random capability represented as 48 hex characters. The server hashes it to resolve a private capability record. Owner messaging is authorized against the verified UID and the conversation owner record.
- Canonical messages are stored under `conversations/{conversationId}/messages/{messageId}`. Browser writes are denied by the Firestore rules; visitor and owner message operations go through server APIs.

## Environment separation

- Backend processes now require explicit `CARPING_ENV=staging` or `CARPING_ENV=production`; the Firebase configuration no longer defaults an absent selector to production.
- `render.staging.yaml` selects staging and the default Firestore database. `render.yaml` explicitly selects production.
- Staging Firebase identity is checked against the staging project and default database. Production retains its existing Firebase configuration.
- Frontend staging builds use `VITE_CARPING_ENV=staging` and the staging API origin. Vite build guards remain responsible for preventing a staging build from selecting production configuration.
- Local hosted environment values were not inspected or changed during this work. Operators must verify the actual Render/Vercel values before deployment.

## Security controls

- Firestore rules are default-deny. Canonical message reads are limited to the conversation owner; message writes, visitor capability records, and private messaging records are server-only.
- Protected API routes require a verified Firebase bearer token. Admin and superadmin gates use verified user identity and trusted role records/bootstrap policy.
- Visitor capabilities are validated as exactly 48 hexadecimal characters and hashed for lookup. Sensitive route segments and query strings are redacted from global error logs; error summaries omit message and stack content.
- Public error responses for authentication, checkout, payment verification and Razorpay webhook failures are stable and do not return raw exception messages.
- Rate limits use an explicitly selected store. The bounded, expiring local adapter is available for local development and temporary staging; the Redis adapter uses atomic counters with TTL and hashes every logical key. Production startup requires Redis and protected requests fail closed if it is unavailable.

## Rate-limiting architecture and operations

`server/services/rateLimitStore.ts` separates storage from routes. The local adapter wraps the bounded, expiring fixed-window map and refuses new keys at capacity rather than evicting active counters. The Redis adapter uses `redis@6.4.0`, one client per API process, a bounded command queue, socket/command timeouts, a short reconnect budget, and `disableOfflineQueue`. It executes one Lua script that increments the counter and applies `PEXPIRE` to the window atomically. Keys use `carping:ratelimit:v1:<sha256(logical-key)>`; raw visitor tokens, phone numbers and caller text are not stored.

The API preserves current thresholds on anonymous QR alerts, visitor history/messages, payment and Meta webhook ingress, and authenticated owner/PIN/invitation/society endpoints. `server.ts` initializes the configured store before listening. Production requires `CARPING_RATE_LIMIT_STORE=redis` and a valid shared `REDIS_URL`; local mode is rejected for production. A Redis outage returns a stable 503 for protected requests. `/api/health` reports only store mode and ready status, never connection details. `render.staging.yaml` explicitly selects local mode until the user creates and configures the staging Key Value service; current staging is therefore not yet cross-instance limited.

The approved staging target is Render Key Value Free (25 MB, 50 connections, no disk persistence). It is for staging and integration testing only; counters may be lost on restart, maintenance or upgrade. Production requires an approved paid shared backend. A real Redis/Valkey integration test was not possible because no local Redis/Valkey server or Docker command is installed; mock tests verify atomic semantics across independent adapters.

## Activation PIN compatibility

- New production activation PIN hashes use version 2 with `CARPING_PIN_PEPPER`.
- Production startup fails if the pepper is absent or shorter than 32 bytes.
- Version 1 hashes remain verifiable using the legacy compatibility key so existing QR credentials are not invalidated. That key is retained only for explicit version 1 verification; it is not selected for new production hashes.
- Keep version 1 verification until existing records are migrated or retired through a separately reviewed process. Do not rotate production credentials as part of this source change.

## Payments

- Checkout prices and order identity are derived server-side.
- Razorpay browser verification validates the signed order/payment identity and independently confirms provider order receipt, amount, currency, and captured state before fulfillment.
- Razorpay webhook signatures use raw-body HMAC. Captured fulfillment validates order, provider, payment, amount, currency, and mode in a Firestore transaction. Failed-payment records are created transactionally and tolerate duplicate callbacks.
- Razorpay, Cashfree, Easebuzz and Meta webhook ingress are rate-limited before provider-specific processing. Historical Razorpay per-order webhook secrets still require a bounded order/credential lookup before signature verification.
- Payment gateway configuration and records were not changed. Hosted gateway configuration was not inspected.

## WhatsApp status

WhatsApp two-way messaging is deferred from this production release. The notification provider now reports `unavailable`/`unimplemented` instead of claiming a message was queued when it did not call the Cloud API. The Meta callback marks incoming message payloads as unsupported and reports zero processed messages; it currently handles delivery-status callbacks only. A future WhatsApp phase must implement outbound sending, inbound routing to canonical conversations, provider identity mapping, deduplication, status synchronization, consent and messaging-window rules, and end-to-end acceptance tests.

## Dependencies and known issues

- `websocket-driver` is pinned by npm override to `0.8.3`, resolving the Firebase transitive dependency previously at `0.7.5`. `redis@6.4.0` is pinned as a production dependency and declares Node `>=20`. `npm ci`, the production dependency tree check, and npm audit completed with `0.8.3` installed and zero reported vulnerabilities.
- The Redis adapter has mock coverage but has not been tested against a real Redis/Valkey server. Render Key Value has not been created or configured; staging remains explicitly on local counters. Production Blueprint requires Redis, but an operator must configure the paid backend URL before deployment.
- Node 22 was installed user-locally and validated as Node `v22.23.5`; the system Node `v24.22.3` installation remains unchanged.
- The actual production Firebase rules/indexes, Render/Vercel variables, payment provider settings, and backups were not inspected or changed here.
- Production data backup/restore readiness must be confirmed operationally. Application rollback does not restore Firestore data.

## Deployment and rollback

- Set `CARPING_ENV` explicitly on every deployed backend. Production Render configuration must include `CARPING_ENV=production`, a project-matched Firebase service account, a unique strong `CARPING_PIN_PEPPER`, approved production CORS origins, and only intended provider secrets.
- Staging must retain its separate project, API origin, CORS origins, service account, and pepper. Never copy production credentials to staging.
- Vercel Preview must use staging-only public build variables. Production frontend publishing follows the currently approved production host workflow; reconcile host documentation and actual deployment ownership before release.
- Existing [deployment guidance](../DEPLOYMENT_GUIDE.md) describes application rollback. Verify a current production Firestore backup and perform a restore exercise before a production change that can affect persistent data.
- Do not deploy Firestore rules/indexes or application changes implicitly. Review and target the intended Firebase project explicitly.

## Outstanding production-readiness requirements

1. Provision and validate a paid shared Render Key Value service, then securely configure production `REDIS_URL` before deploying the production Blueprint.
2. Ensure production has a valid pepper and explicit environment selector before rollout.
3. Re-run the suite and builds under Node 22 after any further source or dependency changes before production rollout.
4. Confirm protected log access/retention and review all external provider error handling.
5. Verify production environment values, Firebase rules/index state, gateway configuration, backups, and rollback access through authorized operational checks.
6. Keep WhatsApp chat explicitly out of scope until its separate implementation and acceptance phase is complete.

## Phase 2 final validation (2026-12-03)

- npm registry access was restored for the clean install. The production tree resolves `websocket-driver@0.8.3` via `firebase@13.3.0` → `@firebase/database@1.1.6` → `faye-websocket@0.11.4`; `faye-websocket` declares `websocket-driver >=0.5.1`. Version 0.8.3 satisfies that range and is beyond both advisory fixes. `npm ci` and `npm audit --omit=dev` completed with zero reported vulnerabilities.
- The Redis adapter is implemented with `redis@6.4.0` (Node >=20), explicit store selection, production startup enforcement, atomic Lua INCR/PEXPIRE, namespaced hashed keys, bounded connection/retry/command behavior, safe readiness and request failure handling. No Redis server/client credentials or hosted Render Key Value service were used.
- Render manifests select `local` for staging until manual Key Value setup, and require `redis` plus a non-synced `REDIS_URL` for production. The production Blueprint fails startup until the paid shared backend URL is configured.
- Emulator configuration is loopback-only. With Firebase CLI 15.38.0, demo project `demo-carping-phase2`, Auth at `127.0.0.1:9099`, and Firestore at `127.0.0.1:8080`, the payment integration suite passed 22/22. Both emulators were shut down and process environment variables were removed.
- Final review validation used user-local Node `v22.23.5` and npm `10.9.9`, verified against the official archive SHA-256. It passed 147/147 unit tests, 9/9 build/Firebase configuration tests, TypeScript lint/type-check, production build, staging build, and `git diff --check`. The payment Firestore integration suite passed 22/22 using only Auth and Firestore emulators bound to loopback with demo project `demo-carping-phase2`; the harness blocked unexpected outbound fetches. The final `dist/` artifact selected Firebase project `carping-staging` and `https://carping-api-staging.onrender.com`, contained no production API/project ID, had no `assets/aistudio` files, and retained the SPA entry point and inbox UI strings. System Node `v24.22.3` remains unchanged.
- Render Key Value Free remains a manual staging action: 25 MB, 50 connections, no persistence; counters may be lost during restart, maintenance, or plan upgrade. Production requires a paid backend. No Render resource or hosted setting was changed.
