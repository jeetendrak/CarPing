# CarPing Firestore Backup and Restore Readiness

## Scope and safety

This runbook covers Firestore data protection for CarPing. It is an operational guide only: it does not create backups, enable Google Cloud settings, export data, import data, or change any Firebase project.

**Never test a restore against the live production database.** Restore into a separate, isolated project/database first, validate the restored data and application behavior, and obtain explicit approval before any production recovery action.

## Database targets and observed cloud settings

| Environment | Firebase project | Firestore database | Region | PITR | Scheduled backups |
|---|---|---|---|---|---|
| Production | `gen-lang-client-0377207349` | `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b` | `asia-south1` | Not verified | Not verified |
| Staging | `carping-staging` | `(default)` | `asia-south1` (Mumbai) | Disabled | Disabled |

Staging values and settings above were confirmed from the Google Cloud Console screenshots supplied during the release-readiness review on 2026-12-11. The staging Disaster recovery page reported that billing must be enabled to use disaster recovery features; its Edit control was unavailable, both PITR and scheduled backups were disabled, and the backups table showed no rows. The project intentionally keeps these features disabled to avoid enabling billing. This is an accepted staging cost-control decision, not a task to enable billing.

Production backup/recovery settings have not yet been inspected. Do not infer production status from staging.

## Repository readiness findings

- Firestore security rules are version-controlled in `firestore.rules`.
- Composite indexes are version-controlled in `firestore.indexes.json`.
- Local Auth and Firestore emulators are configured in `firebase.emulator.json`, bound to loopback ports.
- GitHub CI runs Firestore security-rule tests and Firestore emulator HTTP integration tests.
- Separate staging and production Firestore deployment manifests are checked in.
- The repository does not contain a scheduled Firestore export workflow, backup script, restore script, backup retention policy, or backup verification record.
- No repository evidence establishes whether a protected Cloud Storage backup bucket, retention lock, lifecycle policy, or cross-project backup destination exists.

**Conclusion:** application rules and emulator validation are versioned. Staging-native PITR and scheduled backups are intentionally disabled because they require billing. Production backup coverage and recoverability remain unverified. Do not describe automated backups as available for either environment without separate evidence.

## Required cloud-side review (manual, administrator-controlled)

1. Keep staging PITR and scheduled backups disabled unless the project owner explicitly changes the cost decision.
2. In Google Cloud Console, select the production project `gen-lang-client-0377207349` and verify the named Firestore database, location, billing status, PITR and scheduled-backup settings.
3. If production recovery features require billing, present the cost implications and obtain explicit approval before enabling billing or changing settings. Do not enable billing on the user's behalf.
4. If an approved export-based backup approach is chosen, create or designate a dedicated Cloud Storage bucket. Prefer a separate, access-restricted backup project or equivalent administrative boundary. Configure appropriate encryption, least-privilege IAM, audit logging and lifecycle/retention controls.
5. Ensure the identity used for exports has only the permissions required to export to the designated bucket. Do not put service-account JSON, private keys, or credentials in this repository, GitHub variables, or frontend environment variables.
6. Configure scheduled exports only after the destination, permissions, schedule, retention and cost have been approved. Record the schedule, destination, last successful export time and alert destination.
7. Establish monitoring for failed or missed exports and storage/retention policy drift. A successful job status alone is not proof that the backup can be restored.

## Export procedure (operator-run; not executed by this change)

Only after the destination bucket and IAM have been approved, an authorized operator can use the Google Cloud CLI. Substitute verified values; do not copy placeholders literally.

```powershell
$ProjectId = "gen-lang-client-0377207349"
$DatabaseId = "ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b"
$BackupBucket = "gs://REPLACE_WITH_APPROVED_BACKUP_BUCKET"
$BackupPrefix = "carping/firestore/production/REPLACE_WITH_UTC_TIMESTAMP"

gcloud config set project $ProjectId
gcloud firestore export "$BackupBucket/$BackupPrefix" --database="$DatabaseId"
```

Before execution, verify the active Google Cloud account, project, database ID, destination bucket, and IAM permissions. Record the operation ID, start/end time, result, export URI, and any warnings. Never export production data to a public or personal bucket.

## Restore drill (isolated destination only)

1. Create or designate a separate, isolated recovery project/database. Do not target the production database.
2. Confirm the selected export is complete, its source project/database and timestamp are known, and its Cloud Storage objects are readable by the recovery operator.
3. Review the target project and database explicitly. A restore drill must not use the production project/database variables from the export procedure.
4. Import the selected export into the isolated destination using an authorized operator and the documented Google Cloud procedure.
5. Validate collection/document counts and representative records; verify key relationships across users, vehicles, QR tags, public indexes, routing, activation credentials, orders, payments, inventory, conversations, alerts, and audit logs. Treat counts as reconciliation signals, not sole proof of correctness.
6. Confirm sensitive records remain protected, Firestore rules and indexes are deployed to the recovery environment, and the application can connect to the restored database without pointing at production.
7. Record duration, errors, missing data, validation results, and corrective actions. Destroy or retain the isolated recovery environment according to the approved test-data policy.

Do not use a production import as a substitute for a controlled recovery plan. Import operations may merge data into an existing database; they are not a safe “rewind” or automatic deletion of newer documents.

## Recovery controls and evidence to maintain

- Named database, project, location, RPO and RTO.
- Backup schedule, retention period, bucket URI, bucket region, encryption and IAM owners, if an export-based approach is approved.
- Latest successful export timestamp and operation ID, if scheduled exports are configured.
- Alerting owner and missed-backup escalation path.
- Last successful isolated restore-drill date, duration, validation evidence and action items.
- Approval record for any production recovery, including chosen recovery point and impact assessment.

## Release gate

Do not mark Firestore disaster recovery as production-ready until the production cloud-side recovery strategy is explicitly reviewed and approved, any approved backups/exports are running and monitored, and a restore drill into an isolated environment has completed successfully. Record recovery objectives, owners and evidence.

**No backup or restore was performed as part of this repository change. No billing or recovery setting was changed.**
