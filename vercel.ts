export const config = {
  buildCommand: 'npm run build && node scripts/prepare-vercel-output.mjs',
  installCommand: 'npm ci',
  outputDirectory: 'dist',
  rewrites: [
    {
      source: '/(.*)',
      destination: '/index.html',
    },
  ],
};
