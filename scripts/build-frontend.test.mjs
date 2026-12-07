import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareVercelOutput } from './prepare-vercel-output.mjs';
import {
  prepareStaticArtifact,
  resolveFrontendBuildMode,
  resolveFrontendOutputDirectory,
  validateStagingApiOrigin,
} from './build-frontend.mjs';

const stagingEnvironment = {
  VITE_CARPING_ENV: 'staging',
  VITE_API_BASE_URL: 'https://api.example.test',
};

test('Vercel outputDirectory is a static dist literal with the existing build and SPA rewrite', () => {
  const config = readFileSync(new URL('../vercel.ts', import.meta.url), 'utf8');
  assert.match(config, /outputDirectory:\s*'dist'/);
  assert.doesNotMatch(config, /outputDirectory:\s*[^'"\n]*\(/);
  assert.match(config, /installCommand:\s*'npm ci'/);
  assert.match(config, /buildCommand:\s*'npm run build && node scripts\/prepare-vercel-output\.mjs'/);
  assert.match(config, /destination:\s*'\/index\.html'/);
});

test('production build remains the default and keeps production selection explicit when provided', () => {
  assert.equal(resolveFrontendBuildMode(undefined, {}), 'production');
  assert.equal(resolveFrontendBuildMode(undefined, { VITE_CARPING_ENV: 'production' }), 'production');
});

test('validated modes select separate frontend output directories', () => {
  const root = path.join(os.tmpdir(), 'carping-output-selection');
  assert.equal(resolveFrontendOutputDirectory('production', root), path.join(root, 'dist'));
  assert.equal(resolveFrontendOutputDirectory('staging', root), path.join(root, 'dist-staging'));
  assert.throws(() => resolveFrontendOutputDirectory('preview', root), /mode must be production or staging/);
});

test('staging build requires staging selector and a valid nonproduction HTTPS origin', () => {
  assert.equal(resolveFrontendBuildMode(undefined, stagingEnvironment), 'staging');
  assert.equal(validateStagingApiOrigin(stagingEnvironment.VITE_API_BASE_URL), 'https://api.example.test');
  assert.throws(() => resolveFrontendBuildMode('staging', {}), /VITE_CARPING_ENV=staging/);
  assert.throws(() => resolveFrontendBuildMode('staging', { VITE_CARPING_ENV: 'staging' }), /VITE_API_BASE_URL/);
  assert.throws(() => validateStagingApiOrigin('https://api.carping.learncraft.in'), /nonproduction/);
  assert.throws(() => validateStagingApiOrigin('http://api.example.test'), /HTTPS origin/);
  assert.throws(() => validateStagingApiOrigin('https://api.example.test/api'), /HTTPS origin/);
});

test('Vercel Preview must use staging variables on the staging branch', () => {
  assert.equal(resolveFrontendBuildMode(undefined, {
    ...stagingEnvironment,
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'meta-webhook-staging',
  }), 'staging');
  assert.throws(() => resolveFrontendBuildMode(undefined, {
    VERCEL_ENV: 'preview',
  }), /explicitly select the staging environment/);
  assert.throws(() => resolveFrontendBuildMode(undefined, {
    ...stagingEnvironment,
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'another-branch',
  }), /limited to the meta-webhook-staging branch/);
  assert.throws(() => resolveFrontendBuildMode(undefined, {
    ...stagingEnvironment,
    VERCEL_ENV: 'production',
  }), /cannot run as a Vercel production deployment/);
});

test('Vercel Production keeps its production artifact in dist', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-vercel-production-'));
  try {
    const production = path.join(tempRoot, 'dist');
    const staging = path.join(tempRoot, 'dist-staging');
    mkdirSync(production, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(production, 'index.html'), 'production artifact');
    writeFileSync(path.join(staging, 'index.html'), 'staging artifact');

    assert.equal(prepareVercelOutput({ VERCEL: '1', VERCEL_ENV: 'production' }, tempRoot), false);
    assert.equal(readFileSync(path.join(production, 'index.html'), 'utf8'), 'production artifact');
    assert.equal(readFileSync(path.join(staging, 'index.html'), 'utf8'), 'staging artifact');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Vercel staging Preview copies only the completed staging artifact into dist', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-vercel-preview-'));
  try {
    const production = path.join(tempRoot, 'dist');
    const staging = path.join(tempRoot, 'dist-staging');
    mkdirSync(production, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(production, 'index.html'), 'old production artifact');
    writeFileSync(path.join(production, 'production-only.txt'), 'must not leak to Preview');
    writeFileSync(path.join(staging, 'index.html'), 'staging artifact');
    writeFileSync(path.join(staging, 'staging-only.txt'), 'staging content');

    assert.equal(prepareVercelOutput({
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'meta-webhook-staging',
    }, tempRoot), true);
    assert.equal(readFileSync(path.join(production, 'index.html'), 'utf8'), 'staging artifact');
    assert.equal(existsSync(path.join(production, 'staging-only.txt')), true);
    assert.equal(existsSync(path.join(production, 'production-only.txt')), false);
    assert.equal(readFileSync(path.join(staging, 'index.html'), 'utf8'), 'staging artifact');
    assert.equal(existsSync(path.join(staging, 'staging-only.txt')), true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('local staging builds never copy into or replace production dist', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-local-staging-'));
  try {
    const production = path.join(tempRoot, 'dist');
    const staging = path.join(tempRoot, 'dist-staging');
    mkdirSync(production, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(production, 'index.html'), 'local production artifact');
    writeFileSync(path.join(staging, 'index.html'), 'local staging artifact');

    assert.equal(prepareVercelOutput({ VITE_CARPING_ENV: 'staging' }, tempRoot), false);
    assert.equal(readFileSync(path.join(production, 'index.html'), 'utf8'), 'local production artifact');
    assert.equal(readFileSync(path.join(staging, 'index.html'), 'utf8'), 'local staging artifact');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('static artifact preparation removes workspace attachments but preserves application assets', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-artifact-'));
  try {
    const output = path.join(tempRoot, 'dist');
    const assets = path.join(output, 'assets');
    mkdirSync(path.join(assets, 'aistudio'), { recursive: true });
    writeFileSync(path.join(output, 'index.html'), '<!doctype html>');
    writeFileSync(path.join(assets, 'app.js'), 'window.app = true;');
    writeFileSync(path.join(assets, 'aistudio', 'attachment.png'), 'private workspace attachment');

    const result = prepareStaticArtifact(output);
    assert.equal(result.removedWorkspaceAttachments, true);
    assert.equal(existsSync(path.join(assets, 'aistudio')), false);
    assert.equal(prepareStaticArtifact(output).removedWorkspaceAttachments, false);
    assert.equal(existsSync(path.join(assets, 'app.js')), true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('successful artifact preparation is bidirectionally isolated and each artifact requires its own index', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-artifact-isolation-'));
  try {
    const production = path.join(tempRoot, 'dist');
    const staging = path.join(tempRoot, 'dist-staging');
    const productionAssets = path.join(production, 'assets');
    const stagingAssets = path.join(staging, 'assets');
    mkdirSync(path.join(staging, 'assets', 'aistudio'), { recursive: true });
    mkdirSync(path.join(productionAssets, 'aistudio'), { recursive: true });
    writeFileSync(path.join(production, 'index.html'), 'production stays byte for byte');
    writeFileSync(path.join(productionAssets, 'app.js'), 'window.production = true;');
    writeFileSync(path.join(productionAssets, 'aistudio', 'attachment.png'), 'production workspace attachment');
    writeFileSync(path.join(staging, 'index.html'), '<!doctype html>');
    writeFileSync(path.join(stagingAssets, 'app.js'), 'window.staging = true;');
    writeFileSync(path.join(stagingAssets, 'aistudio', 'attachment.png'), 'staging workspace attachment');
    const snapshot = (directory) => [
      readFileSync(path.join(directory, 'index.html')),
      readFileSync(path.join(directory, 'assets', 'app.js')),
      readFileSync(path.join(directory, 'assets', 'aistudio', 'attachment.png')),
    ];
    const productionBeforeStagingPreparation = snapshot(production);

    assert.equal(prepareStaticArtifact(staging).removedWorkspaceAttachments, true);
    assert.equal(existsSync(path.join(staging, 'assets', 'aistudio')), false);
    assert.deepEqual(snapshot(production), productionBeforeStagingPreparation);

    mkdirSync(path.join(stagingAssets, 'aistudio'));
    writeFileSync(path.join(stagingAssets, 'aistudio', 'attachment.png'), 'staging remains untouched');
    const stagingBeforeProductionPreparation = snapshot(staging);
    assert.equal(prepareStaticArtifact(production).removedWorkspaceAttachments, true);
    assert.equal(existsSync(path.join(production, 'assets', 'aistudio')), false);
    assert.deepEqual(snapshot(staging), stagingBeforeProductionPreparation);

    rmSync(path.join(staging, 'index.html'));
    assert.throws(() => prepareStaticArtifact(staging), /dist-staging\/index\.html/);
    rmSync(path.join(production, 'index.html'));
    assert.throws(() => prepareStaticArtifact(production), /dist\/index\.html/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('static artifact validation rejects server-only names and credential markers', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'carping-artifact-check-'));
  try {
    const output = path.join(tempRoot, 'dist');
    mkdirSync(output, { recursive: true });
    writeFileSync(path.join(output, 'index.html'), '<!doctype html>');
    writeFileSync(path.join(output, '.env.production'), '');
    assert.throws(() => prepareStaticArtifact(output), /private or server-only/);

    rmSync(path.join(output, '.env.production'));
    writeFileSync(path.join(output, 'index.html'), 'BEGIN PRIVATE KEY');
    assert.throws(() => prepareStaticArtifact(output), /credential marker/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
