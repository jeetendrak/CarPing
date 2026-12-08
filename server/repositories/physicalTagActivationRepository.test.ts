import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPhysicalTagActivationRepository,
  type PhysicalTagActivationFirestorePort,
  type PhysicalTagActivationTransactionPort,
} from './physicalTagActivationRepository.ts';
import { hashActivationPin } from '../services/securityService.ts';

class FakeActivationFirestore implements PhysicalTagActivationFirestorePort {
  readonly records = new Map<string, Record<string, unknown>>();
  private readonly versions = new Map<string, number>();
  private commitTail: Promise<void> = Promise.resolve();

  runTransaction<T>(
    work: (transaction: PhysicalTagActivationTransactionPort) => Promise<T>,
  ): Promise<T> {
    return this.runTransactionWithRetries(work);
  }

  private async runTransactionWithRetries<T>(
    work: (transaction: PhysicalTagActivationTransactionPort) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const snapshot = new Map(
        Array.from(this.records, ([path, record]) => [path, { ...record }]),
      );
      const snapshotVersions = new Map(this.versions);
      const readVersions = new Map<string, number | undefined>();
      const writes: Array<{
        path: string;
        data: Record<string, unknown>;
        mergeFields?: string[];
      }> = [];
      let hasWritten = false;
      const transaction: PhysicalTagActivationTransactionPort = {
        get: async (path) => {
          assert.equal(hasWritten, false, 'transaction reads must precede writes');
          if (!readVersions.has(path)) {
            readVersions.set(path, snapshotVersions.get(path));
          }
          const record = snapshot.get(path);
          return record ? { ...record } : null;
        },
        set: (path, data, mergeFields) => {
          hasWritten = true;
          writes.push({ path, data: { ...data }, mergeFields });
        },
      };

      const value = await work(transaction);
      if (writes.length === 0) return value;

      const commit = this.commitTail.then(() => {
        const hasConflict = Array.from(readVersions).some(
          ([path, version]) => this.versions.get(path) !== version,
        );
        if (hasConflict) return false;

        for (const write of writes) {
          const current = this.records.get(write.path) || {};
          const next = write.mergeFields
            ? {
              ...current,
              ...Object.fromEntries(
                write.mergeFields.map((field) => [field, write.data[field]]),
              ),
            }
            : write.data;
          this.records.set(write.path, next);
          this.versions.set(write.path, (this.versions.get(write.path) || 0) + 1);
        }
        return true;
      });
      this.commitTail = commit.then(() => undefined, () => undefined);
      if (await commit) return value;
    }

    throw new Error('test transaction exceeded its retry limit');
  }
}

test('concurrent physical tag activation attempts produce one consistent fulfillment', async () => {
  const firestore = new FakeActivationFirestore();
  const repository = createPhysicalTagActivationRepository(firestore);
  const tagId = 'tag_concurrent_activation';
  const ownerId = 'owner_concurrent_activation';
  const publicTokenHash = 'c'.repeat(64);
  const pin = 'ABCD2345EFGH';
  const salt = 'activation-test-salt';

  firestore.records.set(`qrTags/${tagId}`, {
    tagId,
    publicTokenHash,
    ownerId,
    status: 'pending_activation',
    tagType: 'physical_car',
  });
  firestore.records.set(`tagActivationCredentials/${tagId}`, {
    tagId,
    pinSalt: salt,
    activationPinHash: hashActivationPin(pin, salt, 1),
    pinHashVersion: 1,
    failedAttempts: 0,
    status: 'pending',
  });
  firestore.records.set(`tagRouting/${tagId}`, {
    tagId,
    ownerId,
    status: 'pending_activation',
  });
  firestore.records.set('vehicles/vehicle_one', {
    ownerId,
    vehicleType: 'car',
    brand: 'CarPing',
    model: 'One',
  });
  firestore.records.set('vehicles/vehicle_two', {
    ownerId,
    vehicleType: 'car',
    brand: 'CarPing',
    model: 'Two',
  });

  const activate = (vehicleId: string, auditId: string) => repository.activate({
    tagId,
    vehicleId,
    userId: ownerId,
    activationPin: pin,
    auditId,
    usedAt: '2026-01-01T00:00:00.000Z',
    isBootstrappedAdmin: false,
  });

  const results = await Promise.all([
    activate('vehicle_one', 'audit_one'),
    activate('vehicle_two', 'audit_two'),
  ]);
  const winnerIndex = results.findIndex((result) => result.kind === 'activated');
  assert.notEqual(winnerIndex, -1);
  assert.equal(results.filter((result) => result.kind === 'activated').length, 1);
  assert.equal(results[1 - winnerIndex].kind, 'tag_not_pending');

  const winningVehicleId = winnerIndex === 0 ? 'vehicle_one' : 'vehicle_two';
  const tag = firestore.records.get(`qrTags/${tagId}`);
  const credential = firestore.records.get(`tagActivationCredentials/${tagId}`);
  const routing = firestore.records.get(`tagRouting/${tagId}`);
  const publicIndex = firestore.records.get(`publicTagIndex/${publicTokenHash}`);

  assert.equal(tag?.status, 'active');
  assert.equal(tag?.ownerId, ownerId);
  assert.equal(tag?.vehicleId, winningVehicleId);
  assert.equal(credential?.status, 'used');
  assert.equal(credential?.usedBy, ownerId);
  assert.equal(routing?.status, 'active');
  assert.equal(routing?.ownerId, ownerId);
  assert.equal(routing?.vehicleId, winningVehicleId);
  assert.equal(publicIndex?.status, 'active');
  assert.equal(publicIndex?.vehicleId, winningVehicleId);
  assert.equal(
    Array.from(firestore.records.keys()).filter((path) => path.startsWith('auditLogs/')).length,
    1,
  );
});

test('physical tag activation rechecks tag and vehicle ownership transactionally', async () => {
  const firestore = new FakeActivationFirestore();
  const repository = createPhysicalTagActivationRepository(firestore);
  const tagId = 'tag_reserved_owner';
  const pin = 'ABCD2345EFGH';
  const salt = 'activation-test-salt';

  firestore.records.set(`qrTags/${tagId}`, {
    tagId,
    publicTokenHash: 'd'.repeat(64),
    ownerId: 'owner_one',
    status: 'pending_activation',
  });
  firestore.records.set(`tagActivationCredentials/${tagId}`, {
    tagId,
    pinSalt: salt,
    activationPinHash: hashActivationPin(pin, salt, 1),
    pinHashVersion: 1,
    failedAttempts: 0,
    status: 'pending',
  });
  firestore.records.set(`tagRouting/${tagId}`, {
    tagId,
    ownerId: 'owner_one',
    status: 'pending_activation',
  });
  firestore.records.set('vehicles/vehicle_other_owner', { ownerId: 'owner_two' });

  const tagOwnerMismatch = await repository.activate({
    tagId,
    vehicleId: 'vehicle_other_owner',
    userId: 'owner_two',
    activationPin: pin,
    auditId: 'audit_tag_owner_mismatch',
    usedAt: '2026-01-01T00:00:00.000Z',
    isBootstrappedAdmin: false,
  });
  const vehicleOwnerMismatch = await repository.activate({
    tagId,
    vehicleId: 'vehicle_other_owner',
    userId: 'owner_one',
    activationPin: pin,
    auditId: 'audit_vehicle_owner_mismatch',
    usedAt: '2026-01-01T00:00:00.000Z',
    isBootstrappedAdmin: false,
  });

  assert.deepEqual(tagOwnerMismatch, { kind: 'vehicle_not_owned' });
  assert.deepEqual(vehicleOwnerMismatch, { kind: 'vehicle_not_owned' });
  assert.equal(firestore.records.get(`qrTags/${tagId}`)?.status, 'pending_activation');
  assert.equal(firestore.records.get(`tagActivationCredentials/${tagId}`)?.status, 'pending');
  assert.equal(firestore.records.get(`tagRouting/${tagId}`)?.ownerId, 'owner_one');
  assert.equal(firestore.records.has('auditLogs/audit_tag_owner_mismatch'), false);
  assert.equal(firestore.records.has('auditLogs/audit_vehicle_owner_mismatch'), false);
});

test('concurrent incorrect PIN attempts increment failures transactionally and enforce lockout', async () => {
  const firestore = new FakeActivationFirestore();
  const repository = createPhysicalTagActivationRepository(firestore);
  const tagId = 'tag_concurrent_bad_pin';
  const ownerId = 'owner_concurrent_bad_pin';
  const publicTokenHash = 'e'.repeat(64);
  const correctPin = 'ABCD2345EFGH';
  const incorrectPin = 'ZZZZ2345EFGH';
  const salt = 'activation-test-salt';

  firestore.records.set(`qrTags/${tagId}`, {
    tagId,
    publicTokenHash,
    ownerId,
    status: 'pending_activation',
    tagType: 'physical_car',
  });

  firestore.records.set(`tagActivationCredentials/${tagId}`, {
    tagId,
    pinSalt: salt,
    activationPinHash: hashActivationPin(correctPin, salt, 1),
    pinHashVersion: 1,
    failedAttempts: 0,
    status: 'pending',
  });

  firestore.records.set(`tagRouting/${tagId}`, {
    tagId,
    ownerId,
    status: 'pending_activation',
  });

  firestore.records.set('vehicles/vehicle_bad_pin', {
    ownerId,
    vehicleType: 'car',
    brand: 'CarPing',
    model: 'Test',
  });

  const attemptActivation = (auditId: string) => repository.activate({
    tagId,
    vehicleId: 'vehicle_bad_pin',
    userId: ownerId,
    activationPin: incorrectPin,
    auditId,
    usedAt: '2026-01-01T00:00:00.000Z',
    isBootstrappedAdmin: false,
  });

  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      attemptActivation(`audit_bad_pin_${index + 1}`),
    ),
  );

  assert.equal(
    concurrentResults.filter((result) => result.kind === 'incorrect_pin').length,
    5,
    'all five concurrent incorrect PIN attempts should be rejected',
  );

  const credentialPath = `tagActivationCredentials/${tagId}`;
  const credentialAfterConcurrentAttempts = firestore.records.get(credentialPath);

  assert.equal(credentialAfterConcurrentAttempts?.failedAttempts, 5);
  assert.equal(credentialAfterConcurrentAttempts?.status, 'pending');

  const sixthAttempt = await attemptActivation('audit_bad_pin_sixth');

  assert.deepEqual(sixthAttempt, { kind: 'locked' });

  const finalCredential = firestore.records.get(credentialPath);
  const finalTag = firestore.records.get(`qrTags/${tagId}`);
  const finalRouting = firestore.records.get(`tagRouting/${tagId}`);

  assert.equal(finalCredential?.failedAttempts, 5);
  assert.equal(finalCredential?.status, 'pending');
  assert.equal(finalTag?.status, 'pending_activation');
  assert.equal(finalTag?.ownerId, ownerId);
  assert.equal(finalRouting?.status, 'pending_activation');
  assert.equal(finalRouting?.ownerId, ownerId);
  assert.equal(
    Array.from(firestore.records.keys()).filter((path) => path.startsWith('auditLogs/')).length,
    0,
  );
});
