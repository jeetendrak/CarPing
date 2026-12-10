import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadMessageDeltaCursor,
  loadNotificationReadIds,
  saveMessageDeltaCursor,
  saveNotificationReadIds,
  type NotificationStorage,
} from './notificationPersistence.ts';

class MemoryStorage implements NotificationStorage {
  private values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

test('notification read IDs persist across refreshes and remain isolated by user', () => {
  const storage = new MemoryStorage();
  saveNotificationReadIds('owner-a', new Set(['alert_a', 'msg_a']), storage);
  assert.deepEqual([...loadNotificationReadIds('owner-a', storage)], ['alert_a', 'msg_a']);
  assert.deepEqual([...loadNotificationReadIds('owner-b', storage)], []);
});

test('invalid or malformed read state fails closed without breaking notifications', () => {
  const storage = new MemoryStorage();
  storage.setItem('carping:notification-read:v1:owner-a', '{broken');
  assert.deepEqual([...loadNotificationReadIds('owner-a', storage)], []);
  storage.setItem('carping:notification-read:v1:owner-b', JSON.stringify(['ok', 4, '', 'x'.repeat(257)]));
  assert.deepEqual([...loadNotificationReadIds('owner-b', storage)], ['ok']);
});

test('message delta cursor persists per owner', () => {
  const storage = new MemoryStorage();
  saveMessageDeltaCursor('owner-a', 'cursor-123', storage);
  assert.equal(loadMessageDeltaCursor('owner-a', storage), 'cursor-123');
  assert.equal(loadMessageDeltaCursor('owner-b', storage), undefined);
});

test('invalid message delta cursors are ignored', () => {
  const storage = new MemoryStorage();
  storage.setItem('carping:message-delta-cursor:v1:owner-a', 'x'.repeat(4097));
  assert.equal(loadMessageDeltaCursor('owner-a', storage), undefined);
});
