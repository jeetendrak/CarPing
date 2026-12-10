export interface NotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const READ_IDS_PREFIX = 'carping:notification-read:v1:';
const MESSAGE_CURSOR_PREFIX = 'carping:message-delta-cursor:v1:';
const MAX_STORED_READ_IDS = 2000;

function browserStorage(): NotificationStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function userKey(prefix: string, uid: string): string {
  return `${prefix}${encodeURIComponent(uid)}`;
}

export function loadNotificationReadIds(
  uid: string,
  storage: NotificationStorage | null = browserStorage(),
): Set<string> {
  if (!uid || !storage) return new Set<string>();
  try {
    const raw = storage.getItem(userKey(READ_IDS_PREFIX, uid));
    if (!raw) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set<string>();
    return new Set(parsed.filter((value): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= 256
    ).slice(-MAX_STORED_READ_IDS));
  } catch {
    return new Set<string>();
  }
}

export function saveNotificationReadIds(
  uid: string,
  ids: ReadonlySet<string>,
  storage: NotificationStorage | null = browserStorage(),
): void {
  if (!uid || !storage) return;
  try {
    storage.setItem(
      userKey(READ_IDS_PREFIX, uid),
      JSON.stringify(Array.from(ids).filter((id) => id.length > 0 && id.length <= 256).slice(-MAX_STORED_READ_IDS)),
    );
  } catch {
    // Notifications remain usable for this session when browser storage is unavailable.
  }
}

export function loadMessageDeltaCursor(
  uid: string,
  storage: NotificationStorage | null = browserStorage(),
): string | undefined {
  if (!uid || !storage) return undefined;
  try {
    const cursor = storage.getItem(userKey(MESSAGE_CURSOR_PREFIX, uid));
    return cursor && cursor.length <= 4096 ? cursor : undefined;
  } catch {
    return undefined;
  }
}

export function saveMessageDeltaCursor(
  uid: string,
  cursor: string,
  storage: NotificationStorage | null = browserStorage(),
): void {
  if (!uid || !cursor || cursor.length > 4096 || !storage) return;
  try {
    storage.setItem(userKey(MESSAGE_CURSOR_PREFIX, uid), cursor);
  } catch {
    // The next session will establish a fresh historical baseline.
  }
}
