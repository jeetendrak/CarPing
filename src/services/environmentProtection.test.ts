import assert from 'node:assert/strict';
import test from 'node:test';
import productionFirebaseConfig from '../../firebase-applet-config.json';
import stagingFirebaseConfig from '../../firebase-applet-config.staging.json';
import {
  APPROVED_STAGING_API_ORIGIN,
  assertApiClientEnvironment,
  assertFirebaseClientEnvironment,
  classifyDeployment,
  createViteDeploymentDefines,
  initializeProtectedApiClient,
  initializeProtectedFirebase,
  validatePreviewApiOrigin,
  validatePreviewFirebaseConfig,
} from './environmentProtection.ts';

const validPreview = {
  vercelBuild: true,
  vercelEnv: 'preview',
  carpingEnv: 'staging',
  apiBaseUrl: APPROVED_STAGING_API_ORIGIN,
  firebaseConfig: stagingFirebaseConfig,
};

test('Vercel Vite build defines pass Preview classification to protection logic', () => {
  const defines = createViteDeploymentDefines({ VERCEL: '1', VERCEL_ENV: 'preview' });
  const deployment = {
    vercelBuild: JSON.parse(defines.__CARPING_VERCEL_BUILD__) as boolean,
    vercelEnv: JSON.parse(defines.__CARPING_VERCEL_ENV__) as string,
  };
  assert.deepEqual(deployment, { vercelBuild: true, vercelEnv: 'preview' });
  assert.equal(classifyDeployment(deployment), 'preview');
});

test('Vercel Preview accepts the staging API and Firebase configuration', () => {
  assert.equal(assertApiClientEnvironment(validPreview), 'preview');
  assert.equal(assertFirebaseClientEnvironment(validPreview), 'preview');
  assert.doesNotThrow(() => validatePreviewFirebaseConfig(stagingFirebaseConfig));
});

test('Vercel marker without VERCEL_ENV fails closed', () => {
  const defines = createViteDeploymentDefines({ VERCEL: '1' });
  assert.equal(JSON.parse(defines.__CARPING_VERCEL_BUILD__), true);
  assert.equal(JSON.parse(defines.__CARPING_VERCEL_ENV__), '');
  assert.throws(
    () => classifyDeployment({ vercelBuild: true, vercelEnv: '' }),
    /missing or unrecognized VERCEL_ENV/
  );
});

test('Vercel marker with development or unknown VERCEL_ENV fails closed', () => {
  for (const vercelEnv of ['development', 'staging']) {
    const defines = createViteDeploymentDefines({ VERCEL: 'true', VERCEL_ENV: vercelEnv });
    assert.throws(
      () =>
        classifyDeployment({
          vercelBuild: JSON.parse(defines.__CARPING_VERCEL_BUILD__) as boolean,
          vercelEnv: JSON.parse(defines.__CARPING_VERCEL_ENV__) as string,
        }),
      /missing or unrecognized VERCEL_ENV/
    );
  }
});

test('Vercel marker with missing or empty VERCEL_ENV fails closed', () => {
  for (const vercelEnv of [undefined, '']) {
    const defines = createViteDeploymentDefines({ VERCEL: '1', VERCEL_ENV: vercelEnv });
    assert.throws(
      () =>
        classifyDeployment({
          vercelBuild: JSON.parse(defines.__CARPING_VERCEL_BUILD__) as boolean,
          vercelEnv: JSON.parse(defines.__CARPING_VERCEL_ENV__) as string,
        }),
      /missing or unrecognized VERCEL_ENV/
    );
  }
});

test('Vercel Production remains production and accepts production configuration', () => {
  const defines = createViteDeploymentDefines({ VERCEL: '1', VERCEL_ENV: 'production' });
  const deployment = {
    vercelBuild: JSON.parse(defines.__CARPING_VERCEL_BUILD__) as boolean,
    vercelEnv: JSON.parse(defines.__CARPING_VERCEL_ENV__) as string,
  };
  assert.equal(classifyDeployment(deployment), 'production');
  assert.equal(
    assertApiClientEnvironment({
      ...deployment,
      apiBaseUrl: 'https://api.carping.learncraft.in',
    }),
    'production'
  );
  assert.equal(
    assertFirebaseClientEnvironment({
      ...deployment,
      apiBaseUrl: 'https://api.carping.learncraft.in',
      firebaseConfig: productionFirebaseConfig,
    }),
    'production'
  );
});

test('local development without Vercel variables remains local', () => {
  const defines = createViteDeploymentDefines({});
  assert.deepEqual(
    {
      vercelBuild: JSON.parse(defines.__CARPING_VERCEL_BUILD__) as boolean,
      vercelEnv: JSON.parse(defines.__CARPING_VERCEL_ENV__) as string,
    },
    { vercelBuild: false, vercelEnv: '' }
  );
  assert.equal(classifyDeployment({ vercelBuild: false, vercelEnv: '' }), 'local');
});

test('ordinary unit tests without Vercel variables remain local', () => {
  assert.equal(classifyDeployment({ vercelBuild: false }), 'local');
  assert.doesNotThrow(() =>
    assertApiClientEnvironment({
      vercelBuild: false,
      apiBaseUrl: undefined,
      carpingEnv: undefined,
    })
  );
});

test('Preview requires the explicit staging selector', () => {
  assert.throws(
    () => assertApiClientEnvironment({ ...validPreview, carpingEnv: undefined }),
    /VITE_CARPING_ENV=staging/
  );
});

test('Preview rejects production and missing API configuration', () => {
  assert.throws(
    () =>
      assertApiClientEnvironment({
        ...validPreview,
        apiBaseUrl: 'https://api.carping.learncraft.in',
      }),
    /VITE_API_BASE_URL=https:\/\/carping-api-staging\.onrender\.com/
  );
  assert.throws(
    () => assertApiClientEnvironment({ ...validPreview, apiBaseUrl: undefined }),
    /VITE_API_BASE_URL=https:\/\/carping-api-staging\.onrender\.com/
  );
});

test('API origin accepts canonical host casing and one trailing slash', () => {
  assert.doesNotThrow(() => validatePreviewApiOrigin(APPROVED_STAGING_API_ORIGIN));
  assert.doesNotThrow(() =>
    validatePreviewApiOrigin('https://CARPING-API-STAGING.ONRENDER.COM/')
  );
});

test('API origin rejects paths, credentials, query, fragments, and alternate hosts', () => {
  for (const value of [
    'https://api.carping.learncraft.in',
    `${APPROVED_STAGING_API_ORIGIN}/api`,
    `${APPROVED_STAGING_API_ORIGIN}//`,
    'https://user@carping-api-staging.onrender.com',
    'https://carping-api-staging.onrender.com.evil.example',
    `${APPROVED_STAGING_API_ORIGIN}?target=production`,
    `${APPROVED_STAGING_API_ORIGIN}#production`,
    'not a URL',
    '',
  ]) {
    assert.throws(() => validatePreviewApiOrigin(value), /VITE_API_BASE_URL/);
  }
});

test('Preview Firebase config accepts the actual staging client config', () => {
  assert.doesNotThrow(() => validatePreviewFirebaseConfig(stagingFirebaseConfig));
});

test('Preview Firebase config rejects missing API key, auth domain, and app ID', () => {
  for (const field of ['apiKey', 'authDomain', 'appId'] as const) {
    const config = { ...stagingFirebaseConfig, [field]: undefined };
    assert.throws(() => validatePreviewFirebaseConfig(config), new RegExp(field));
  }
});

test('Preview Firebase config rejects production and empty project IDs', () => {
  assert.throws(
    () => validatePreviewFirebaseConfig(productionFirebaseConfig),
    /Firebase project carping-staging/
  );
  assert.throws(
    () => validatePreviewFirebaseConfig({ ...stagingFirebaseConfig, projectId: '' }),
    /Firebase project carping-staging/
  );
});

test('Preview Firebase config rejects malformed objects and malformed auth domains', () => {
  assert.throws(() => validatePreviewFirebaseConfig(null), /configuration is invalid/);
  assert.throws(
    () => validatePreviewFirebaseConfig({ ...stagingFirebaseConfig, apiKey: {} }),
    /non-empty apiKey/
  );
  assert.throws(
    () => validatePreviewFirebaseConfig({ ...stagingFirebaseConfig, authDomain: 'https://bad/path' }),
    /authDomain is malformed/
  );
});

test('API and Firebase initializers enforce Preview protection before initialization', () => {
  let apiInitializationRan = false;
  assert.throws(
    () =>
      initializeProtectedApiClient(
        { ...validPreview, vercelEnv: '' },
        () => {
          apiInitializationRan = true;
        }
      ),
    /missing or unrecognized VERCEL_ENV/
  );
  assert.equal(apiInitializationRan, false);

  let firebaseInitializationRan = false;
  assert.throws(
    () =>
      initializeProtectedFirebase(
        { ...validPreview, firebaseConfig: productionFirebaseConfig },
        () => {
          firebaseInitializationRan = true;
        }
      ),
    /Firebase project carping-staging/
  );
  assert.equal(firebaseInitializationRan, false);
});

test('API and Firebase initializers share the same Preview classification', () => {
  assert.throws(
    () => assertApiClientEnvironment({ ...validPreview, vercelEnv: 'unknown' }),
    /missing or unrecognized VERCEL_ENV/
  );
  assert.throws(
    () => assertFirebaseClientEnvironment({ ...validPreview, vercelEnv: 'unknown' }),
    /missing or unrecognized VERCEL_ENV/
  );
});
