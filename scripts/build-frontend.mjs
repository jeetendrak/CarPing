import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCTION_HOSTS = new Set([
  'api.carping.learncraft.in',
  'carping.learncraft.in',
  'www.carping.learncraft.in',
]);
const DEPLOYABLE_TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.svg', '.txt', '.xml']);
const PRIVATE_FILE_NAME = /^(?:\.env(?:\..*)?|server\.ts)$|service[-_.]?account|\.(?:pem|key)$/i;
const PRIVATE_CONTENT_MARKER = /BEGIN PRIVATE KEY|"private_key"|CARPING_PIN_PEPPER|RAZORPAY_KEY_SECRET|CASHFREE_SECRET_KEY|EASEBUZZ_SALT/;

export function validateStagingApiOrigin(rawValue) {
  if (typeof rawValue !== 'string' || rawValue.trim() !== rawValue || !rawValue) {
    throw new Error('Staging builds require VITE_API_BASE_URL as an HTTPS origin.');
  }

  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    throw new Error('Staging builds require VITE_API_BASE_URL as an HTTPS origin.');
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== rawValue ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    PRODUCTION_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    throw new Error('Staging VITE_API_BASE_URL must be a nonproduction HTTPS origin.');
  }
  return parsed.origin;
}

export function resolveFrontendBuildMode(requestedMode, environment = process.env) {
  if (requestedMode && !['production', 'staging'].includes(requestedMode)) {
    throw new Error('Frontend build mode must be production or staging.');
  }

  const configuredEnvironment = environment.VITE_CARPING_ENV;
  if (configuredEnvironment && !['production', 'staging'].includes(configuredEnvironment)) {
    throw new Error('VITE_CARPING_ENV must be production or staging.');
  }

  const mode = requestedMode || (configuredEnvironment === 'staging' ? 'staging' : 'production');
  if (configuredEnvironment && configuredEnvironment !== mode) {
    throw new Error('VITE_CARPING_ENV must match the selected frontend build mode.');
  }

  if (mode === 'staging') {
    if (configuredEnvironment !== 'staging') {
      throw new Error('Staging builds require VITE_CARPING_ENV=staging.');
    }
    if (environment.VERCEL_ENV === 'production') {
      throw new Error('A staging frontend build cannot run as a Vercel production deployment.');
    }
    if (
      environment.VERCEL_ENV === 'preview' &&
      environment.VERCEL_GIT_COMMIT_REF !== 'meta-webhook-staging'
    ) {
      throw new Error('Staging Vercel previews are limited to the meta-webhook-staging branch.');
    }
    validateStagingApiOrigin(environment.VITE_API_BASE_URL);
  }

  if (mode === 'production' && environment.VERCEL_ENV === 'preview') {
    throw new Error('Vercel Preview builds must explicitly select the staging environment.');
  }

  return mode;
}

export function resolveFrontendOutputDirectory(mode, repositoryRoot = REPOSITORY_ROOT) {
  if (!['production', 'staging'].includes(mode)) {
    throw new Error('Frontend build mode must be production or staging.');
  }
  return path.join(repositoryRoot, mode === 'staging' ? 'dist-staging' : 'dist');
}

function walkFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(entryPath) : [entryPath];
  });
}

export function prepareStaticArtifact(outputDirectory) {
  const resolvedOutput = path.resolve(outputDirectory);
  const blockedAttachments = path.join(resolvedOutput, 'assets', 'aistudio');
  const removedWorkspaceAttachments = existsSync(blockedAttachments);
  if (removedWorkspaceAttachments) rmSync(blockedAttachments, { recursive: true, force: true });

  if (!existsSync(path.join(resolvedOutput, 'index.html'))) {
    throw new Error(`Frontend build did not produce ${path.basename(resolvedOutput)}/index.html.`);
  }
  if (existsSync(blockedAttachments)) {
    throw new Error('Workspace attachment assets remain in the deployable frontend artifact.');
  }

  for (const filePath of walkFiles(resolvedOutput)) {
    const basename = path.basename(filePath);
    if (PRIVATE_FILE_NAME.test(basename)) {
      throw new Error('A private or server-only file was found in the frontend artifact.');
    }
    if (DEPLOYABLE_TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
      const contents = readFileSync(filePath, 'utf8');
      if (PRIVATE_CONTENT_MARKER.test(contents)) {
        throw new Error('A server-only credential marker was found in the frontend artifact.');
      }
    }
    if (!statSync(filePath).isFile()) {
      throw new Error('Unexpected non-file entry was found in the frontend artifact.');
    }
  }

  return { removedWorkspaceAttachments };
}

function main() {
  const requestedMode = process.argv[2];
  const mode = resolveFrontendBuildMode(requestedMode, process.env);
  const outputDirectory = resolveFrontendOutputDirectory(mode);
  const viteCli = path.join(REPOSITORY_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(viteCli)) throw new Error('Vite is not installed. Run npm ci before building.');

  const build = spawnSync(process.execPath, [viteCli, 'build', '--mode', mode, '--outDir', outputDirectory], {
    cwd: REPOSITORY_ROOT,
    env: process.env,
    stdio: 'inherit',
  });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);

  const result = prepareStaticArtifact(outputDirectory);
  if (result.removedWorkspaceAttachments) {
    process.stdout.write('Removed unreferenced workspace attachments from the frontend artifact.\n');
  }
  process.stdout.write(`Verified ${mode} frontend artifact in ${path.basename(outputDirectory)}.\n`);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Frontend build failed.'}\n`);
    process.exitCode = 1;
  }
}
