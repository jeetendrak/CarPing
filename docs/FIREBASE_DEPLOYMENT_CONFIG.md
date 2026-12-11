# CarPing Firebase Deployment Configuration

## Purpose and safety

CarPing keeps cloud Firestore deployment configuration separate for staging and production. Do not use an implicit project selection or substitute one environment's config for the other.

- `firebase.staging.json` deploys the checked-in rules and indexes to the staging project's default Firestore database.
- `firebase.production.json` deploys the same checked-in rules and indexes to the named production database in `asia-south1`.
- `firebase.emulator.json` remains dedicated to local/CI emulator startup. It is not a cloud deployment manifest.
- No `.firebaserc` alias is required; every cloud command below specifies its project explicitly.

The staging database location is not recorded in the repository. Confirm it in Google Cloud/Firebase Console or with the Firebase CLI before any staging deployment. The production database ID and region are recorded in the repository configuration and README.

## Pre-deployment review

From the repository root:

1. Confirm the active Google account has the intended Firebase project permissions.
2. Confirm the selected project and database:
   - Staging: project `carping-staging`, database `(default)`.
   - Production: project `gen-lang-client-0377207349`, database `ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b`, region `asia-south1`.
3. Review the exact `firestore.rules` and `firestore.indexes.json` changes before deployment.
4. Confirm the destination database exists and its location is correct. Do not create a replacement database as part of this procedure.
5. Keep production deployment behind an explicit release approval.

## Staging deployment (operator-run)

After confirming the staging default database location and reviewing the changes:

```powershell
npx --yes firebase-tools@15.37.0 deploy --only firestore --config firebase.staging.json --project carping-staging
```

This config contains one Firestore target: the staging project's default database.

## Production deployment (operator-run; approval required)

Only after staging review and explicit production approval:

```powershell
npx --yes firebase-tools@15.37.0 deploy --only firestore --config firebase.production.json --project gen-lang-client-0377207349
```

This config contains one Firestore target: the named production database. Do not run this command as part of routine staging validation.

## Emulator testing

Continue using the isolated emulator configuration in CI/local emulator workflows:

```powershell
npx --yes firebase-tools@15.37.0 emulators:exec --only firestore,auth --project demo-carping-phase2 --config firebase.emulator.json "npm run test:firestore:integration"
```

The emulator configuration binds to loopback addresses. Do not replace it with either cloud deployment manifest.

## What this configuration does not do

- It does not deploy rules or indexes by itself.
- It does not create, migrate, seed, export, import, or delete Firestore data.
- It does not enable backups, PITR, scheduled exports, or retention policies.
- It does not configure Authentication providers, Hosting, Cloud Functions, Storage rules, or secrets.
- No cloud deployment was performed when these configuration files were added.

## Release gate

A deployment is complete only after the operator records the exact project, database, commit, deployment command, CLI result, and post-deployment rules/index status. Any production change requires its own explicit approval and verification.
