import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  hasActivationPinAttemptsRemaining,
  isActivationCredentialPending,
  verifyActivationPinHash,
} from '../services/securityService.ts';

export interface PhysicalTagActivationTransactionPort {
  get(path: string): Promise<Record<string, unknown> | null>;
  set(path: string, data: Record<string, unknown>, mergeFields?: string[]): void;
}

export interface PhysicalTagActivationFirestorePort {
  runTransaction<T>(
    work: (transaction: PhysicalTagActivationTransactionPort) => Promise<T>,
  ): Promise<T>;
}

export interface PhysicalTagActivationInput {
  tagId: string;
  vehicleId: string;
  userId: string;
  activationPin: string;
  auditId: string;
  usedAt: string;
  isBootstrappedAdmin: boolean;
}

export type PhysicalTagActivationResult =
  | { kind: 'activated' }
  | { kind: 'not_found' }
  | { kind: 'vehicle_not_owned' }
  | { kind: 'tag_not_pending'; tagStatus: string }
  | { kind: 'credential_not_pending'; credentialStatus: string }
  | { kind: 'locked' }
  | { kind: 'invalid_pin_length' }
  | { kind: 'unsupported_pin_hash_version' }
  | { kind: 'incorrect_pin'; remainingAttempts: number };

export function createPhysicalTagActivationRepository(
  firestore: PhysicalTagActivationFirestorePort,
) {
  return {
    activate(input: PhysicalTagActivationInput): Promise<PhysicalTagActivationResult> {
      return firestore.runTransaction(async (transaction) => {
        const [tag, credential, vehicle, routing] = await Promise.all([
          transaction.get(`qrTags/${input.tagId}`),
          transaction.get(`tagActivationCredentials/${input.tagId}`),
          transaction.get(`vehicles/${input.vehicleId}`),
          transaction.get(`tagRouting/${input.tagId}`),
        ]);

        if (!tag || !credential) return { kind: 'not_found' };
        if (!vehicle) return { kind: 'vehicle_not_owned' };

        const reservedOwners = [tag.ownerId, routing?.ownerId].filter(
          (ownerId) => ownerId !== undefined && ownerId !== null && ownerId !== '',
        );
        const requiresAdmin =
          vehicle.ownerId !== input.userId ||
          reservedOwners.some((ownerId) => ownerId !== input.userId);
        const adminDocument = requiresAdmin && !input.isBootstrappedAdmin
          ? await transaction.get(`admins/${input.userId}`)
          : null;
        const isAdmin = input.isBootstrappedAdmin || adminDocument !== null;

        if (requiresAdmin && !isAdmin) return { kind: 'vehicle_not_owned' };

        if (tag.status !== 'pending_activation') {
          return { kind: 'tag_not_pending', tagStatus: String(tag.status) };
        }
        if (routing?.status && routing.status !== 'pending_activation') {
          return { kind: 'tag_not_pending', tagStatus: String(routing.status) };
        }
        if (!isActivationCredentialPending(credential.status)) {
          return {
            kind: 'credential_not_pending',
            credentialStatus: String(credential.status),
          };
        }

        const attempts = Number(credential.failedAttempts || 0);
        if (!hasActivationPinAttemptsRemaining(attempts)) return { kind: 'locked' };
        if (input.activationPin.length < 8) return { kind: 'invalid_pin_length' };

        const pinHashVersion =
          credential.pinHashVersion === undefined ? 1 : credential.pinHashVersion;
        if (pinHashVersion !== 1 && pinHashVersion !== 2) {
          return { kind: 'unsupported_pin_hash_version' };
        }

        const pinMatches = verifyActivationPinHash(
          input.activationPin,
          String(credential.pinSalt),
          String(credential.activationPinHash),
          pinHashVersion,
        );

        if (!pinMatches) {
          const nextAttempts = attempts + 1;
          transaction.set(
            `tagActivationCredentials/${input.tagId}`,
            {
              failedAttempts: nextAttempts,
              updatedAt: FieldValue.serverTimestamp(),
            },
            ['failedAttempts', 'updatedAt'],
          );
          return {
            kind: 'incorrect_pin',
            remainingAttempts: Math.max(0, 5 - nextAttempts),
          };
        }

        const publicTokenHash = String(tag.publicTokenHash);
        const publicSettings =
          (vehicle.publicDisplaySettings as Record<string, unknown> | null) || {};

        transaction.set(
          `tagActivationCredentials/${input.tagId}`,
          {
            status: 'used',
            usedBy: input.userId,
            usedAt: input.usedAt,
            updatedAt: FieldValue.serverTimestamp(),
          },
          ['status', 'usedBy', 'usedAt', 'updatedAt'],
        );
        transaction.set(
          `qrTags/${input.tagId}`,
          {
            status: 'active',
            ownerId: input.userId,
            vehicleId: input.vehicleId,
            activatedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          ['status', 'ownerId', 'vehicleId', 'activatedAt', 'updatedAt'],
        );
        transaction.set(`publicTagIndex/${publicTokenHash}`, {
          publicTokenHash,
          tagId: input.tagId,
          vehicleId: input.vehicleId,
          ...(vehicle.organizationId
            ? { organizationId: String(vehicle.organizationId) }
            : {}),
          vehicleType: String(vehicle.vehicleType || 'car'),
          brand: String(vehicle.brand || ''),
          model: String(vehicle.model || ''),
          colour: String(vehicle.colour || ''),
          publicDescription: String(vehicle.description || ''),
          status: 'active',
          allowAnonymousMessages: publicSettings.allowAnonymousMessages !== false,
          allowMaskedCalls: publicSettings.allowMaskedCalls === true,
          allowEmergency: publicSettings.allowEmergency !== false,
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.set(`tagRouting/${input.tagId}`, {
          tagId: input.tagId,
          ownerId: input.userId,
          vehicleId: input.vehicleId,
          ...(vehicle.organizationId
            ? { organizationId: String(vehicle.organizationId) }
            : {}),
          status: 'active',
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.set(`auditLogs/${input.auditId}`, {
          auditId: input.auditId,
          actorId: input.userId,
          action: 'PHYSICAL_TAG_ACTIVATED',
          entityType: 'qrTag',
          entityId: input.tagId,
          details: { vehicleId: input.vehicleId },
          timestamp: FieldValue.serverTimestamp(),
        });

        return { kind: 'activated' };
      });
    },
  };
}

export function createPhysicalTagActivationRepositoryForAdminDb(db: Firestore) {
  return createPhysicalTagActivationRepository({
    runTransaction: (work) =>
      db.runTransaction((transaction) =>
        work({
          get: async (path) => {
            const snapshot = await transaction.get(db.doc(path));
            return snapshot.exists
              ? (snapshot.data() as Record<string, unknown>)
              : null;
          },
          set: (path, data, mergeFields) => {
            const reference = db.doc(path);
            if (mergeFields) {
              transaction.set(reference, data, { mergeFields });
            } else {
              transaction.set(reference, data);
            }
          },
        }),
      ),
  });
}
