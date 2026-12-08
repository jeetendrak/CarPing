import assert from 'node:assert/strict';
import test from 'node:test';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  createMessageRepositoryForTesting,
  assertSafeRepositoryEnvironment,
  decodeMessageCursor,
  encodeMessageCursor,
  MessageRepositoryError,
  TransactionUnavailableError,
  type MessageCursor,
  type MessageTransaction,
} from './messageRepository.ts';
import type { CanonicalMessage } from '../../src/types/index.ts';

type FakeDocument = Record<string, unknown>;
type FakeSnapshot = { exists: boolean; data: () => unknown };

function snapshot(data: FakeDocument | undefined): FakeSnapshot {
  return { exists: data !== undefined, data: () => data };
}

function createFakeDb(options: {
  documents?: Map<string, FakeDocument>;
  failRead?: Error;
  readGate?: Promise<void>;
  retryCount?: number;
  queryDocuments?: Array<{ id: string; data: () => unknown }>;
  queryDocumentsByPath?: Record<string, Array<{ id: string; data: () => unknown }>>;
  queryError?: Error;
} = {}) {
  const documents = options.documents ?? new Map<string, FakeDocument>();
  const readPaths: string[] = [];
  const writePaths: string[] = [];
  const writePayloads: FakeDocument[] = [];
  const orderings: Array<[string, string | undefined]> = [];
  let startAfterValues: unknown[] | undefined;
  let requestedLimit = 0;
  let transactionCalls = 0;
  let queryCursor: { createdAt: Timestamp; documentId: string; direction: 'asc' | 'desc' } | undefined;

  const db = {
    doc(path: string) {
      return { path };
    },
    collection(path: string) {
      const localOrderings: Array<[string, string | undefined]> = [];
      let whereFilter: { field: string; operator: '==' | '>'; value: unknown } | undefined;
      const query = {
        orderBy(field: unknown, direction?: 'asc' | 'desc') {
          const normalizedField = typeof field === 'string' ? field : 'documentId';
          orderings.push([normalizedField, direction]);
          localOrderings.push([normalizedField, direction]);
          return query;
        },
        where(field: string, operator: '==' | '>', value: unknown) {
          whereFilter = { field, operator, value };
          return query;
        },
        startAfter(...values: unknown[]) {
          startAfterValues = values;
          queryCursor = values.length === 2
            ? {
              createdAt: values[0] as Timestamp,
              documentId: String(values[1]),
              direction: localOrderings[0]?.[1] === 'asc' ? 'asc' : 'desc',
            }
            : undefined;
          return query;
        },
        limit(value: number) {
          requestedLimit = value;
          return query;
        },
        async get() {
          if (options.queryError) throw options.queryError;
          const queryDocs = options.queryDocumentsByPath?.[path] ?? options.queryDocuments ?? [];
          const filtered = queryDocs.filter((document) => {
            if (!whereFilter) return true;
            const data = document.data() as Record<string, unknown>;
            const actual = data[whereFilter!.field];
            return whereFilter!.operator === '=='
              ? actual === whereFilter!.value
              : typeof actual === 'number' && typeof whereFilter!.value === 'number' && actual > whereFilter!.value;
          });
          const ordered = [...filtered].sort((left, right) => {
            const leftData = left.data() as Record<string, unknown>;
            const rightData = right.data() as Record<string, unknown>;
            for (const [field, direction] of localOrderings) {
              const sign = direction === 'desc' ? -1 : 1;
              if (field === 'documentId') return sign * left.id.localeCompare(right.id);
              const leftValue = leftData[field];
              const rightValue = rightData[field];
              if (typeof leftValue === 'number' && typeof rightValue === 'number' && leftValue !== rightValue) {
                return sign * (leftValue - rightValue);
              }
              const leftTime = leftValue as Timestamp;
              const rightTime = rightValue as Timestamp;
              const byTime = leftTime.seconds - rightTime.seconds ||
                leftTime.nanoseconds - rightTime.nanoseconds;
              if (byTime) return sign * byTime;
            }
            return left.id.localeCompare(right.id);
          });
          const afterCursor = queryCursor
            ? ordered.filter((document) => {
              const data = document.data() as Record<string, unknown>;
              const createdAt = data.createdAt as Timestamp;
              const byTime = createdAt.seconds - queryCursor!.createdAt.seconds ||
                createdAt.nanoseconds - queryCursor!.createdAt.nanoseconds;
              const comparison = byTime || document.id.localeCompare(queryCursor!.documentId);
              return queryCursor!.direction === 'desc' ? comparison < 0 : comparison > 0;
            })
            : ordered;
          return { docs: afterCursor.slice(0, requestedLimit) };
        },
      };
      assert.match(path, /^(?:conversations(?:\/[A-Za-z0-9_-]+\/messages)?|publicConversations\/[a-f0-9]{64}(?:\/messages)?|privateMessageIdempotency\/idem_[a-f0-9]{64}|privatePushOutbox\/push_[a-f0-9]{64}|privateOwnerNotificationFeeds\/[A-Za-z0-9_-]+\/events)$/);
      return query;
    },
    async runTransaction<T>(callback: (transaction: unknown) => Promise<T>): Promise<T> {
      transactionCalls += 1;
      let result!: T;
      const attempts = options.retryCount ?? 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const pending: Array<{ kind: 'create' | 'update'; path: string; data: FakeDocument }> = [];
        const transaction = {
          async get(reference: { path: string }) {
            readPaths.push(reference.path);
            if (options.failRead) throw options.failRead;
            if (options.readGate) await options.readGate;
            return snapshot(documents.get(reference.path));
          },
          create(reference: { path: string }, data: FakeDocument) {
            writePaths.push(reference.path);
            writePayloads.push(data);
            pending.push({ kind: 'create', path: reference.path, data });
          },
          update(reference: { path: string }, data: FakeDocument) {
            writePaths.push(reference.path);
            writePayloads.push(data);
            pending.push({ kind: 'update', path: reference.path, data });
          },
        };
        result = await callback(transaction);
        if (attempt === attempts - 1) {
          for (const write of pending) {
            if (write.kind === 'create' && documents.has(write.path)) {
              throw Object.assign(new Error('raw firestore detail must not escape'), { code: 6 });
            }
            if (write.kind === 'update' && !documents.has(write.path)) {
              throw new Error('missing document');
            }
          }
          for (const write of pending) {
            if (write.kind === 'create') documents.set(write.path, write.data);
            else documents.set(write.path, { ...documents.get(write.path), ...write.data });
          }
        }
      }
      return result;
    },
  };

  return {
    db,
    documents,
    readPaths,
    writePaths,
    writePayloads,
    orderings,
    get startAfterValues() { return startAfterValues; },
    get requestedLimit() { return requestedLimit; },
    get transactionCalls() { return transactionCalls; },
  };
}

function repository(fake: ReturnType<typeof createFakeDb>) {
  return createMessageRepositoryForTesting(() => fake.db as unknown as Firestore);
}

function message(overrides: Partial<CanonicalMessage> = {}): CanonicalMessage {
  return {
    messageId: 'msg_test_01',
    conversationId: 'conv_test_01',
    senderType: 'visitor',
    text: 'Hello',
    channel: 'web',
    createdAt: Timestamp.fromMillis(1_700_000_000_000),
    schemaVersion: 1,
    ...overrides,
  } as CanonicalMessage;
}

function assertRepositoryCode(code: string) {
  return (error: unknown) =>
    error instanceof MessageRepositoryError && error.code === code;
}

test('accepts valid document IDs, token hashes, idempotency IDs and matching messages', async () => {
  const hash = 'a'.repeat(64);
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01', {
      conversationId: 'conv_test_01', ownerId: 'owner_01', status: 'active', visitorTokenHash: hash,
    }],
    [`publicConversations/${hash}`, {
      visitorTokenHash: hash, conversationId: 'conv_test_01', alertId: 'alt_01',
    }],
  ]) });
  const repo = repository(fake);
  await repo.runMessageTransaction(async (tx) => {
    const conversation = await tx.getConversation('conv_test_01');
    const capability = await tx.getPublicCapability(hash);
    await tx.getIdempotencyRecord(`idem_${'c'.repeat(64)}`);
    tx.createMessage('conv_test_01', message());
    tx.createIdempotencyRecord(`idem_${'c'.repeat(64)}`, {
      conversationId: 'conv_test_01',
      messageId: 'msg_test_01',
      actorScopeHash: 'd'.repeat(64),
      requestFingerprint: 'e'.repeat(64),
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
    });
    assert.equal(conversation?.visitorTokenHash, hash);
    assert.equal('visitorTokenHash' in (capability || {}), false);
    assert.equal(capability?.conversationId, 'conv_test_01');
  });
  assert.deepEqual(fake.readPaths, [
    'conversations/conv_test_01',
    `publicConversations/${'a'.repeat(64)}`,
    `privateMessageIdempotency/idem_${'c'.repeat(64)}`,
  ]);
});

test('creates a private owner notification event and increments its counter atomically', async () => {
  const fake = createFakeDb();
  const repo = repository(fake);
  await repo.runMessageTransaction(async (tx) => {
    const current = await tx.getOwnerNotificationCounter('owner_01');
    assert.equal(current, 0);
    tx.createOwnerNotificationEvent('owner_01', {
      messageId: 'msg_test_01',
      conversationId: 'conv_test_01',
      sequence: 1,
      text: 'Please move the car.',
      alertId: 'alert_01',
      vehicleLabel: 'Blue car',
      issueCategory: 'Driveway blocked',
    });
  });

  assert.deepEqual(fake.readPaths, ['privateOwnerNotificationFeeds/owner_01']);
  assert.deepEqual(fake.writePaths, [
    'privateOwnerNotificationFeeds/owner_01',
    'privateOwnerNotificationFeeds/owner_01/events/msg_test_01',
  ]);
  assert.equal(fake.documents.get('privateOwnerNotificationFeeds/owner_01')?.sequence, 1);
  assert.deepEqual(fake.documents.get('privateOwnerNotificationFeeds/owner_01/events/msg_test_01'), {
    messageId: 'msg_test_01',
    conversationId: 'conv_test_01',
    sequence: 1,
    text: 'Please move the car.',
    alertId: 'alert_01',
    vehicleLabel: 'Blue car',
    issueCategory: 'Driveway blocked',
  });
});

test('increments an existing owner notification counter and rejects an event without a prior counter read', async () => {
  const path = 'privateOwnerNotificationFeeds/owner_01';
  const fake = createFakeDb({ documents: new Map([[path, { sequence: 4 }]]) });
  await repository(fake).runMessageTransaction(async (tx) => {
    assert.equal(await tx.getOwnerNotificationCounter('owner_01'), 4);
    tx.createOwnerNotificationEvent('owner_01', {
      messageId: 'msg_test_02',
      conversationId: 'conv_test_01',
      sequence: 5,
      text: 'Another visitor message',
    });
  });
  assert.equal(fake.documents.get(path)?.sequence, 5);
  assert.equal(fake.documents.get(`${path}/events/msg_test_02`)?.sequence, 5);

  await assert.rejects(
    repository(createFakeDb()).runMessageTransaction(async (tx) => {
      tx.createOwnerNotificationEvent('owner_01', {
        messageId: 'msg_test_03',
        conversationId: 'conv_test_01',
        sequence: 1,
        text: 'Missing counter read',
      });
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
});

test('owner notification feed reads ordered events after a sequence with a hasMore indicator', async () => {
  const feedPath = 'privateOwnerNotificationFeeds/owner_01/events';
  const docs = [1, 2, 3].map((sequence) => ({
    id: `msg_${sequence}`,
    data: () => ({
      messageId: `msg_${sequence}`,
      conversationId: `conv_${sequence}`,
      sequence,
      text: `Visitor message ${sequence}`,
    }),
  }));
  const fake = createFakeDb({ queryDocumentsByPath: { [feedPath]: docs } });
  const repo = repository(fake);

  const page = await repo.getOwnerNotificationEvents({
    ownerUid: 'owner_01',
    afterSequence: 1,
    limit: 1,
  });
  assert.deepEqual(page.events.map((event) => event.sequence), [2]);
  assert.equal(page.hasMore, true);
  assert.deepEqual(fake.orderings, [['sequence', 'asc']]);
  assert.equal(fake.requestedLimit, 2);
});

test('owner notification sequence lookup returns zero for a missing feed and stored sequence otherwise', async () => {
  const missing = repository(createFakeDb());
  assert.equal(await missing.getOwnerNotificationSequence('owner_01'), 0);

  const existing = repository(createFakeDb({
    documents: new Map([[
      'privateOwnerNotificationFeeds/owner_01',
      { sequence: 17 },
    ]]),
  }));
  assert.equal(await existing.getOwnerNotificationSequence('owner_01'), 17);
});

test('repository environment must be explicit and locally isolated', () => {
  assert.throws(() => assertSafeRepositoryEnvironment({ NODE_ENV: 'development' }),
    (error: unknown) => error instanceof TransactionUnavailableError);
  assert.throws(() => assertSafeRepositoryEnvironment({
    NODE_ENV: 'development', CARPING_ENV: 'production',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  }), (error: unknown) => error instanceof TransactionUnavailableError);
  assert.throws(() => assertSafeRepositoryEnvironment({
    NODE_ENV: 'development', CARPING_ENV: 'staging',
    FIRESTORE_EMULATOR_HOST: 'remote.example:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  }), (error: unknown) => error instanceof TransactionUnavailableError);
  assert.equal(assertSafeRepositoryEnvironment({
    NODE_ENV: 'development', CARPING_ENV: 'staging',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
  }), 'local_emulator');
  assert.throws(() => assertSafeRepositoryEnvironment({
    NODE_ENV: 'test', CARPING_ENV: 'staging', FIRESTORE_EMULATOR_HOST: 'localhost:8080',
    GCLOUD_PROJECT: 'carping-staging',
  }), (error: unknown) => error instanceof TransactionUnavailableError);
  assert.equal(assertSafeRepositoryEnvironment({
    NODE_ENV: 'test', CARPING_ENV: 'staging', FIRESTORE_EMULATOR_HOST: '[::1]:8080',
    GCLOUD_PROJECT: 'demo-carping-unit',
  }), 'test_emulator');
  assert.throws(() => assertSafeRepositoryEnvironment({
    NODE_ENV: 'production', CARPING_ENV: 'production', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), (error: unknown) => error instanceof TransactionUnavailableError);
  assert.equal(assertSafeRepositoryEnvironment({ NODE_ENV: 'production', CARPING_ENV: 'staging' }), 'server');
});

test('development repository mode requires both loopback emulators and a demo project', () => {
  const validDevelopmentEnvironment = {
    NODE_ENV: 'development',
    CARPING_ENV: 'development',
    FIREBASE_EMULATOR_PROJECT_ID: 'demo-carping-phase4',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  };
  const unavailable = (environment: NodeJS.ProcessEnv) =>
    assert.throws(
      () => assertSafeRepositoryEnvironment(environment),
      (error: unknown) => error instanceof TransactionUnavailableError,
    );

  assert.equal(
    assertSafeRepositoryEnvironment(validDevelopmentEnvironment),
    'local_emulator',
  );
  unavailable({
    ...validDevelopmentEnvironment,
    FIRESTORE_EMULATOR_HOST: '',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    FIREBASE_AUTH_EMULATOR_HOST: '',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    FIRESTORE_EMULATOR_HOST: 'firestore.example.test:8080',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    FIREBASE_AUTH_EMULATOR_HOST: 'auth.example.test:9099',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    FIREBASE_EMULATOR_PROJECT_ID: 'carping-production',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    NODE_ENV: 'test',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    NODE_ENV: 'production',
  });
  unavailable({
    ...validDevelopmentEnvironment,
    CARPING_ENV: 'production',
  });
});

test('rejects invalid and empty IDs, hashes, and idempotency document IDs', async () => {
  const repo = repository(createFakeDb());
  for (const invalid of ['', '../bad', 'x'.repeat(129)]) {
    await assert.rejects(
      repo.runMessageTransaction((tx) => tx.getConversation(invalid)),
      assertRepositoryCode('INVALID_ARGUMENT'),
    );
    await assert.rejects(
      repo.runMessageTransaction((tx) => tx.getIdempotencyRecord(invalid)),
      assertRepositoryCode('INVALID_ARGUMENT'),
    );
  }
  for (const invalidHash of ['', 'g'.repeat(64), 'a'.repeat(63), 'A'.repeat(64)]) {
    await assert.rejects(
      repo.runMessageTransaction((tx) => tx.getPublicCapability(invalidHash)),
      assertRepositoryCode('INVALID_ARGUMENT'),
    );
  }
  await assert.rejects(
    repo.runMessageTransaction((tx) => tx.getIdempotencyRecord('a'.repeat(64))),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
});

test('rejects mismatched message parents and invalid idempotency records', async () => {
  const repo = repository(createFakeDb());
  await assert.rejects(
    repo.runMessageTransaction(async (tx) => {
      tx.createMessage('conv_other', message());
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
  await assert.rejects(
    repo.runMessageTransaction(async (tx) => {
      tx.createIdempotencyRecord('invalid/path', {
        conversationId: 'conv_test_01',
        messageId: 'msg_test_01',
        actorScopeHash: 'a'.repeat(64),
        requestFingerprint: 'b'.repeat(64),
      });
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
});

test('validates cursor encoding, timestamp bounds, document IDs, and page limits', async () => {
  const cursor: MessageCursor = {
    createdAt: new Timestamp(1_700_000_000, 123_000_000),
    documentId: 'msg_test_01',
  };
  const encoded = encodeMessageCursor(cursor);
  const decoded = decodeMessageCursor(encoded);
  assert.equal(decoded.createdAt.seconds, cursor.createdAt.seconds);
  assert.equal(decoded.createdAt.nanoseconds, cursor.createdAt.nanoseconds);
  assert.equal(decoded.documentId, cursor.documentId);

  const invalidCursors = [
    '',
    'not-base64!',
    Buffer.from(JSON.stringify({ seconds: 1, nanoseconds: 1_000_000_000, documentId: 'msg_1' })).toString('base64url'),
    Buffer.from(JSON.stringify({ seconds: 1, nanoseconds: 0, documentId: '../bad' })).toString('base64url'),
    Buffer.from(JSON.stringify({ seconds: 1, nanoseconds: 0, documentId: 'msg_1', extra: true })).toString('base64url'),
  ];
  for (const invalid of invalidCursors) {
    assert.throws(() => decodeMessageCursor(invalid), assertRepositoryCode('INVALID_ARGUMENT'));
  }
  assert.throws(() => encodeMessageCursor({
    createdAt: { seconds: 1, nanoseconds: 1_000_000_000 } as Timestamp,
    documentId: 'msg_1',
  }), assertRepositoryCode('INVALID_ARGUMENT'));

  const repo = repository(createFakeDb());
  for (const limit of [0, -1, 1.5, 101]) {
    await assert.rejects(
      repo.getCanonicalMessagePage({ conversationId: 'conv_test_01', limit }),
      assertRepositoryCode('INVALID_ARGUMENT'),
    );
  }
});

test('performs a successful read-before-write transaction through the mock adapter', async () => {
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01', { conversationId: 'conv_test_01', ownerId: 'owner_01', status: 'active' }],
  ]) });
  const repo = repository(fake);
  await repo.runMessageTransaction(async (tx) => {
    const conversation = await tx.getConversation('conv_test_01');
    assert.equal(conversation?.ownerId, 'owner_01');
    tx.createMessage('conv_test_01', message());
    tx.updateConversation('conv_test_01', {
      status: 'waiting_for_owner',
      lastMessage: { messageId: 'msg_test_01', senderType: 'visitor', text: 'Please move the car.', sequence: 1 },
    });
  });
  const updatedConversation = fake.documents.get('conversations/conv_test_01');
  assert.equal(updatedConversation?.status, 'waiting_for_owner');
  assert.deepEqual(updatedConversation?.lastMessage, {
    messageId: 'msg_test_01', senderType: 'visitor', text: 'Please move the car.', sequence: 1,
  });
  assert.equal(updatedConversation?.messageSequence, 1);
  assert.ok(updatedConversation?.updatedAt);
  assert.ok(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'));
  assert.equal(fake.readPaths.length, 1);
  assert.equal(fake.writePaths.length, 2);
});

test('creates a validated private push outbox job within the message transaction', async () => {
  const fake = createFakeDb();
  const expiresAt = new Date('2026-12-13T00:00:00.000Z');
  await repository(fake).runMessageTransaction(async (tx) => {
    tx.createPrivatePushOutboxJob({
      jobId: `push_${'a'.repeat(64)}`,
      conversationId: 'conv_test_01',
      messageId: 'msg_test_01',
      expiresAt,
    });
  });
  assert.deepEqual(fake.writePaths, [`privatePushOutbox/push_${'a'.repeat(64)}`]);
  assert.equal(fake.writePayloads[0].status, 'pending');
  assert.equal(fake.writePayloads[0].conversationId, 'conv_test_01');
  assert.equal(fake.writePayloads[0].messageId, 'msg_test_01');
  assert.equal('text' in fake.writePayloads[0], false);
  assert.equal('visitorTokenHash' in fake.writePayloads[0], false);
  assert.equal('endpoint' in fake.writePayloads[0], false);
});

test('failed owner-message transaction does not commit its outbox job', async () => {
  const existing = message({ messageId: 'msg_test_01' });
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01/messages/msg_test_01', existing as unknown as FakeDocument],
  ]) });
  await assert.rejects(repository(fake).runMessageTransaction(async (tx) => {
    tx.createMessage('conv_test_01', message());
    tx.createPrivatePushOutboxJob({
      jobId: `push_${'b'.repeat(64)}`,
      conversationId: 'conv_test_01',
      messageId: 'msg_test_01',
      expiresAt: new Date('2026-12-13T00:00:00.000Z'),
    });
  }));
  assert.equal(fake.documents.has(`privatePushOutbox/push_${'b'.repeat(64)}`), false);
});

test('initial QR alert bundle creates one canonical message atomically', async () => {
  const fake = createFakeDb();
  const hash = 'a'.repeat(64);
  await repository(fake).runMessageTransaction(async (tx) => {
    const feedSequence = await tx.getOwnerNotificationCounter('owner_1');
    tx.createInitialConversation({
      alertId: 'alert_1',
      alert: {
        alertId: 'alert_1', conversationId: 'conv_test_01', ownerId: 'owner_1', status: 'new',
      },
      conversationId: 'conv_test_01',
      conversation: {
        conversationId: 'conv_test_01', alertId: 'alert_1', ownerId: 'owner_1',
        visitorTokenHash: hash, status: 'waiting_for_owner', messageSequence: 1,
        lastMessage: { messageId: 'msg_initial', senderType: 'visitor', text: 'QR alert message', sequence: 1 },
      },
      visitorTokenHash: hash,
      capability: {
        visitorTokenHash: hash, conversationId: 'conv_test_01', alertId: 'alert_1',
        status: 'waiting_for_owner',
      },
      message: message({
        messageId: 'msg_initial', text: 'QR alert message', sequence: 1, schemaVersion: 1,
      }),
    });
    tx.createOwnerNotificationEvent('owner_1', {
      messageId: 'msg_initial', conversationId: 'conv_test_01', sequence: feedSequence + 1,
      text: 'QR alert message', alertId: 'alert_1',
    });
  });
  assert.equal(fake.documents.has('conversations/conv_test_01/messages/msg_initial'), true);
  assert.equal(fake.documents.has(`publicConversations/${hash}/messages/msg_initial`), false);
  assert.equal(fake.documents.size, 6);
  assert.equal(fake.documents.get('privateOwnerNotificationFeeds/owner_1')?.sequence, 1);
  assert.equal(fake.documents.get('privateOwnerNotificationFeeds/owner_1/events/msg_initial')?.sequence, 1);
});

test('owner conversation query returns only matching owner documents in updated order', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const fake = createFakeDb({ queryDocuments: [
    { id: 'conv_owner', data: () => ({
      conversationId: 'conv_owner', ownerId: 'owner_01', status: 'waiting_for_owner', updatedAt: createdAt,
    }) },
    { id: 'conv_other', data: () => ({
      conversationId: 'conv_other', ownerId: 'owner_02', status: 'waiting_for_owner', updatedAt: createdAt,
    }) },
  ] });

  const conversations = await repository(fake).getOwnerConversations('owner_01');
  assert.deepEqual(conversations.map((item) => item.conversationId), ['conv_owner']);
  assert.deepEqual(fake.orderings, [['updatedAt', 'desc']]);
});

test('initial QR bundle rejects inconsistent alert and capability projections before writes', async () => {
  const fake = createFakeDb();
  const hash = 'b'.repeat(64);
  await assert.rejects(repository(fake).runMessageTransaction(async (tx) => {
    tx.createInitialConversation({
      alertId: 'alert_1',
      alert: {
        alertId: 'alert_1', conversationId: 'conv_test_01', ownerId: 'owner_1', status: 'in_progress',
      },
      conversationId: 'conv_test_01',
      conversation: {
        conversationId: 'conv_test_01', alertId: 'alert_1', ownerId: 'owner_1',
        visitorTokenHash: hash, status: 'waiting_for_owner',
      },
      visitorTokenHash: hash,
      capability: {
        visitorTokenHash: hash, conversationId: 'conv_test_01', alertId: 'alert_1',
        status: 'waiting_for_owner',
      },
      message: message({ messageId: 'msg_initial' }),
    });
  }), assertRepositoryCode('INVALID_ARGUMENT'));
  assert.equal(fake.documents.size, 0);
  assert.equal(fake.writePaths.length, 0);
});

test('failed status projection transaction leaves message and all status documents unchanged', async () => {
  const hash = 'c'.repeat(64);
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01', { conversationId: 'conv_test_01', ownerId: 'owner_1', status: 'active' }],
    [`publicConversations/${hash}`, { conversationId: 'conv_test_01', status: 'active' }],
    ['alerts/alert_1', { alertId: 'alert_1', status: 'new' }],
  ]) });
  await assert.rejects(repository(fake).runMessageTransaction(async (tx) => {
    await tx.getConversation('conv_test_01');
    tx.createMessage('conv_test_01', message());
    tx.updateConversation('conv_test_01', { status: 'waiting_for_visitor' });
    tx.updatePublicCapability(hash, { status: 'waiting_for_visitor' });
    tx.updateAlertStatus('alert_1', 'invalid' as never);
  }), assertRepositoryCode('INVALID_ARGUMENT'));
  assert.equal(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'), false);
  assert.equal(fake.documents.get('conversations/conv_test_01')?.status, 'active');
  assert.equal(fake.documents.get(`publicConversations/${hash}`)?.status, 'active');
  assert.equal(fake.documents.get('alerts/alert_1')?.status, 'new');
});

test('bounds transaction document reads and writes', async () => {
  const repo = repository(createFakeDb());
  await assert.rejects(
    repo.runMessageTransaction(async (tx) => {
      for (let index = 0; index < 11; index += 1) await tx.getConversation(`conv_${index}`);
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
});

test('accepts 10 transaction writes and atomically rejects the 11th', async () => {
  const accepted = createFakeDb();
  await repository(accepted).runMessageTransaction(async (tx) => {
    for (let index = 0; index < 10; index += 1) {
      tx.createMessage('conv_test_01', message({ messageId: `msg_${index}` }));
    }
  });
  assert.equal(accepted.documents.size, 10);

  const rejected = createFakeDb();
  await assert.rejects(
    repository(rejected).runMessageTransaction(async (tx) => {
      for (let index = 0; index < 11; index += 1) {
        tx.createMessage('conv_test_01', message({ messageId: `msg_${index}` }));
      }
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
  assert.equal(rejected.documents.size, 0);
});

test('rejects reads after writes and prevents unsupported conversation updates', async () => {
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01', { conversationId: 'conv_test_01' }],
  ]) });
  const repo = repository(fake);
  await assert.rejects(
    repo.runMessageTransaction(async (tx) => {
      tx.createMessage('conv_test_01', message());
      await tx.getConversation('conv_test_01');
    }),
    assertRepositoryCode('READ_AFTER_WRITE'),
  );
  assert.equal(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'), false);
  await assert.rejects(
    repo.runMessageTransaction(async (tx) => {
      tx.updateConversation('conv_test_01', { status: 'active', ownerId: 'attacker' } as never);
    }),
    assertRepositoryCode('INVALID_ARGUMENT'),
  );
});

test('rejects writes while an earlier unawaited read is pending', async () => {
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
  const fake = createFakeDb({ readGate });
  await repository(fake).runMessageTransaction(async (tx) => {
    const pendingRead = tx.getConversation('conv_test_01');
    assert.throws(() => tx.createMessage('conv_test_01', message()),
      assertRepositoryCode('READS_PENDING'));
    releaseRead();
    await pendingRead;
    tx.createMessage('conv_test_01', message());
  });
  assert.equal(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'), true);
});

test('uses create semantics and maps duplicate creation without leaking Firestore text', async () => {
  const existing = { messageId: 'msg_test_01', text: 'existing' };
  const fake = createFakeDb({ documents: new Map([
    ['conversations/conv_test_01/messages/msg_test_01', existing],
  ]) });
  await assert.rejects(
    repository(fake).runMessageTransaction(async (tx) => {
      tx.createMessage('conv_test_01', message());
    }),
    (error: unknown) => error instanceof MessageRepositoryError &&
      error.code === 'MESSAGE_CONFLICT' &&
      !error.message.includes('raw firestore detail'),
  );
  assert.equal(fake.documents.get('conversations/conv_test_01/messages/msg_test_01'), existing);
});

test('duplicate idempotency creation aborts the whole transaction', async () => {
  const id = `idem_${'f'.repeat(64)}`;
  const existingRecord = {
    conversationId: 'conv_test_01',
    messageId: 'msg_old',
    actorScopeHash: 'a'.repeat(64),
    requestFingerprint: 'b'.repeat(64),
  };
  const fake = createFakeDb({ documents: new Map([
    [`privateMessageIdempotency/${id}`, existingRecord],
  ]) });
  await assert.rejects(
    repository(fake).runMessageTransaction(async (tx) => {
      tx.createMessage('conv_test_01', message());
      tx.createIdempotencyRecord(id, {
        conversationId: 'conv_test_01',
        messageId: 'msg_test_01',
        actorScopeHash: 'c'.repeat(64),
        requestFingerprint: 'd'.repeat(64),
        createdAt: Timestamp.fromMillis(1_700_000_000_000),
      });
    }),
    assertRepositoryCode('MESSAGE_CONFLICT'),
  );
  assert.equal(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'), false);
  assert.equal(fake.documents.get(`privateMessageIdempotency/${id}`), existingRecord);
});

test('initial-alert idempotency records retain the original alert ID', async () => {
  const id = `idem_${'e'.repeat(64)}`;
  const fake = createFakeDb();
  const record = {
    alertId: 'alert_test_01',
    conversationId: 'conv_test_01',
    messageId: 'msg_test_01',
    actorScopeHash: 'a'.repeat(64),
    requestFingerprint: 'b'.repeat(64),
    createdAt: Timestamp.fromMillis(1_700_000_000_000),
  };
  const repo = repository(fake);
  await repo.runMessageTransaction(async (tx) => tx.createIdempotencyRecord(id, record));
  const loaded = await repo.runMessageTransaction((tx) => tx.getIdempotencyRecord(id));
  assert.deepEqual(loaded, record);
});

test('exposes only narrow transaction methods and closes the facade after callback completion', async () => {
  const repo = repository(createFakeDb());
  let captured: MessageTransaction | undefined;
  await repo.runMessageTransaction(async (tx) => {
    captured = tx;
    assert.deepEqual(Object.keys(tx).sort(), [
      'createPrivatePushOutboxJob',
      'createOwnerNotificationEvent',
      'createIdempotencyRecord',
      'createInitialConversation',
      'createMessage',
      'getConversation',
      'getIdempotencyRecord',
      'getOwnerNotificationCounter',
      'getPublicCapability',
      'updateAlertStatus',
      'updateConversation',
      'updatePublicCapability',
    ].sort());
  });
  assert.ok(captured);
  await assert.rejects(
    captured!.getConversation('conv_test_01'),
    assertRepositoryCode('TRANSACTION_FACADE_CLOSED'),
  );
});

test('unavailable Admin Firestore fails before callback and never falls back', async () => {
  let callbackCalls = 0;
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('unexpected network access');
  }) as typeof fetch;
  try {
    const repo = createMessageRepositoryForTesting(() => null);
    await assert.rejects(
      repo.runMessageTransaction(async () => {
        callbackCalls += 1;
      }),
      (error: unknown) => error instanceof TransactionUnavailableError &&
        error.code === 'TRANSACTION_UNAVAILABLE',
    );
    assert.equal(callbackCalls, 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('maps transaction failures safely and performs no writes after a failed read', async () => {
  const fake = createFakeDb({ failRead: new Error('sensitive backend detail') });
  await assert.rejects(
    repository(fake).runMessageTransaction(async (tx) => {
      await tx.getConversation('conv_test_01');
      tx.createMessage('conv_test_01', message());
    }),
    (error: unknown) => error instanceof MessageRepositoryError &&
      error.code === 'TRANSACTION_FAILED' &&
      !error.message.includes('sensitive backend detail'),
  );
  assert.equal(fake.writePaths.length, 0);
});

test('Firestore retry callback reuses caller-supplied IDs and data', async () => {
  const fake = createFakeDb({ retryCount: 2 });
  const repo = repository(fake);
  let callbackRuns = 0;
  const fixedMessage = message();
  await repo.runMessageTransaction(async (tx) => {
    callbackRuns += 1;
    tx.createMessage('conv_test_01', fixedMessage);
  });
  assert.equal(callbackRuns, 2);
  assert.equal(fake.transactionCalls, 1);
  assert.equal(fake.writePaths.length, 2);
  assert.deepEqual(fake.writePayloads[0], fake.writePayloads[1]);
  assert.ok(fake.documents.has('conversations/conv_test_01/messages/msg_test_01'));
});

test('paginates equal-timestamp messages by descending document ID without gaps or duplicates', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const fake = createFakeDb({ queryDocuments: [
    { id: 'msg_b', data: () => ({ ...message({ messageId: 'msg_b' }), createdAt }) },
    { id: 'msg_d', data: () => ({ ...message({ messageId: 'msg_d' }), createdAt }) },
    { id: 'msg_a', data: () => ({ ...message({ messageId: 'msg_a' }), createdAt }) },
    { id: 'msg_c', data: () => ({ ...message({ messageId: 'msg_c' }), createdAt }) },
  ] });
  const repo = repository(fake);
  const page = await repo.getCanonicalMessagePage({
    conversationId: 'conv_test_01',
    limit: 2,
  });
  assert.deepEqual(page.messages.map((record) => record.messageId), ['msg_d', 'msg_c']);
  assert.deepEqual(fake.orderings, [['createdAt', 'desc'], ['documentId', 'desc']]);
  assert.equal(fake.requestedLimit, 3);
  assert.ok(page.nextCursor);
  assert.equal(decodeMessageCursor(page.nextCursor).documentId, 'msg_c');
  assert.deepEqual(fake.startAfterValues, undefined);

  const second = await repo.getCanonicalMessagePage({
    conversationId: 'conv_test_01',
    limit: 2,
    cursor: page.nextCursor,
  });
  assert.deepEqual(second.messages.map((record) => record.messageId), ['msg_b', 'msg_a']);
  assert.deepEqual(fake.startAfterValues, [createdAt, 'msg_c']);
  assert.equal(second.nextCursor, undefined);
  const allIds = [...page.messages, ...second.messages].map((record) => record.messageId);
  assert.deepEqual(allIds, ['msg_d', 'msg_c', 'msg_b', 'msg_a']);
  assert.equal(new Set(allIds).size, 4);
});

test('owner notification delta pages canonical messages chronologically without gaps or duplicates', async () => {
  const fake = createFakeDb({ queryDocuments: [
    { id: 'msg_c', data: () => ({ ...message({ messageId: 'msg_c' }), sequence: 3 }) },
    { id: 'msg_a', data: () => ({ ...message({ messageId: 'msg_a' }), sequence: 1 }) },
    { id: 'msg_d', data: () => ({ ...message({ messageId: 'msg_d' }), sequence: 4 }) },
    { id: 'msg_b', data: () => ({ ...message({ messageId: 'msg_b' }), sequence: 2 }) },
  ] });
  const repo = repository(fake);
  const first = await repo.getCanonicalMessageDeltaPage({ conversationId: 'conv_test_01', limit: 2, afterSequence: 0 });
  assert.deepEqual(first.messages.map((record) => record.messageId), ['msg_a', 'msg_b']);
  assert.equal(first.hasMore, true);
  assert.deepEqual(fake.orderings, [['sequence', 'asc'], ['documentId', 'asc']]);
  assert.equal(fake.requestedLimit, 3);

  const second = await repo.getCanonicalMessageDeltaPage({ conversationId: 'conv_test_01', limit: 2, afterSequence: 2 });
  assert.deepEqual(second.messages.map((record) => record.messageId), ['msg_c', 'msg_d']);
  assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.messages, ...second.messages].map((record) => record.messageId)).size, 4);
});

test('compatibility page deduplicates identical copies and reports conflicting same-ID records', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const canonicalPath = 'conversations/conv_test_01/messages';
  const legacyPath = `publicConversations/${'a'.repeat(64)}/messages`;
  const fake = createFakeDb({ queryDocumentsByPath: {
    [canonicalPath]: [{ id: 'msg_shared', data: () => ({
      messageId: 'msg_shared', conversationId: 'conv_test_01', senderType: 'visitor',
      message: 'canonical text', createdAt,
    }) }],
    [legacyPath]: [{ id: 'msg_shared', data: () => ({
      messageId: 'msg_shared', conversationId: 'conv_test_01', senderType: 'visitor',
      message: 'legacy text differs', createdAt,
    }) }],
  } });
  const page = await repository(fake).getCompatibleMessagePage({
    conversationId: 'conv_test_01', visitorTokenHash: 'a'.repeat(64), limit: 10,
  });
  assert.equal(page.messages.length, 1);
  assert.equal((page.messages[0] as { message?: string }).message, 'canonical text');
  assert.deepEqual(page.conflictMessageIds, ['msg_shared']);
});

test('rejects malformed canonical documents instead of falling back to legacy message text', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const fake = createFakeDb({ queryDocuments: [
    { id: 'msg_bad', data: () => ({
      messageId: 'msg_bad', conversationId: 'conv_test_01', senderType: 'visitor',
      message: 'legacy fallback must not be used', channel: 'web', createdAt, schemaVersion: 1,
    }) },
  ] });
  await assert.rejects(
    repository(fake).getCanonicalMessagePage({ conversationId: 'conv_test_01', limit: 10 }),
    assertRepositoryCode('TRANSACTION_FAILED'),
  );
});

test('rejects a message document whose conversationId differs from the requested conversation', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const fake = createFakeDb({ queryDocuments: [
    { id: 'msg_other', data: () => ({
      ...message({ messageId: 'msg_other', conversationId: 'conv_other' }), createdAt,
    }) },
  ] });
  await assert.rejects(
    repository(fake).getCanonicalMessagePage({ conversationId: 'conv_test_01', limit: 10 }),
    assertRepositoryCode('TRANSACTION_FAILED'),
  );
});

test('continues to return valid legacy message records', async () => {
  const createdAt = Timestamp.fromMillis(1_700_000_000_000);
  const fake = createFakeDb({ queryDocuments: [
    { id: 'msg_legacy', data: () => ({
      messageId: 'msg_legacy', conversationId: 'conv_test_01', senderType: 'visitor',
      message: 'Existing legacy message', createdAt, deliveryStatus: 'sent',
    }) },
  ] });
  const page = await repository(fake).getCanonicalMessagePage({
    conversationId: 'conv_test_01', limit: 10,
  });
  assert.deepEqual(page.messages, [{
    messageId: 'msg_legacy', conversationId: 'conv_test_01', senderType: 'visitor',
    message: 'Existing legacy message', deliveryStatus: 'sent', createdAt,
  }]);
});

test('maps pagination query errors to safe repository errors', async () => {
  const fake = createFakeDb({ queryError: new Error('private Firestore detail') });
  await assert.rejects(
    repository(fake).getCanonicalMessagePage({ conversationId: 'conv_test_01', limit: 10 }),
    (error: unknown) => error instanceof MessageRepositoryError &&
      error.code === 'TRANSACTION_FAILED' &&
      !error.message.includes('private Firestore detail'),
  );
});
