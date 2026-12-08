/** Generate a cryptographically random idempotency key. */
export function createMessageIdempotencyKey(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure message retry keys are unavailable in this browser.');
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Secure message retry state is unavailable in this browser.');
  }
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function getSessionStorage(storage?: Storage): Storage {
  let target: Storage | undefined;
  try {
    target = storage ?? globalThis.sessionStorage;
  } catch {
    throw new Error('Secure message retry state is unavailable in this browser.');
  }
  if (!target) throw new Error('Secure message retry state is unavailable in this browser.');
  return target;
}

function isStoredRetry(value: unknown): value is { fingerprint: string; key: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return 'fingerprint' in value &&
    typeof value.fingerprint === 'string' &&
    'key' in value &&
    typeof value.key === 'string' &&
    /^[a-f0-9]{64}$/.test(value.key);
}

async function storageKeyFor(scope: string): Promise<string> {
  if (!scope) throw new Error('Message retry scope is required.');
  return `carping:message-idempotency:v1:${await sha256(scope)}`;
}

export async function getStableMessageIdempotencyKey(
  scope: string,
  request: unknown,
  storage?: Storage,
): Promise<string> {
  const serializedRequest = JSON.stringify(request);
  if (serializedRequest === undefined) throw new Error('Message retry request is invalid.');
  const fingerprint = await sha256(serializedRequest);
  const keyName = await storageKeyFor(scope);
  const target = getSessionStorage(storage);
  const stored = target.getItem(keyName);
  if (stored) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stored);
    } catch {
      target.removeItem(keyName);
    }
    if (isStoredRetry(parsed) && parsed.fingerprint === fingerprint) return parsed.key;
  }

  const key = createMessageIdempotencyKey();
  target.setItem(keyName, JSON.stringify({ fingerprint, key }));
  return key;
}

export async function clearStoredMessageIdempotencyKey(
  scope: string,
  storage?: Storage,
): Promise<void> {
  getSessionStorage(storage).removeItem(await storageKeyFor(scope));
}
