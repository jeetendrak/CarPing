export type CarPingEnvironment = 'development' | 'production' | 'staging';

/** Deployed backends must declare their project boundary; no implicit production default. */
export function resolveCarPingEnvironment(value: string | undefined): CarPingEnvironment {
  const normalized = value?.trim().toLowerCase();
  if (normalized !== 'development' && normalized !== 'production' && normalized !== 'staging') {
    throw new Error('[CarPing Security] CARPING_ENV must be explicitly set to development, staging or production.');
  }
  return normalized;
}
