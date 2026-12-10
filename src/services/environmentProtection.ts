export const APPROVED_STAGING_API_ORIGIN =
  'https://carping-api-staging.onrender.com';
export const STAGING_FIREBASE_PROJECT_ID = 'carping-staging';

export type DeploymentClassification = 'preview' | 'production' | 'local';

export interface VercelBuildEnvironment {
  VERCEL?: string;
  VERCEL_ENV?: string;
}

export interface FirebaseClientConfig {
  apiKey?: unknown;
  authDomain?: unknown;
  projectId?: unknown;
  appId?: unknown;
  [key: string]: unknown;
}

export interface DeploymentClassificationInput {
  vercelBuild: boolean;
  vercelEnv?: string;
}

export interface PreviewEnvironmentInput extends DeploymentClassificationInput {
  carpingEnv?: string;
  apiBaseUrl?: string;
}

/**
 * Produces the only Vite defines used for deployment classification.
 * VERCEL_ENV itself is a Vercel system marker; VERCEL=1 still marks a build
 * when that more specific environment name is unavailable.
 */
export function createViteDeploymentDefines(env: VercelBuildEnvironment): {
  __CARPING_VERCEL_BUILD__: string;
  __CARPING_VERCEL_ENV__: string;
} {
  const vercelFlag = env.VERCEL?.trim().toLowerCase();
  const hasVercelMarker =
    vercelFlag === '1' || vercelFlag === 'true' || Boolean(env.VERCEL_ENV?.trim());

  return {
    __CARPING_VERCEL_BUILD__: JSON.stringify(hasVercelMarker),
    __CARPING_VERCEL_ENV__: JSON.stringify(env.VERCEL_ENV?.trim() || ''),
  };
}

export function classifyDeployment(
  input: DeploymentClassificationInput
): DeploymentClassification {
  if (!input.vercelBuild) return 'local';

  const vercelEnv = input.vercelEnv?.trim().toLowerCase();
  if (vercelEnv === 'preview') return 'preview';
  if (vercelEnv === 'production') return 'production';

  throw new Error(
    '[CarPing Security] Vercel build has a missing or unrecognized VERCEL_ENV. ' +
      'Set it to preview or production; configuration is blocked.'
  );
}

function requireStagingMarker(input: PreviewEnvironmentInput): void {
  if (input.carpingEnv?.trim().toLowerCase() !== 'staging') {
    throw new Error(
      '[CarPing Security] Vercel Preview builds require VITE_CARPING_ENV=staging.'
    );
  }
}

export function validatePreviewApiOrigin(apiBaseUrl: string | undefined): void {
  if (!apiBaseUrl?.trim()) {
    throw new Error(
      `[CarPing Security] Vercel Preview builds require VITE_API_BASE_URL=${APPROVED_STAGING_API_ORIGIN}.`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(apiBaseUrl.trim());
  } catch {
    throw new Error(
      `[CarPing Security] Vercel Preview builds require VITE_API_BASE_URL=${APPROVED_STAGING_API_ORIGIN}.`
    );
  }

  if (
    parsed.origin !== APPROVED_STAGING_API_ORIGIN ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    (parsed.pathname !== '' && parsed.pathname !== '/') ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error(
      `[CarPing Security] Vercel Preview builds require VITE_API_BASE_URL=${APPROVED_STAGING_API_ORIGIN}.`
    );
  }
}

export function validatePreviewFirebaseConfig(
  firebaseConfig: FirebaseClientConfig | null | undefined
): void {
  if (!firebaseConfig || typeof firebaseConfig !== 'object') {
    throw new Error('[CarPing Security] Vercel Preview Firebase configuration is invalid.');
  }

  if (firebaseConfig.projectId !== STAGING_FIREBASE_PROJECT_ID) {
    throw new Error(
      `[CarPing Security] Vercel Preview builds require Firebase project ${STAGING_FIREBASE_PROJECT_ID}.`
    );
  }

  for (const field of ['apiKey', 'authDomain', 'projectId', 'appId'] as const) {
    const value = firebaseConfig[field];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(
        `[CarPing Security] Vercel Preview Firebase configuration requires a non-empty ${field}.`
      );
    }
  }

  const authDomain = firebaseConfig.authDomain as string;
  if (
    authDomain.includes('://') ||
    authDomain.includes('/') ||
    authDomain.includes('@') ||
    authDomain.includes(' ') ||
    !authDomain.includes('.')
  ) {
    throw new Error('[CarPing Security] Vercel Preview Firebase authDomain is malformed.');
  }
}

/** API entry point: classify first, then enforce Preview staging selection and API. */
export function assertApiClientEnvironment(input: PreviewEnvironmentInput): DeploymentClassification {
  const classification = classifyDeployment(input);
  if (classification === 'preview') {
    requireStagingMarker(input);
    validatePreviewApiOrigin(input.apiBaseUrl);
  }
  return classification;
}

/** Firebase entry point: apply the same classification and also enforce API/Firebase pairing. */
export function assertFirebaseClientEnvironment(
  input: PreviewEnvironmentInput & { firebaseConfig: FirebaseClientConfig }
): DeploymentClassification {
  const classification = classifyDeployment(input);
  if (classification === 'preview') {
    requireStagingMarker(input);
    validatePreviewApiOrigin(input.apiBaseUrl);
    validatePreviewFirebaseConfig(input.firebaseConfig);
  }
  return classification;
}

/** Runs module initialization only after API classification and validation succeed. */
export function initializeProtectedApiClient<T>(
  input: PreviewEnvironmentInput,
  initialize: (classification: DeploymentClassification) => T
): T {
  return initialize(assertApiClientEnvironment(input));
}

/** Runs Firebase initializeApp only after both staging targets are validated. */
export function initializeProtectedFirebase<T>(
  input: PreviewEnvironmentInput & { firebaseConfig: FirebaseClientConfig },
  initialize: (firebaseConfig: FirebaseClientConfig) => T
): T {
  assertFirebaseClientEnvironment(input);
  return initialize(input.firebaseConfig);
}
