# Meta WhatsApp Phase 3 Operations

Outbound Meta WhatsApp delivery is deferred until after deployment and is sandbox-only. Do not configure sender credentials or make provider requests during pre-deployment preparation. Production runtimes reject outbound sends.

## Sandbox configuration

The server must use `META_WHATSAPP_MODE=sandbox` and a non-production runtime. Configure `META_WHATSAPP_SANDBOX_PHONE_NUMBER_IDS` as a comma-separated, exact allowlist of Meta test sender phone-number IDs. `WHATSAPP_PHONE_NUMBER_ID` must match one entry. Verify those IDs in Meta's test assets before configuring them; the application checks exact membership and cannot independently query Meta to prove an ID is a test asset.

The server also requires `META_WHATSAPP_RECIPIENT_HMAC_SECRET` with at least 32 characters. Store it in the server's protected secret manager. It is never sent to the client. The remaining provider settings are `WHATSAPP_API_TOKEN`, `META_WHATSAPP_GRAPH_API_VERSION`, `META_WHATSAPP_TEMPLATE_NAME=carping_qr_alert`, and `META_WHATSAPP_TEMPLATE_LANGUAGE=en`.

The request builder emits exactly four body parameters in this order: vehicle label, issue category, urgency (`low`, `medium`, `high`, or `emergency`), and the fixed `/dashboard/alerts` path. This local contract does not prove that Meta has approved or remotely configured a template with those exact placeholders. Confirm that separately in the sandbox before enabling sends.

## Recipient reference migration

Earlier Phase 3 binding records used a domain-separated, unsalted SHA-256 phone reference (version 1). New reservations use HMAC-SHA256 (version 2). A version 1 binding remains usable only when the signed inbound sender matches its stored reference; that successful match upgrades the binding to version 2 transactionally. Existing notification provider mappings remain usable for callback processing and do not require a recipient-reference migration. Do not rotate `META_WHATSAPP_RECIPIENT_HMAC_SECRET` without an explicit migration of active version 2 bindings; a changed key will make those bindings fail closed.

## Accepted but unmapped message recovery

If Meta accepted a request but Firestore mapping writes failed persistently, the service does not resend the message and reports an unavailable mapping outcome. The accepted provider ID may not have reached Firestore, so this failure cannot be recovered automatically after the process loses that ID. There is no background scheduler configured in this phase.

After Firestore is healthy, an authorized operator must verify the Meta provider message ID from trusted Meta sandbox logs and identify the matching `notifications` reservation using its alert ID and owner/conversation metadata. In a protected server-side maintenance context with the required Admin Firestore configuration and HMAC secret, invoke `recoverMetaWhatsAppAccepted({ notificationId, providerId })` from `server/repositories/metaNotificationRepository.ts`. This operation validates the existing Meta sandbox reservation, transactionally writes the provider mapping and reply binding, and replays pending callbacks. It never calls the provider or sends a message. Do not invoke it with an unverified provider ID or guessed notification ID.

The exported `replayPendingMetaProviderCallbacks(providerId)` can retry callback replay independently when the mapping already exists. It never resends a WhatsApp message.
