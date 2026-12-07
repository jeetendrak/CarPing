import { apiFetch, isJsonResponse } from './apiClient.ts';
import { registerCarPingServiceWorker } from './serviceWorkerRegistration.ts';

export type VisitorPushErrorCode =
  | 'unsupported'
  | 'denied'
  | 'unavailable'
  | 'incompatible_subscription';

export class VisitorPushClientError extends Error {
  constructor(readonly code: VisitorPushErrorCode) {
    super(code);
    this.name = 'VisitorPushClientError';
  }
}

export interface VisitorPushSubscriptionLike {
  endpoint: string;
  toJSON(): PushSubscriptionJSON;
  unsubscribe?(): Promise<boolean>;
  options?: PushSubscriptionOptions;
}

export interface VisitorPushClientDependencies {
  supported(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  getConfiguration(): Promise<{ enabled: boolean; publicKey?: string }>;
  getSubscription(): Promise<VisitorPushSubscriptionLike | null>;
  getBindingStatus(
    secureToken: string,
    subscription: VisitorPushSubscriptionLike,
  ): Promise<boolean>;
  createSubscription(
    applicationServerKey: Uint8Array<ArrayBuffer>,
  ): Promise<VisitorPushSubscriptionLike>;
  isCompatibleSubscription(
    subscription: VisitorPushSubscriptionLike,
    applicationServerKey: Uint8Array<ArrayBuffer>,
  ): boolean;
  register(secureToken: string, subscription: VisitorPushSubscriptionLike): Promise<void>;
  revokeBinding(
    secureToken: string,
    subscription: VisitorPushSubscriptionLike,
  ): Promise<void>;
  revokeDevice(
    secureToken: string,
    subscription: VisitorPushSubscriptionLike,
  ): Promise<void>;
}

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new VisitorPushClientError('unavailable');
  }
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
    const decoded = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
    for (let index = 0; index < decoded.length; index += 1) {
      bytes[index] = decoded.charCodeAt(index);
    }
    if (!bytes.length) throw new Error('empty key');
    return bytes;
  } catch {
    throw new VisitorPushClientError('unavailable');
  }
}

function timeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new VisitorPushClientError('unavailable')), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        reject(new VisitorPushClientError('unavailable'));
      },
    );
  });
}

function isVisitorPushSupported(): boolean {
  return typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    window.isSecureContext &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;
}

export function isVisitorPushAvailable(): boolean {
  return isVisitorPushSupported();
}

async function getCarPingPushManager(): Promise<PushManager> {
  if (!isVisitorPushSupported()) throw new VisitorPushClientError('unsupported');
  const registered = await registerCarPingServiceWorker();
  if (!registered) throw new VisitorPushClientError('unavailable');
  const registration = await timeout(navigator.serviceWorker.ready, 8000);
  const activeScript = registration.active?.scriptURL || '';
  try {
    const script = new URL(activeScript);
    if (
      script.origin !== window.location.origin ||
      script.pathname !== '/service-worker.js'
    ) throw new Error('unexpected worker');
  } catch {
    throw new VisitorPushClientError('unavailable');
  }
  return registration.pushManager;
}

async function getPublicConfiguration(): Promise<{ enabled: boolean; publicKey?: string }> {
  try {
    const response = await timeout(apiFetch('/visitor-push/config', {
      signal: AbortSignal.timeout(8000),
    }), 9000);
    if (!response.ok || !isJsonResponse(response)) {
      throw new VisitorPushClientError('unavailable');
    }
    const data = await response.json() as { enabled?: unknown; publicKey?: unknown };
    return {
      enabled: data.enabled === true && typeof data.publicKey === 'string',
      ...(typeof data.publicKey === 'string' ? { publicKey: data.publicKey } : {}),
    };
  } catch {
    throw new VisitorPushClientError('unavailable');
  }
}

async function sendVisitorPushRequest(
  secureToken: string,
  subscription: VisitorPushSubscriptionLike,
  method: 'POST' | 'DELETE',
  pathSuffix = '',
): Promise<void> {
  try {
    const response = await timeout(apiFetch(
      '/visitor-push/subscription' + pathSuffix,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-CarPing-Visitor-Capability': secureToken,
        },
        body: JSON.stringify(method === 'POST'
          ? { consent: true, subscription: subscription.toJSON() }
          : { endpoint: subscription.endpoint }),
        signal: AbortSignal.timeout(8000),
      },
    ), 9000);
    if (!response.ok || !isJsonResponse(response)) {
      throw new VisitorPushClientError('unavailable');
    }
  } catch {
    throw new VisitorPushClientError('unavailable');
  }
}

async function getServerBindingStatus(
  secureToken: string,
  subscription: VisitorPushSubscriptionLike,
): Promise<boolean> {
  try {
    const response = await timeout(apiFetch('/visitor-push/subscription/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CarPing-Visitor-Capability': secureToken,
      },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
      signal: AbortSignal.timeout(8000),
    }), 9000);
    if (!response.ok || !isJsonResponse(response)) {
      throw new VisitorPushClientError('unavailable');
    }
    const data = await response.json() as { active?: unknown };
    if (typeof data.active !== 'boolean') throw new VisitorPushClientError('unavailable');
    return data.active;
  } catch {
    throw new VisitorPushClientError('unavailable');
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

const browserDependencies: VisitorPushClientDependencies = {
  supported: isVisitorPushSupported,
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  getConfiguration: getPublicConfiguration,
  async getSubscription() {
    const pushManager = await getCarPingPushManager();
    return pushManager.getSubscription();
  },
  async createSubscription(applicationServerKey) {
    const pushManager = await getCarPingPushManager();
    return pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  },
  getBindingStatus: getServerBindingStatus,
  isCompatibleSubscription(subscription, applicationServerKey) {
    const existingKey = subscription.options?.applicationServerKey;
    if (!existingKey) return false;
    return bytesEqual(new Uint8Array(existingKey), applicationServerKey);
  },
  register: (secureToken, subscription) =>
    sendVisitorPushRequest(secureToken, subscription, 'POST'),
  revokeBinding: (secureToken, subscription) =>
    sendVisitorPushRequest(secureToken, subscription, 'DELETE'),
  revokeDevice: (secureToken, subscription) =>
    sendVisitorPushRequest(secureToken, subscription, 'DELETE', '/device'),
};

export function createVisitorPushClient(
  dependencies: VisitorPushClientDependencies = browserDependencies,
) {
  return {
    async enable(secureToken: string): Promise<VisitorPushSubscriptionLike> {
      if (!dependencies.supported()) throw new VisitorPushClientError('unsupported');
      const configuration = await dependencies.getConfiguration();
      if (!configuration.enabled || !configuration.publicKey) {
        throw new VisitorPushClientError('unavailable');
      }
      const applicationServerKey = urlBase64ToUint8Array(configuration.publicKey);
      let permission = dependencies.permission();
      if (permission === 'denied') throw new VisitorPushClientError('denied');
      if (permission !== 'granted') {
        permission = await dependencies.requestPermission();
      }
      if (permission !== 'granted') throw new VisitorPushClientError('denied');

      const existing = await dependencies.getSubscription();
      let subscription = existing;
      if (existing && !dependencies.isCompatibleSubscription(existing, applicationServerKey)) {
        throw new VisitorPushClientError('incompatible_subscription');
      }
      if (existing && await dependencies.getBindingStatus(secureToken, existing)) {
        return existing;
      }
      if (!subscription) {
        subscription = await dependencies.createSubscription(applicationServerKey);
      }
      await dependencies.register(secureToken, subscription);
      return subscription;
    },
    async disableConversation(
      secureToken: string,
      subscription: VisitorPushSubscriptionLike,
    ): Promise<void> {
      await dependencies.revokeBinding(secureToken, subscription);
    },
    async disableDevice(
      secureToken: string,
      subscription: VisitorPushSubscriptionLike,
    ): Promise<void> {
      await dependencies.revokeDevice(secureToken, subscription);
      await subscription.unsubscribe?.();
    },
  };
}

const visitorPushClient = createVisitorPushClient();

/** Call only from an explicit visitor action; it is never invoked during page initialization. */
export function enableVisitorPush(secureToken: string): Promise<VisitorPushSubscriptionLike> {
  return visitorPushClient.enable(secureToken);
}

export function disableVisitorConversationPush(
  secureToken: string,
  subscription: VisitorPushSubscriptionLike,
): Promise<void> {
  return visitorPushClient.disableConversation(secureToken, subscription);
}

export function disableVisitorDevicePush(
  secureToken: string,
  subscription: VisitorPushSubscriptionLike,
): Promise<void> {
  return visitorPushClient.disableDevice(secureToken, subscription);
}

export async function getExistingVisitorPushSubscription():
Promise<VisitorPushSubscriptionLike | null> {
  if (!isVisitorPushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration || !registration.active?.scriptURL) return null;
    const script = new URL(registration.active.scriptURL);
    if (script.origin !== window.location.origin || script.pathname !== '/service-worker.js') {
      return null;
    }
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function getVisitorPushConfiguration():
Promise<{ enabled: boolean; publicKey?: string }> {
  return getPublicConfiguration();
}

export async function getVisitorPushBindingStatus(
  secureToken: string,
  subscription: VisitorPushSubscriptionLike,
): Promise<boolean> {
  return getServerBindingStatus(secureToken, subscription);
}
