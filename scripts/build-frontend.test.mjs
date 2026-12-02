import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  prepareStaticArtifact,
  resolveFrontendBuildMode,
  validateStagingApiOrigin,
} from './build-frontend.mjs';

const stagingEnvironment = {
  VITE_CARPING_ENV: 'staging',
  VITE_API_BASE_URL: 'https://api.example.test',
};

test('production build remains the default and keeps production selection explicit when provided', () => {
  assert.equal(resolveFrontendBuildMode(undefined, {}), 'production');
  assert.equal(resolveFrontendBuildMode(undefined, { VITE_CARPING_ENV: 'production' }), 'production');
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
