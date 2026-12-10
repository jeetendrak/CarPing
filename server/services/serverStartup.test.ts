import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const serverEntry = fileURLToPath(new URL('../../server.ts', import.meta.url));

async function getAvailablePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local test port.');
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => error ? reject(error) : resolveClose())
  );
  return address.port;
}

type StartupObservation =
  | { kind: 'listening'; output: string; child: ChildProcess }
  | { kind: 'exit'; output: string; code: number | null; signal: NodeJS.Signals | null; child: ChildProcess }
  | { kind: 'timeout'; output: string; child: ChildProcess };
type StartupOutcome =
  | { kind: 'listening' }
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null }
  | { kind: 'timeout' };

async function launchServer(pepper: string | undefined): Promise<StartupObservation> {
  const port = await getAvailablePort();
  const env = { ...process.env };
  env.NODE_ENV = 'production';
  env.PORT = String(port);
  env.CARPING_PIN_PEPPER = pepper ?? '';
  env.DOTENV_CONFIG_PATH = resolve(tmpdir(), `carping-no-env-${randomUUID()}`);
  env.FIREBASE_SERVICE_ACCOUNT_KEY = '';
  env.GOOGLE_APPLICATION_CREDENTIALS = '';
  env.GCLOUD_PROJECT = 'demo-carping-pin-startup';
  env.GOOGLE_CLOUD_PROJECT = 'demo-carping-pin-startup';
  for (const key of [
    'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
    'CASHFREE_APP_ID', 'CASHFREE_SECRET_KEY', 'CASHFREE_WEBHOOK_SECRET',
    'EASEBUZZ_KEY', 'EASEBUZZ_SALT', 'EMAIL_SMTP_URL', 'WHATSAPP_API_TOKEN',
    'SMS_PROVIDER_API_KEY', 'MASKED_CALLING_API_KEY', 'GEMINI_API_KEY',
  ]) env[key] = '';

  const child = spawn(process.execPath, ['--import', 'tsx', serverEntry], {
    cwd: repositoryRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  let settled = false;
  let resolveObservation!: (observation: StartupObservation) => void;
  const observed = new Promise<StartupObservation>((resolvePromise) => {
    resolveObservation = resolvePromise;
  });
  const finish = (observation: StartupOutcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    resolveObservation({ ...observation, output, child } as StartupObservation);
  };
  const onOutput = (chunk: Buffer) => {
    output += chunk.toString('utf8');
    if (output.includes('CarPing server listening on')) finish({ kind: 'listening' });
  };
  child.stdout.on('data', onOutput);
  child.stderr.on('data', onOutput);
  child.once('error', (_error) => finish({ kind: 'exit', code: 1, signal: null }));
  child.once('close', (code, signal) => finish({ kind: 'exit', code, signal }));
  const timeout = setTimeout(() => finish({ kind: 'timeout' }), 12_000);
  timeout.unref();
  return observed;
}

async function stopTestServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await Promise.race([
    once(child, 'close').then(() => undefined),
    new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 3_000)),
  ]);
}

test('production server refuses to listen without a valid PIN pepper and starts with valid configuration', {
  timeout: 45_000,
}, async () => {
  const missing = await launchServer(undefined);
  assert.equal(missing.kind, 'exit', missing.output);
  assert.equal(missing.code, 1, missing.output);
  assert.doesNotMatch(missing.output, /server listening on/i);
  assert.match(missing.output, /Failed to start CarPing server/);

  const short = await launchServer('too-short');
  assert.equal(short.kind, 'exit', short.output);
  assert.equal(short.code, 1, short.output);
  assert.doesNotMatch(short.output, /server listening on/i);

  const testOnlyPepper = 'startup-test-only-secret-with-at-least-32-bytes';
  const valid = await launchServer(testOnlyPepper);
  try {
    assert.equal(valid.kind, 'listening', valid.output);
    assert.match(valid.output, /mode: production/);
    assert.doesNotMatch(valid.output, new RegExp(testOnlyPepper));
  } finally {
    await stopTestServer(valid.child);
  }
});
