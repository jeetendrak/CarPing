# CarPing Firestore Backup and Restore Readiness

## Scope and safety

This runbook covers Firestore data protection for CarPing. It is an operational guide only: it does not create backups, enable Google Cloud settings, export data, import data, or change any Firebase project.

**Never test a restore against the live production database.** Restore into a separate, isolated project/database first, validate the restored data and application behavior, and obtain explicit approval before any production recovery action.

## Database targets and observed cloud settings

| Environment | Firebase project | Firestore database | Region | PITR | Scheduled backups |
|---|---|---|---|---|---|
| Production | `gen-lang-client-0377207349` | `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b` | `asia-south1` | Not inspected | Not inspected |
| Staging | `carping-staging` | `(default)` | `asia-south1` (Mumbai) | Disabled | Disabled |

Staging values and settings were confirmed from the Google Cloud Console screenshots supplied during the release-readiness review on 2026-12-11. The staging Disaster recovery page reported that billing must be enabled to use disaster recovery features; its Edit control was unavailable, both PITR and scheduled backups were disabled, and the backups table showed no rows. The project intentionally keeps these features disabled to avoid enabling billing. This is an accepted staging cost-control decision, not a task to enable billing.

The production Disaster recovery page was not verified. During the attempted production review, the Cloud Console screenshot still showed the project selector as **CarPing Staging**, so it did not establish the production database's recovery settings. The project owner has elected to defer this recovery review and not enable billing or disaster recovery features as part of the current release preparation. Do not state that production PITR or scheduled backups are disabled; their actual state remains unverified.

## Repository readiness findings

- Firestore security rules are version-controlled in `firestore.rules`.
- Composite indexes are version-controlled in `firestore.indexes.json`.
- Local Auth and Firestore emulators are configured in `firebase.emulator.json`, bound to loopback ports.
- GitHub CI runs Firestore security-rule tests and Firestore emulator HTTP integration tests.
- Separate staging and production Firestore deployment manifests are checked in.
- The repository does not contain a scheduled Firestore export workflow, backup script, restore script, backup retention policy, or backup verification record.
- No repository evidence establishes whether a protected Cloud Storage backup bucket, retention lock, lifecycle policy, or cross-project backup destination exists.

**Conclusion:** application rules and emulator validation are versioned. Staging-native PITR and scheduled backups are intentionally disabled because they require billing. Production recovery settings remain uninspected and recovery coverage is unverified. Disaster recovery is not part of the current release scope by owner decision. Do not describe automated backups as available for either environment without separate evidence.

## Current owner decision

- Keep staging PITR and scheduled backups disabled.
- Defer the production Disaster recovery inspection for this release.
- Do not enable billing, PITR, scheduled backups, scheduled exports, or paid backup infrastructure without a new explicit approval.
- Revisit recovery planning separately if the project owner later changes the cost decision.

## Export procedure (future operator reference; not executed)

Only if a future approved backup plan selects export-based protection, an authorized operator must first approve a dedicated destination bucket, IAM, retention, schedule and costs. Substitute verified values; do not copy placeholders literally.

```powershell
$ProjectId = "gen-lang-client-0377207349"
$DatabaseId = "ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b"
$BackupBucket = "gs://REPLACE_WITH_APPROVED_BACKUP_BUCKET"
$BackupPrefix = "carping/firestore/production/REPLACE_WITH_UTC_TIMESTAMP"

gcloud config set project $ProjectId
gcloud firestore export "$BackupBucket/$BackupPrefix" --database="$DatabaseId"
```

Before execution, verify the active Google Cloud account, project, database ID, destination bucket, and IAM permissions. Record the operation ID, start/end time, result, export URI, and any warnings. Never export production data to a public or personal bucket.

## Restore drill (future operator reference; isolated destination only)

1. Create or designate a separate, isolated recovery project/database. Do not target the production database.
2. Confirm the selected export is complete, its source project/database and timestamp are known, and its Cloud Storage objects are readable by the recovery operator.
3. Review the target project and database explicitly. A restore drill must not use the production project/database variables from the export procedure.
4. Import the selected export into the isolated destination using an authorized operator and the documented Google Cloud procedure.
5. Validate collection/document counts and representative records; verify key relationships across users, vehicles, QR tags, public indexes, routing, activation credentials, orders, payments, inventory, conversations, alerts, and audit logs. Treat counts as reconciliation signals, not sole proof of correctness.
6. Confirm sensitive records remain protected, Firestore rules and indexes are deployed to the recovery environment, and the application can connect to the restored database without pointing at production.
7. Record duration, errors, missing data, validation results, and corrective actions. Destroy or retain the isolated recovery environment according to the approved test-data policy.

Do not use a production import as a substitute for a controlled recovery plan. Import operations may merge data into an existing database; they are not a safe “rewind” or automatic deletion of newer documents.

## Recovery controls and evidence to maintain if revisited

- Named database, project, location, RPO and RTO.
- Approved backup schedule, retention period, bucket URI, bucket region, encryption and IAM owners.
- Latest successful export timestamp and operation ID.
- Alerting owner and missed-backup escalation path.
- Last successful isolated restore-drill date, duration, validation evidence and action items.
- Approval record for any production recovery, including chosen recovery point and impact assessment.

## Release gate

Firestore disaster recovery is **deferred and not claimed as production-ready**. If the owner later reopens this work, verify production cloud settings, approve the cost and recovery strategy, establish monitored backups/exports if selected, and complete a restore drill into an isolated environment before claiming recoverability.

**No backup or restore was performed. No billing or recovery setting was changed.**
