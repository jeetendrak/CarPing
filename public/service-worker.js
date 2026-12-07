'use strict';

const OWNER_REPLY_TYPE = 'owner_reply';
const EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const NOTIFICATION_BODY = 'You have a new reply on CarPing.';

function isValidEventId(value) {
  return typeof value === 'string' && EVENT_ID_PATTERN.test(value);
}

function getOwnerReplyEventId(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.version !== 1 || payload.type !== OWNER_REPLY_TYPE) return null;
  return isValidEventId(payload.eventId) ? payload.eventId : null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data ? event.data.json() : null;
  } catch {
    return;
  }

  const eventId = getOwnerReplyEventId(payload);
  if (!eventId) return;

  event.waitUntil(
    self.registration.showNotification('CarPing', {
      body: NOTIFICATION_BODY,
      icon: '/icons/carping-192.png',
      badge: '/icons/carping-192.png',
      tag: `carping-owner-reply-${eventId}`,
      renotify: false,
      data: { eventId },
    }).catch(() => undefined),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const eventId = event.notification?.data?.eventId;
  if (!isValidEventId(eventId)) return;

  const target = new URL('/conversation/restore', self.location.origin);
  target.hash = `event=${encodeURIComponent(eventId)}`;

  event.waitUntil(
    self.clients.openWindow(target.href).then((client) => client?.focus()).catch(() => undefined),
  );
});