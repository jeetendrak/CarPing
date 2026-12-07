const SERVICE_WORKER_PATH = '/service-worker.js';
const ROOT_SCOPE_PATH = '/';

function registrationHasCarPingWorker(registration: ServiceWorkerRegistration): boolean {
  return [registration.active, registration.waiting, registration.installing].some((worker) => {
    if (!worker) return false;
    try {
      const script = new URL(worker.scriptURL);
      return script.origin === window.location.origin && script.pathname === SERVICE_WORKER_PATH;
    } catch {
      return false;
    }
  });
}

/**
 * Register the static root-scope worker without blocking application startup.
 * A different root worker is left untouched rather than replaced.
 */
export async function registerCarPingServiceWorker(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return false;

  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const rootRegistration = registrations.find((registration) => {
      try {
        const scope = new URL(registration.scope);
        return scope.origin === window.location.origin && scope.pathname === ROOT_SCOPE_PATH;
      } catch {
        return false;
      }
    });

    if (rootRegistration) return registrationHasCarPingWorker(rootRegistration);
    await navigator.serviceWorker.register(SERVICE_WORKER_PATH, { scope: ROOT_SCOPE_PATH });
    return true;
  } catch {
    // Progressive enhancement only: keep the existing app usable without a worker.
    return false;
  }
}