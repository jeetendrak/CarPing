
import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  connectFirestoreEmulator,
} from 'firebase/firestore';
import productionFirebaseConfig from '../../firebase-applet-config.json';
import stagingFirebaseConfig from '../../firebase-applet-config.staging.json';

declare const __CARPING_FIREBASE_EMULATOR_PROJECT_ID__: string;

// Vite defines import.meta.env in the browser build.
// Node.js test execution through tsx may not provide it.
const viteEnv = (
  import.meta as ImportMeta & {
    env?: {
      DEV?: boolean;
      MODE?: string;
      VITE_CARPING_ENV?: string;
      VITE_API_BASE_URL?: string;
      VITE_USE_FIRESTORE_EMULATOR?: string;
      VITE_USE_FIREBASE_AUTH_EMULATOR?: string;
    };
  }
).env;

// Staging must be selected explicitly through the Vite build mode
// or the VITE_CARPING_ENV environment variable.
const isStagingBuild =
  import.meta.env?.MODE === 'staging' ||
  import.meta.env?.VITE_CARPING_ENV === 'staging';

if (
  isStagingBuild &&
  stagingFirebaseConfig.projectId !== 'carping-staging'
) {
  throw new Error(
    '[CarPing Security] Invalid staging Firebase project configuration.'
  );
}

const configuredFirebase = isStagingBuild
  ? stagingFirebaseConfig
  : productionFirebaseConfig;

const useLocalFirestoreEmulator =
  viteEnv?.DEV === true &&
  viteEnv?.VITE_USE_FIRESTORE_EMULATOR === 'true';

const useLocalAuthEmulator =
  viteEnv?.DEV === true &&
  viteEnv?.VITE_USE_FIREBASE_AUTH_EMULATOR === 'true';

// Both emulators must be enabled together during local development.
if (
  viteEnv?.DEV === true &&
  useLocalFirestoreEmulator !== useLocalAuthEmulator
) {
  throw new Error(
    '[CarPing Security] Firestore and Authentication emulators ' +
      'must be enabled together during local development.'
  );
}

const emulatorProjectId =
  typeof __CARPING_FIREBASE_EMULATOR_PROJECT_ID__ === 'string'
    ? __CARPING_FIREBASE_EMULATOR_PROJECT_ID__.trim()
    : '';
const useLocalFirebaseEmulators =
  viteEnv?.DEV === true && useLocalFirestoreEmulator && useLocalAuthEmulator;

if (
  useLocalFirebaseEmulators &&
  !/^demo-[a-z0-9-]{1,60}$/.test(emulatorProjectId)
) {
  throw new Error(
    '[CarPing Security] Local Firebase emulators require FIREBASE_EMULATOR_PROJECT_ID with a demo-* value.'
  );
}

// Keep the applet's staging/production configuration intact. Only the in-memory
// client config switches project IDs when both loopback emulators are enabled.
const firebaseConfig = useLocalFirebaseEmulators
  ? { ...configuredFirebase, projectId: emulatorProjectId }
  : configuredFirebase;

const app = initializeApp(firebaseConfig);

const activeFirestoreDatabaseId = useLocalFirestoreEmulator
  ? '(default)'
  : firebaseConfig.firestoreDatabaseId;

export const db = useLocalFirestoreEmulator
  ? getFirestore(app)
  : getFirestore(app, firebaseConfig.firestoreDatabaseId);

if (useLocalFirestoreEmulator) {
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  console.info(
    `[CarPing] Firestore emulator connected (project ${firebaseConfig.projectId}, 127.0.0.1:8080, default database).`
  );
}

export const auth = getAuth(app);

if (useLocalAuthEmulator) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099');
  console.info(
    `[CarPing] Firebase Authentication emulator connected (project ${firebaseConfig.projectId}, 127.0.0.1:9099).`
  );
}

export const googleProvider = new GoogleAuthProvider();

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue =
  (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationTypeValue,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };

  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{
  connected: boolean;
  projectId: string;
  databaseId: string;
  error?: string;
}> {
  try {
    await getDocFromServer(doc(db, 'applicationSettings', 'public_catalog'));

    return {
      connected: true,
      projectId: firebaseConfig.projectId,
      databaseId: activeFirestoreDatabaseId,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);

    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }

    return {
      connected: !msg.includes('the client is offline'),
      projectId: firebaseConfig.projectId,
      databaseId: activeFirestoreDatabaseId,
      error: msg,
    };
  }
}

// Run the initial connection probe only in the browser.
// Prevents Node.js tests from automatically contacting Firestore.
if (typeof window !== 'undefined') {
  void testFirestoreConnection();
}

export { firebaseConfig };
