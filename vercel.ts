import { resolveVercelOutputDirectory } from './scripts/vercel-output-directory.mjs';

export const config = {
  buildCommand: 'npm run build',
  installCommand: 'npm ci',
  outputDirectory: resolveVercelOutputDirectory(process.env),
  rewrites: [
    {
      source: '/(.*)',
      destination: '/index.html',
    },
  ],
};
