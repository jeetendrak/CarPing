import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVisitorPushRepositoryForTesting,
  type VisitorPushFirestorePort,
} from './visitorPushRepository.ts';
import {
  createVisitorPushBindingHash,
  isVisitorPushSubscriptionActive,
  type EncryptedPushSubscription,
} from '../services/visitorPushService.ts';

class FakePushFirestore implements VisitorPushFirestorePort {
  readonly records = new Map<string, Record<string, unknown>>();
  private tail: Promise<void> = Promise.resolve();
  private readonly deletedField = Symbol('delete-field');

  doc(path: string): string {
    return path;
  }

  collection(path: string) {
    const query = (
      filters: Array<{ field: string; operator: '==' | '>'; value: unknown }> = [],
      maximum = Number.POSITIVE_INFINITY,
    ) => ({
      collectionPath: path,
      filters,
      maximum,
      where: (field: string, operator: '==' | '>', value: unknown) =>
        query([...filters, { field, operator, value }], maximum),
      limit: (count: number) => query(filters, count),
    });
    return query();
  }

  async get(path: unknown) {
    const key = String(path);
    return { exists: this.records.has(key), data: () => this.records.get(key) };
  }

  runTransaction<T>(work: (transaction: any) => Promise<T>): Promise<T> {
    const result = this.tail.then(() => work({
      get: async (reference: unknown) => {
        if (reference && typeof reference === 'object' && 'collectionPath' in reference) {
          const query = reference as {
            collectionPath: unknown;
            filters: Array<{ field: string; operator: '==' | '>'; value: unknown }>;
            maximum: number;
          };
          const prefix = String(query.collectionPath) + '/';
          const docs = Array.from(this.records.entries())
            .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
            .filter(([, record]) => query.filters.every(({ field, operator, value }) => {
              const fieldValue = record[field];
              if (operator === '==') return fieldValue === value;
              const millis = (input: unknown): number | null => {
                if (input instanceof Date) return input.getTime();
                if (input && typeof input === 'object' && 'toMillis' in input &&
                  typeof input.toMillis === 'function') return input.toMillis();
                return null;
              };
              const fieldMillis = millis(fieldValue);
              const valueMillis = millis(value);
              if (fieldMillis !== null && valueMillis !== null) return fieldMillis > valueMillis;
              return false;
            }))
            .slice(0, query.maximum)
            .map(([, data]) => ({ exists: true, data: () => data }));
          return { docs };
        }
        const path = String(reference);
        return { exists: this.records.has(path), data: () => this.records.get(path) };
      },
      set: (path: string, data: Record<string, unknown>) => {
        this.records.set(String(path), { ...data });
      },
      update: (path: string, data: Record<string, unknown>) => {
        const existing = this.records.get(String(path));
        if (!existing) throw new Error('missing test document');
        const updated = { ...existing };
        for (const [key, value] of Object.entries(data)) {
          if (value === this.deletedField) delete updated[key];
          else updated[key] = value;
        }
        this.records.set(String(path), updated);
      },
      deleteField: () => this.deletedField,
    }));
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

const encrypted: EncryptedPushSubscription = {
  algorithm: 'aes-256-gcm',
  keyVersion: 1,
  iv: 'a'.repeat(16),
  ciphertext: 'opaqueCiphertext',
  authTag: 'b'.repeat(22),
};

function input(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    subscriptionHash: 'a'.repeat(64),
    subscriptionFingerprint: 'e'.repeat(64),
    encryptedSubscription: encrypted,
    conversationId: 'conv_push_01',
    visitorTokenHash: 'c'.repeat(64),
    now,
    expiresAt: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000),
    ...overrides,
  };
}

function documentPaths(db: FakePushFirestore) {
  return {
    subscription: 'privatePushSubscriptions/' + 'a'.repeat(64),
    firstBinding: 'privatePushSubscriptions/' + 'a'.repeat(64) +
      '/conversationBindings/' +
      createVisitorPushBindingHash('conv_push_01', 'c'.repeat(64)),
  };
}

test('registration uses deterministic private documents and repeated calls do not duplicate records', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  const first = input();
  await Promise.all([
    repository.register(first),
    repository.register(first),
  ]);
  assert.equal(db.records.size, 2);
  const paths = documentPaths(db);
  const subscription = db.records.get(paths.subscription)!;
  const binding = db.records.get(paths.firstBinding)!;
  assert.equal(subscription.status, 'active');
  assert.equal(subscription.generation, 1);
  assert.deepEqual(subscription.encryptedSubscription, encrypted);
  assert.equal('endpoint' in subscription, false);
  assert.equal(binding.status, 'active');
  assert.equal(binding.visitorTokenHash, 'c'.repeat(64));
  assert.equal(binding.consentAt instanceof Object, true);
  assert.equal(
    isVisitorPushSubscriptionActive(
      subscription,
      binding,
      new Date('2026-01-01T00:00:00.000Z').getTime(),
    ),
    true,
  );
});

test('legacy parent records reconcile their active binding count and scrub data on last revoke', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  const first = input();
  const paths = documentPaths(db);
  db.records.set(paths.subscription, {
    subscriptionHash: first.subscriptionHash,
    subscriptionFingerprint: first.subscriptionFingerprint,
    encryptedSubscription: first.encryptedSubscription,
    status: 'active',
    generation: 1,
    expiresAt: first.expiresAt,
  });
  db.records.set(paths.firstBinding, {
    conversationId: first.conversationId,
    visitorTokenHash: first.visitorTokenHash,
    status: 'active',
    generation: 1,
    expiresAt: first.expiresAt,
  });

  await repository.register(input({
    conversationId: 'conv_push_02',
    visitorTokenHash: 'd'.repeat(64),
  }));
  let parent = db.records.get(paths.subscription)!;
  assert.equal(parent.activeBindingCount, 2);
  assert.equal(parent.status, 'active');

  const secondBindingHash = createVisitorPushBindingHash('conv_push_02', 'd'.repeat(64));
  await repository.revokeConversationBinding({
    subscriptionHash: first.subscriptionHash,
    bindingHash: secondBindingHash,
    now: new Date('2026-01-02T00:00:00.000Z'),
  });
  parent = db.records.get(paths.subscription)!;
  assert.equal(parent.activeBindingCount, 1);
  assert.equal(parent.status, 'active');
  assert.equal('encryptedSubscription' in parent, true);

  await repository.revokeConversationBinding({
    subscriptionHash: first.subscriptionHash,
    bindingHash: createVisitorPushBindingHash(first.conversationId, first.visitorTokenHash),
    now: new Date('2026-01-03T00:00:00.000Z'),
  });
  parent = db.records.get(paths.subscription)!;
  assert.equal(parent.activeBindingCount, 0);
  assert.equal(parent.status, 'revoked');
  assert.equal('encryptedSubscription' in parent, false);
  assert.equal('subscriptionFingerprint' in parent, false);
});

test('expired sibling bindings do not prevent scrubbing on the last active binding revoke', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  const first = input();
  const paths = documentPaths(db);
  const secondInput = input({
    conversationId: 'conv_push_02',
    visitorTokenHash: 'd'.repeat(64),
    now: new Date('2026-01-02T00:00:00.000Z'),
    expiresAt: new Date('2026-04-02T00:00:00.000Z'),
  });
  await repository.register(first);
  await repository.register(secondInput);

  const expiredBindingPath = paths.firstBinding;
  const expiredBinding = db.records.get(expiredBindingPath)!;
  db.records.set(expiredBindingPath, {
    ...expiredBinding,
    expiresAt: new Date('2026-01-03T00:00:00.000Z'),
  });
  const secondBindingHash = createVisitorPushBindingHash(
    secondInput.conversationId,
    secondInput.visitorTokenHash,
  );

  await repository.revokeConversationBinding({
    subscriptionHash: first.subscriptionHash,
    bindingHash: secondBindingHash,
    now: new Date('2026-01-04T00:00:00.000Z'),
  });

  const parent = db.records.get(paths.subscription)!;
  assert.equal(parent.status, 'revoked');
  assert.equal(parent.activeBindingCount, 0);
  assert.equal('encryptedSubscription' in parent, false);
  assert.equal('subscriptionFingerprint' in parent, false);
});

test('binding reconciliation reads a bounded page and keeps shared material while active siblings remain', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  const first = input();
  const paths = documentPaths(db);
  await repository.register(first);
  const activeExpiry = new Date('2026-04-01T00:00:00.000Z');
  for (let index = 0; index < 120; index += 1) {
    const conversationId = 'conv_push_extra_' + index;
    const visitorTokenHash = index.toString(16).padStart(64, '0');
    const bindingHash = createVisitorPushBindingHash(conversationId, visitorTokenHash);
    db.records.set(paths.subscription + '/conversationBindings/' + bindingHash, {
      conversationId,
      visitorTokenHash,
      status: 'active',
      generation: 1,
      expiresAt: activeExpiry,
    });
  }

  await repository.revokeConversationBinding({
    subscriptionHash: first.subscriptionHash,
    bindingHash: createVisitorPushBindingHash(first.conversationId, first.visitorTokenHash),
    now: new Date('2026-01-02T00:00:00.000Z'),
  });

  const parent = db.records.get(paths.subscription)!;
  assert.equal(parent.status, 'active');
  assert.equal(parent.activeBindingCount, 100);
  assert.equal('encryptedSubscription' in parent, true);
});

test('an endpoint cannot replace an existing subscription with different browser keys', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input());
  await assert.rejects(
    repository.register(input({ subscriptionFingerprint: 'f'.repeat(64) })),
    (error: unknown) => Boolean(error && typeof error === 'object' &&
      'code' in error && error.code === 'SUBSCRIPTION_CONFLICT'),
  );
  assert.equal(db.records.get(documentPaths(db).subscription)?.subscriptionFingerprint, 'e'.repeat(64));
  assert.equal(db.records.size, 2);
});

test('conversation binding revocation affects only the selected binding', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  const first = input();
  const second = input({
    conversationId: 'conv_push_02',
    visitorTokenHash: 'd'.repeat(64),
  });
  await repository.register(first);
  await repository.register(second);

  const paths = documentPaths(db);
  const secondBindingPath = 'privatePushSubscriptions/' + 'a'.repeat(64) +
    '/conversationBindings/' +
    createVisitorPushBindingHash('conv_push_02', 'd'.repeat(64));
  await repository.revokeConversationBinding({
    subscriptionHash: 'a'.repeat(64),
    bindingHash: createVisitorPushBindingHash('conv_push_01', 'c'.repeat(64)),
    now: new Date('2026-01-02T00:00:00.000Z'),
  });

  const parent = db.records.get(paths.subscription)!;
  const firstBinding = db.records.get(paths.firstBinding)!;
  const secondBinding = db.records.get(secondBindingPath)!;
  assert.equal(firstBinding.status, 'revoked');
  const checkAt = new Date('2026-01-01T00:00:00.000Z').getTime();
  assert.equal(isVisitorPushSubscriptionActive(parent, firstBinding, checkAt), false);
  assert.equal(isVisitorPushSubscriptionActive(parent, secondBinding, checkAt), true);
});

test('whole-device revocation invalidates all old bindings and later consent does not revive other conversations', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input());
  await repository.register(input({
    conversationId: 'conv_push_02',
    visitorTokenHash: 'd'.repeat(64),
  }));
  const paths = documentPaths(db);
  const secondBindingPath = 'privatePushSubscriptions/' + 'a'.repeat(64) +
    '/conversationBindings/' +
    createVisitorPushBindingHash('conv_push_02', 'd'.repeat(64));

  await repository.revokeSubscription({
    subscriptionHash: 'a'.repeat(64),
    bindingHash: createVisitorPushBindingHash('conv_push_01', 'c'.repeat(64)),
    conversationId: 'conv_push_01',
    visitorTokenHash: 'c'.repeat(64),
    now: new Date('2026-01-02T00:00:00.000Z'),
  });
  let parent = db.records.get(paths.subscription)!;
  let firstBinding = db.records.get(paths.firstBinding)!;
  let secondBinding = db.records.get(secondBindingPath)!;
  assert.equal(parent.status, 'revoked');
  assert.equal(parent.generation, 2);
  assert.equal('encryptedSubscription' in parent, false);
  assert.equal('subscriptionFingerprint' in parent, false);
  const checkAt = new Date('2026-01-02T00:00:00.000Z').getTime();
  assert.equal(isVisitorPushSubscriptionActive(parent, firstBinding, checkAt), false);
  assert.equal(isVisitorPushSubscriptionActive(parent, secondBinding, checkAt), false);

  await repository.register(input({
    now: new Date('2026-01-03T00:00:00.000Z'),
    expiresAt: new Date('2026-04-03T00:00:00.000Z'),
  }));
  parent = db.records.get(paths.subscription)!;
  firstBinding = db.records.get(paths.firstBinding)!;
  secondBinding = db.records.get(secondBindingPath)!;
  assert.equal(parent.status, 'active');
  assert.equal(parent.generation, 2);
  const afterReconsent = new Date('2026-01-03T00:00:00.000Z').getTime();
  assert.equal(isVisitorPushSubscriptionActive(parent, firstBinding, afterReconsent), true);
  assert.equal(isVisitorPushSubscriptionActive(parent, secondBinding, afterReconsent), false);
});

test('binding status is read-only and rejects revoked or expired bindings', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input());
  const bindingHash = createVisitorPushBindingHash('conv_push_01', 'c'.repeat(64));
  assert.equal(await repository.getBindingStatus({
    subscriptionHash: 'a'.repeat(64),
    bindingHash,
    now: new Date('2026-01-01T00:00:00.000Z'),
  }), true);
  await repository.revokeConversationBinding({
    subscriptionHash: 'a'.repeat(64),
    bindingHash,
    now: new Date('2026-01-02T00:00:00.000Z'),
  });
  assert.equal(await repository.getBindingStatus({
    subscriptionHash: 'a'.repeat(64),
    bindingHash,
    now: new Date('2026-01-03T00:00:00.000Z'),
  }), false);
});

test('expired records cannot be considered active even if their statuses remain active', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input({
    now: new Date('2026-01-01T00:00:00.000Z'),
    expiresAt: new Date('2026-01-02T00:00:00.000Z'),
  }));
  const paths = documentPaths(db);
  const parent = db.records.get(paths.subscription)!;
  const binding = db.records.get(paths.firstBinding)!;
  assert.equal(
    isVisitorPushSubscriptionActive(parent, binding, new Date('2026-01-03T00:00:00.000Z').getTime()),
    false,
  );
});

test('a capability cannot revoke a device unless its own current conversation binding matches', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input());
  await repository.revokeSubscription({
    subscriptionHash: 'a'.repeat(64),
    bindingHash: createVisitorPushBindingHash('conv_other', 'd'.repeat(64)),
    conversationId: 'conv_other',
    visitorTokenHash: 'd'.repeat(64),
    now: new Date('2026-01-02T00:00:00.000Z'),
  });
  const parent = db.records.get(documentPaths(db).subscription)!;
  assert.equal(parent.status, 'active');
  assert.equal(parent.generation, 1);
});

test('an authorized conversation can revoke its device after its individual binding was disabled', async () => {
  const db = new FakePushFirestore();
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.register(input());
  const bindingHash = createVisitorPushBindingHash('conv_push_01', 'c'.repeat(64));
  await repository.revokeConversationBinding({
    subscriptionHash: 'a'.repeat(64),
    bindingHash,
    now: new Date('2026-01-02T00:00:00.000Z'),
  });
  await repository.revokeSubscription({
    subscriptionHash: 'a'.repeat(64),
    bindingHash,
    conversationId: 'conv_push_01',
    visitorTokenHash: 'c'.repeat(64),
    now: new Date('2026-01-03T00:00:00.000Z'),
  });
  const parent = db.records.get(documentPaths(db).subscription)!;
  assert.equal(parent.status, 'revoked');
  assert.equal(parent.generation, 2);
});

test('provider 404/410 deactivation scrubs one matching subscription generation and ignores stale generations', async () => {
  const db = new FakePushFirestore();
  const paths = documentPaths(db);
  db.records.set(paths.subscription, {
    subscriptionHash: 'a'.repeat(64), status: 'active', generation: 3, activeBindingCount: 2,
    encryptedSubscription: encrypted, subscriptionFingerprint: 'e'.repeat(64),
    expiresAt: new Date('2026-02-01T00:00:00Z'),
  });
  const repository = createVisitorPushRepositoryForTesting(db);
  await repository.deactivateSubscription({
    subscriptionHash: 'a'.repeat(64), expectedGeneration: 2,
    now: new Date('2026-01-01T00:00:00Z'),
  });
  assert.equal(db.records.get(paths.subscription)?.status, 'active');
  await repository.deactivateSubscription({
    subscriptionHash: 'a'.repeat(64), expectedGeneration: 3,
    now: new Date('2026-01-01T00:00:00Z'),
  });
  const revoked = db.records.get(paths.subscription)!;
  assert.equal(revoked.status, 'revoked');
  assert.equal(revoked.generation, 4);
  assert.equal('encryptedSubscription' in revoked, false);
  assert.equal('subscriptionFingerprint' in revoked, false);
});
