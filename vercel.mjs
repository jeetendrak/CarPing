/** Select the artifact Vercel serves for this deployment. */
export function resolveVercelOutputDirectory(environment = process.env) {
  return environment.VERCEL_ENV === 'preview' &&
    environment.VERCEL_GIT_COMMIT_REF === 'meta-webhook-staging'
    ? 'dist-staging'
    : 'dist';
}

export const config = {
  buildCommand: 'npm run build',
  installCommand: 'npm ci',
  outputDirectory: resolveVercelOutputDirectory(),
  rewrites: [
    {
      source: '/(.*)',
      destination: '/index.html',
    },
  ],
};
