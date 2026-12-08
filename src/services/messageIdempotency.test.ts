import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearStoredMessageIdempotencyKey,
  getStableMessageIdempotencyKey,
} from './messageIdempotency.ts';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

test('retry key is stable for the same scope and request, but rotates for a new request', async () => {
  const storage = new MemoryStorage();
  const first = await getStableMessageIdempotencyKey('scan:tag-a', { message: 'Help' }, storage);
  const retry = await getStableMessageIdempotencyKey('scan:tag-a', { message: 'Help' }, storage);
  const changed = await getStableMessageIdempotencyKey('scan:tag-a', { message: 'Move please' }, storage);
  const otherScope = await getStableMessageIdempotencyKey('scan:tag-b', { message: 'Help' }, storage);

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(retry, first);
  assert.notEqual(changed, first);
  assert.notEqual(otherScope, first);
  assert.equal([...Array(storage.length)].some((_, index) =>
    storage.getItem(storage.key(index) || '')?.includes('Move please')), false);
});

test('successful delivery clears retry state so a later identical message is a new request', async () => {
  const storage = new MemoryStorage();
  const first = await getStableMessageIdempotencyKey('visitor:conversation-a', { message: 'Hello' }, storage);
  await clearStoredMessageIdempotencyKey('visitor:conversation-a', storage);
  const next = await getStableMessageIdempotencyKey('visitor:conversation-a', { message: 'Hello' }, storage);
  assert.notEqual(next, first);
});
