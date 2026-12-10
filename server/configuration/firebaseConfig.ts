import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { initializeApp, cert, getApps, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, type Firestore } from 'firebase-admin/firestore';

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  oAuthClientId?: string;
}

export const SINGLE_FIRESTORE_DATABASE_ID = 'ai-studio-85d473f1-4691-4f07-aaed-8c7b4d5fd32b';

const carpingEnvironment = (process.env.CARPING_ENV || 'production').trim();

if (!['production', 'staging'].includes(carpingEnvironment)) {
  throw new Error('[CarPing Security] CARPING_ENV must be production or staging.');
}

export const IS_STAGING_ENVIRONMENT = carpingEnvironment === 'staging';

const configFilename = IS_STAGING_ENVIRONMENT
  ? 'firebase-applet-config.staging.json'
  : 'firebase-applet-config.json';

const configPath = path.resolve(process.cwd(), configFilename);

const parsedConfig: FirebaseAppletConfig = JSON.parse(
  fs.readFileSync(configPath, 'utf-8')
);

if (IS_STAGING_ENVIRONMENT) {
  if (parsedConfig.projectId !== 'carping-staging') {
    throw new Error(
      '[CarPing Security] Staging environment must use the carping-staging Firebase project.'
    );
  }

  if (parsedConfig.firestoreDatabaseId !== '(default)') {
    throw new Error(
      '[CarPing Security] Staging must use the default Firestore database.'
    );
  }
} else if (parsedConfig.firestoreDatabaseId !== SINGLE_FIRESTORE_DATABASE_ID) {
  console.warn(
    `[CarPing] Enforcing single Firestore database ${SINGLE_FIRESTORE_DATABASE_ID} (config had "${parsedConfig.firestoreDatabaseId || ''}").`
  );
  parsedConfig.firestoreDatabaseId = SINGLE_FIRESTORE_DATABASE_ID;
}

// Firestore Emulator must always use a loopback address and must never be
// enabled in production.
const firestoreEmulatorHost = (process.env.FIRESTORE_EMULATOR_HOST || '').trim();
const isLoopbackFirestoreEmulator =
  /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(firestoreEmulatorHost);

if (
  firestoreEmulatorHost &&
  (!isLoopbackFirestoreEmulator || process.env.NODE_ENV === 'production')
) {
  throw new Error(
    'CarPing local Firestore emulator mode accepts only a loopback host and is forbidden in production.'
  );
}

// Authentication Emulator must also be loopback-only and must never be
// enabled in production. Firebase Admin SDK requires host:port without a URL scheme.
const authEmulatorHost = (
  process.env.FIREBASE_AUTH_EMULATOR_HOST || ''
).trim();
const isLoopbackAuthEmulator =
  /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(authEmulatorHost);

if (
  authEmulatorHost &&
  (!isLoopbackAuthEmulator || process.env.NODE_ENV === 'production')
) {
  throw new Error(
    'CarPing local Authentication emulator mode accepts only a loopback host and is forbidden in production.'
  );
}

const isIsolatedFirestoreEmulatorTest =
  process.env.NODE_ENV === 'test' && Boolean(firestoreEmulatorHost);

const isLocalFirestoreEmulator =
  process.env.NODE_ENV !== 'test' &&
  process.env.NODE_ENV !== 'production' &&
  isLoopbackFirestoreEmulator;

const isLocalAuthEmulator =
  process.env.NODE_ENV !== 'production' &&
  isLoopbackAuthEmulator;

// Require both emulators together for normal local development. This avoids
// mixing local Firestore data with production Authentication, or vice versa.
if (
  process.env.NODE_ENV !== 'test' &&
  isLocalFirestoreEmulator !== isLocalAuthEmulator
) {
  throw new Error(
    '[CarPing Security] Local Firestore and Authentication emulators must be enabled together.'
  );
}

export const ACTIVE_FIRESTORE_DATABASE_ID = isLocalFirestoreEmulator
  ? '(default)'
  : IS_STAGING_ENVIRONMENT
    ? '(default)'
    : SINGLE_FIRESTORE_DATABASE_ID;

if (isIsolatedFirestoreEmulatorTest) {
  const bracketedHost = firestoreEmulatorHost.match(/^\[([^\]]+)\](?::\d+)?$/);
  const emulatorHost = bracketedHost?.[1] ?? firestoreEmulatorHost.replace(/:\d+$/, '');
  const emulatorProjectId =
    process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';

  if (!['127.0.0.1', 'localhost', '::1'].includes(emulatorHost)) {
    throw new Error('CarPing Firestore integration tests may connect only to a local emulator host.');
  }

  if (!emulatorProjectId.startsWith('demo-')) {
    throw new Error('CarPing Firestore integration tests require an isolated demo-* project ID.');
  }

  parsedConfig.projectId = emulatorProjectId;
}

export const firebaseConfig: FirebaseAppletConfig = parsedConfig;

let adminApp: App | null = null;
let adminDb: Firestore | null = null;
let adminAuth: Auth | null = null;
let adminProjectMatch = true;
let serviceAccountProjectId: string | null = null;
let adminInitError: string | null = null;

if (isIsolatedFirestoreEmulatorTest) {
  // Test-only Admin SDK connection. The local-host and demo-project checks above
  // prevent integration tests from reaching the production Firebase project.
  const emulatorAppName = 'carping-firestore-emulator-test';
  const emulatorProjectId = firebaseConfig.projectId;

  adminApp = getApps().find((app) => app.name === emulatorAppName)
    ?? initializeApp({ projectId: emulatorProjectId }, emulatorAppName);

  if (adminApp.options.projectId !== emulatorProjectId) {
    throw new Error('Firestore emulator Admin app project ID mismatch.');
  }

  adminDb = getAdminFirestore(adminApp, SINGLE_FIRESTORE_DATABASE_ID);
  adminAuth = getAuth(adminApp);
} else if (isLocalFirestoreEmulator) {
  // Local Firestore and Authentication testing. The corresponding emulator
  // environment variables direct both Admin SDK services to loopback emulators.
  // No production service-account key is required.
  const localEmulatorAppName = 'carping-local-firestore-emulator';

  adminApp = getApps().find((app) => app.name === localEmulatorAppName)
    ?? initializeApp(
      { projectId: firebaseConfig.projectId },
      localEmulatorAppName
    );

  if (adminApp.options.projectId !== firebaseConfig.projectId) {
    throw new Error('CarPing local emulator project ID mismatch.');
  }

  adminDb = getAdminFirestore(adminApp, ACTIVE_FIRESTORE_DATABASE_ID);
  adminAuth = getAuth(adminApp);
} else if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
    if (typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }

    serviceAccountProjectId =
      typeof serviceAccount.project_id === 'string' ? serviceAccount.project_id : null;

    if (serviceAccountProjectId && serviceAccountProjectId !== firebaseConfig.projectId) {
      adminProjectMatch = false;
      adminInitError = `Service account project_id (${serviceAccountProjectId}) does not match Firebase projectId (${firebaseConfig.projectId}).`;
      console.error(`[CarPing] ${adminInitError} Falling back to token-scoped REST against ${ACTIVE_FIRESTORE_DATABASE_ID}.`);
    } else {
      adminApp = getApps()[0] ?? initializeApp({
        credential: cert(serviceAccount),
        projectId: firebaseConfig.projectId,
      });
      adminDb =
        ACTIVE_FIRESTORE_DATABASE_ID === '(default)'
          ? getAdminFirestore(adminApp)
          : getAdminFirestore(adminApp, ACTIVE_FIRESTORE_DATABASE_ID);
      adminAuth = getAuth(adminApp);
    }
  } catch (err) {
    adminInitError = err instanceof Error ? err.message : 'Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY';
    console.error('[CarPing] Failed to initialize firebase-admin with service account:', err);
  }
}

export function getAdminDb(): Firestore | null {
  return adminDb;
}

export function getAdminAuth(): Auth | null {
  return adminAuth;
}

export function getAdminSdkStatus() {
  return {
    configured: Boolean(adminDb),
    authConfigured: Boolean(adminAuth),
    projectMatch: adminProjectMatch,
    serviceAccountProjectId,
    initError: adminInitError,
  };
}

let cachedDbHealth: {
  checkedAt: number;
  connected: boolean;
  error?: string;
} | null = null;

export async function checkSingleDatabaseHealth(): Promise<{
  projectId: string;
  databaseId: string;
  singleDatabaseEnforced: boolean;
  region: string;
  adminSdkConfigured: boolean;
  adminAuthConfigured: boolean;
  projectMatch: boolean;
  firestoreConnected: boolean;
  firestoreError?: string;
}> {
  const now = Date.now();
  if (!cachedDbHealth || now - cachedDbHealth.checkedAt > 10_000) {
    try {
      if (adminDb) {
        await adminDb.doc('applicationSettings/public_catalog').get();
      } else if (isLocalFirestoreEmulator) {
        throw new Error(
          '[CarPing Security] Local Firestore emulator mode is active, ' +
          'but Firebase Admin SDK is unavailable. ' +
          'Production REST health-check fallback is blocked.'
        );
      } else {
        const res = await fetch(
          `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${ACTIVE_FIRESTORE_DATABASE_ID}/documents/applicationSettings/public_catalog?key=${encodeURIComponent(firebaseConfig.apiKey)}`
        );
        if (!res.ok && res.status !== 404) {
          throw new Error(`Firestore REST check returned HTTP ${res.status}`);
        }
      }

      cachedDbHealth = { checkedAt: now, connected: true };
    } catch (err) {
      cachedDbHealth = {
        checkedAt: now,
        connected: false,
        error: err instanceof Error ? err.message : 'Firestore connectivity check failed',
      };
    }
  }

  return {
    projectId: firebaseConfig.projectId,
    databaseId: ACTIVE_FIRESTORE_DATABASE_ID,
    singleDatabaseEnforced: true,
    region: 'asia-south1',
    adminSdkConfigured: Boolean(adminDb),
    adminAuthConfigured: Boolean(adminAuth),
    projectMatch: adminProjectMatch,
    firestoreConnected: cachedDbHealth.connected,
    ...(cachedDbHealth.connected ? {} : { firestoreError: cachedDbHealth.error || adminInitError || undefined }),
  };
}

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }

  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys: ${res.status}`);
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600 * 1000;
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = { certs, expiresAt: now + maxAgeMs };
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedUser> {
  // Firebase Authentication Emulator tokens are unsigned. Verify them only
  // through the Admin SDK whose emulator host was validated above.
  // Never fall through to production certificate verification.
  if (isLocalAuthEmulator) {
    if (!adminAuth) {
      throw new Error(
        '[CarPing Security] Local Authentication Emulator is enabled, ' +
        'but Firebase Admin Auth is unavailable. Token verification blocked.'
      );
    }

    const decodedToken = await adminAuth.verifyIdToken(idToken);

    return {
      uid: decodedToken.uid,
      email: decodedToken.email || '',
      emailVerified: decodedToken.email_verified === true,
      name: decodedToken.name,
    };
  }

  // Production path: retain the existing RS256 signature verification.
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (payload.aud !== firebaseConfig.projectId) {
    throw new Error('Invalid token audience');
  }

  const expectedIss = `https://securetoken.google.com/${firebaseConfig.projectId}`;
  if (payload.iss !== expectedIss) {
    throw new Error('Invalid token issuer');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Invalid token subject');
  }

  const certs = await getGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Signing certificate not found');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const signature = decodeBase64Url(signatureB64);
  const valid = verifier.verify(certPem, signature);
  if (!valid) {
    throw new Error('Invalid token signature');
  }

  return {
    uid: payload.sub,
    email: payload.email || '',
    emailVerified: payload.email_verified === true,
    name: payload.name,
  };
}

export const BOOTSTRAPPED_ADMIN_EMAIL = 'jeetendrakulkarni1@gmail.com';
