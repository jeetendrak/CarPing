# CarPing Firestore Backup and Restore Readiness

## Scope and safety

This runbook covers Firestore data protection for CarPing. It is an operational guide only: it does not create backups, enable Google Cloud settings, export data, import data, or change any Firebase project.

**Never test a restore against the live production database.** Restore into a separate, isolated project/database first, validate the restored data and application behavior, and obtain explicit approval before any production recovery action.

## Database targets recorded in this repository

| Environment | Firebase project | Firestore database | Region |
|---|---|---|---|
| Production | `gen-lang-client-0377207349` | `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b` | `asia-south1` |
| Staging | `carping-staging` | `(default)` | Not recorded in the checked-in staging config |

These values come from `README.md`, `firebase-applet-config.json`, `firebase-applet-config.staging.json`, and `server/configuration/firebaseConfig.ts`. Confirm the actual database location in Google Cloud Console before scheduling backups or creating a destination.

## Repository readiness findings

- Firestore security rules are version-controlled in `firestore.rules`.
- Composite indexes are version-controlled in `firestore.indexes.json`.
- Local Auth and Firestore emulators are configured in `firebase.emulator.json`, bound to loopback ports.
- GitHub CI runs Firestore security-rule tests and Firestore emulator HTTP integration tests.
- The repository does not contain a `firebase.json` deployment manifest.
- No scheduled Firestore export workflow, backup script, restore script, backup retention policy, or backup verification record was found in the staging branch during this review.
- The repository does not establish whether Google Cloud Firestore automated backups or point-in-time recovery (PITR) are enabled for either database.
- The repository does not establish whether a protected Cloud Storage backup bucket, retention lock, lifecycle policy, or cross-project backup destination exists.

**Conclusion:** application rules and emulator validation are versioned, but production backup coverage and recoverability are not proven by repository configuration. Treat backup readiness as **not yet verified** until the cloud-side checks below are completed.

## Required cloud-side setup (manual, administrator-controlled)

1. In Google Cloud Console, select the production project `gen-lang-client-0377207349` and verify the named Firestore database and its location.
2. Review Firestore backup and point-in-time recovery settings for that exact database. Choose retention and recovery-point objectives appropriate to the business; record the approved values and the administrator who enabled them.
3. Create or designate a dedicated Cloud Storage bucket for exports. Prefer a separate, access-restricted backup project or equivalent administrative boundary. Enable appropriate encryption, least-privilege IAM, audit logging, lifecycle/retention controls, and deletion protection/retention lock where operationally appropriate.
4. Ensure the identity used for scheduled exports has only the permissions required to export to the designated bucket. Do not put service-account JSON, private keys, or credentials in this repository, GitHub variables, or frontend environment variables.
5. Configure a scheduled export using a controlled Cloud Scheduler/Cloud Run or equivalent Google Cloud mechanism. Store the schedule, destination, retention policy, last successful export time, and alert destination in the operations record. Do not run scheduled exports from a developer workstation.
6. Establish monitoring for failed or missed exports and storage/retention policy drift. A successful job status alone is not proof that the backup can be restored.

## Export procedure (operator-run; not executed by this change)

After the destination bucket and IAM have been approved, an authorized operator can use the Google Cloud CLI. Substitute verified values; do not copy placeholders literally.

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
- Backup schedule, retention period, bucket URI, bucket region, encryption and IAM owners.
- Latest successful export timestamp and operation ID.
- Alerting owner and missed-backup escalation path.
- Last successful isolated restore-drill date, duration, validation evidence and action items.
- Approval record for any production recovery, including chosen recovery point and impact assessment.

## Release gate

Do not mark Firestore disaster recovery as production-ready until:

- Cloud-side automated backups and/or PITR are verified enabled as approved.
- Scheduled exports to a protected destination are running and monitored.
- A restore drill into an isolated environment has completed successfully.
- Recovery objectives, owners and evidence are recorded.
- The production recovery procedure has a documented approval gate.

**No backup or restore was performed as part of this repository change.**
