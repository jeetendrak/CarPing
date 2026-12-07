import { cpSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Copy the validated staging artifact into Vercel's statically configured output directory. */
export function prepareVercelOutput(environment = process.env, repositoryRoot = REPOSITORY_ROOT) {
  if (environment.VERCEL !== '1' || environment.VERCEL_ENV !== 'preview') return false;
  if (environment.VERCEL_GIT_COMMIT_REF !== 'meta-webhook-staging') {
    throw new Error('Only the meta-webhook-staging Preview can publish the staging artifact.');
  }

  const stagingOutput = path.join(repositoryRoot, 'dist-staging');
  const productionOutput = path.join(repositoryRoot, 'dist');
  if (!existsSync(path.join(stagingOutput, 'index.html'))) {
    throw new Error('The validated dist-staging/index.html artifact is required for Vercel Preview.');
  }

  rmSync(productionOutput, { recursive: true, force: true });
  cpSync(stagingOutput, productionOutput, { recursive: true });
  return true;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    if (prepareVercelOutput()) {
      process.stdout.write('Prepared dist-staging contents in Vercel dist output.\n');
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Vercel output preparation failed.'}\n`);
    process.exitCode = 1;
  }
}
