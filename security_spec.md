# CarPing Security Specification & Invariants

## 1. Data Invariants
1. **Zero Public PII Exposure**: `publicTagIndex/{publicTokenHash}` and `publicConversations/{visitorTokenHash}` MUST NEVER contain `ownerId`, phone numbers, email addresses, flat numbers, or vehicle registration plates.
2. **List Blocking on Token Indexes**: `publicTagIndex`, `publicConversations`, and `tagActivationCredentials` MUST NEVER allow `list` queries by non-admins, preventing token/tag enumeration.
3. **Single-Use Activation PIN Protection**: Raw activation PINs are NEVER stored in Firestore or QR codes. Only salted, server-peppered SHA-256 hashes exist in `tagActivationCredentials/{tagId}`. Version 1 uses the legacy fallback pepper and applies to credentials without `pinHashVersion`; version 2 uses the configured `CARPING_PIN_PEPPER` (at least 32 bytes). Once consumed (`status: "used"`), a credential can never revert to `"pending"`.
4. **Privilege Escalation Prevention**: Users cannot assign themselves `role: "super_admin"` in `/users/{userId}` or write to `/admins/{userId}` unless they are already an admin or the verified bootstrap email.
5. **Cross-Tenant & Household Isolation**: Vehicle owners can only access their own vehicles or vehicles shared with an active `householdMembers` record. Organization members can only read/write within their `organizationId`.
6. **Temporal Integrity**: `createdAt` is validated against `request.time` on client writes and immutable on updates; `updatedAt` must match `request.time`.

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Self-Role Escalation**: `POST /users/{uid}` with `{ role: "super_admin", accountStatus: "active" }` by non-admin.
2. **Ghost Field Injection**: `PATCH /vehicles/{id}` adding `{ isVerified: true, adminOverride: true }`.
3. **Unverified Email Spoof**: Request with `email: "JeetendraKulkarni1@gmail.com"` and `email_verified: false`.
4. **Public PII Scrape**: `LIST /privateProfiles` or `GET /privateProfiles/{otherUid}` by another signed-in user.
5. **Cross-Owner Vehicle Hijack**: `PATCH /vehicles/{id}` changing `ownerId` to attacker UID.
6. **Public Tag Enumeration**: `LIST /publicTagIndex` by unauthenticated visitor.
7. **Activation PIN Reuse**: `PATCH /tagActivationCredentials/{tagId}` changing `status: "used"` back to `"pending"`.
8. **Cross-Organization Read**: `GET /organizations/{orgB}` by member of `orgA`.
9. **Conversation Enumeration**: `LIST /publicConversations` by anonymous visitor.
10. **Order Payment Forgery**: `PATCH /orders/{orderId}` setting `paymentStatus: "paid"` directly from non-admin client.
11. **Oversized String DoS**: `POST /vehicles/{id}` with 100KB `brand` string.
12. **Audit Log Tampering**: `DELETE /auditLogs/{id}` or `PATCH /auditLogs/{id}` by non-admin user.
