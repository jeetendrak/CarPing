# Local emulator test payment

The synthetic payment route is mounted only for one of these exact development
emulator profiles:

| Profile | Firebase project | Firestore Emulator | Auth Emulator | Firestore database |
| --- | --- | --- | --- | --- |
| Phase 4 | `demo-carping-phase4` | `127.0.0.1:8080` | `127.0.0.1:9099` | `(default)` |
| Isolated idempotency E2E | `demo-carping-idempotency-e2e` | `127.0.0.1:8180` | `127.0.0.1:9199` | `(default)` |

Both `NODE_ENV` and `CARPING_ENV` must be `development`. The project, emulator
hosts, database, and both Admin SDK project IDs must match one complete profile;
mixed tuples, aliases, remote hosts, staging, production, and missing emulator
configuration are rejected. Never point either profile at the other profile's
emulators.

The route accepts only an existing QR tag ID. The server requires an
email-verified owner, an unpaid digital tag in a disabled/pending state, and a
vehicle owned by that account. The tag must contain its raw `publicToken` and
matching `publicTokenHash`. The client cannot supply an amount, payment state,
order/provider IDs, owner ID, or confirmation flag.

For an isolated E2E run, use the app on port `5173`, sign in as the synthetic
owner, and invoke:

```text
POST /api/local-test/payments/qr/<owned-pending-digital-tag-id>
Authorization: Bearer <owner Firebase ID token>
```

The server creates deterministic synthetic `dev_test` order/payment identities
and uses the existing atomic `fulfillPaidOrder` path. Replays return the
existing fulfillment. No Razorpay or other external payment provider is called.
The fulfillment records are local synthetic test data, not evidence of a real
payment.

For fixture setup, generate the visitor token with the existing secure token
generator. Keep the raw value only in owner-readable `qrTags.publicToken`;
persist its hash in `qrTags.publicTokenHash` and the public index. `tagRouting`
contains only its routing fields and must not contain the raw token or its hash.
Never print a raw token or token-bearing visitor URL in logs.
