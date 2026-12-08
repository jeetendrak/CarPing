import { createHash } from 'node:crypto';

export const LOCAL_TEST_PAYMENT_PROJECT_ID = 'demo-carping-phase4';
export const LOCAL_TEST_FIRESTORE_EMULATOR = '127.0.0.1:8080';
export const LOCAL_TEST_AUTH_EMULATOR = '127.0.0.1:9099';

export const ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID =
  'demo-carping-idempotency-e2e';
export const ISOLATED_LOCAL_TEST_FIRESTORE_EMULATOR = '127.0.0.1:8180';
export const ISOLATED_LOCAL_TEST_AUTH_EMULATOR = '127.0.0.1:9199';

export const LOCAL_TEST_PAYMENT_PROFILES = [
  {
    projectId: LOCAL_TEST_PAYMENT_PROJECT_ID,
    firestoreEmulatorHost: LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: LOCAL_TEST_AUTH_EMULATOR,
  },
  {
    projectId: ISOLATED_LOCAL_TEST_PAYMENT_PROJECT_ID,
    firestoreEmulatorHost: ISOLATED_LOCAL_TEST_FIRESTORE_EMULATOR,
    authEmulatorHost: ISOLATED_LOCAL_TEST_AUTH_EMULATOR,
  },
] as const;

export interface LocalTestPaymentRuntime {
  nodeEnvironment?: string;
  carpingEnvironment?: string;
  projectId: string;
  firestoreEmulatorHost?: string;
  authEmulatorHost?: string;
  firestoreDatabaseId: string;
  adminFirestoreProjectId?: string;
  adminAuthProjectId?: string;
  firestore?: { listCollections(): Promise<unknown> };
  auth?: { getUser(uid: string): Promise<{ uid: string; emailVerified?: boolean }> };
}

export type LocalTestPaymentErrorCode =
  | 'LOCAL_TEST_PAYMENT_UNAVAILABLE'
  | 'LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE'
  | 'LOCAL_TEST_PAYMENT_AUTH_REQUIRED'
  | 'LOCAL_TEST_PAYMENT_TAG_UNAVAILABLE'
  | 'LOCAL_TEST_PAYMENT_TAG_CONFLICT';

export class LocalTestPaymentError extends Error {
  constructor(readonly code: LocalTestPaymentErrorCode) {
    super(code);
    this.name = 'LocalTestPaymentError';
  }
}

/**
 * The endpoint is mounted only for an explicitly listed development emulator.
 * Exact tuple matching intentionally rejects mixed and remote configurations.
 */
export function isLocalTestPaymentRuntime(runtime: LocalTestPaymentRuntime): boolean {
  const allowedProfile = LOCAL_TEST_PAYMENT_PROFILES.some((profile) =>
    runtime.projectId === profile.projectId &&
    runtime.firestoreEmulatorHost === profile.firestoreEmulatorHost &&
    runtime.authEmulatorHost === profile.authEmulatorHost
  );
  return runtime.nodeEnvironment === 'development' &&
    runtime.carpingEnvironment === 'development' &&
    allowedProfile &&
    runtime.firestoreDatabaseId === '(default)' &&
    runtime.adminFirestoreProjectId === runtime.projectId &&
    runtime.adminAuthProjectId === runtime.projectId &&
    Boolean(runtime.firestore) && Boolean(runtime.auth);
}

/** Checks actual Admin SDK connectivity on every payment request. */
export async function assertLocalTestPaymentRuntime(
  runtime: LocalTestPaymentRuntime,
  ownerUid: string,
): Promise<void> {
  if (!ownerUid) throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_AUTH_REQUIRED');
  if (!isLocalTestPaymentRuntime(runtime) || !runtime.firestore || !runtime.auth) {
    throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_UNAVAILABLE');
  }

  try {
    const [, authUser] = await Promise.all([
      runtime.firestore.listCollections(),
      runtime.auth.getUser(ownerUid),
    ]);
    if (authUser.uid !== ownerUid || authUser.emailVerified !== true) {
      throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_AUTH_REQUIRED');
    }
  } catch (error) {
    if (error instanceof LocalTestPaymentError) throw error;
    throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_EMULATOR_UNAVAILABLE');
  }
}

function stableDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function localTestOrderId(ownerUid: string, tagId: string): string {
  return `localtest_${stableDigest(`carping-local-test-order:v1\0${ownerUid}\0${tagId}`).slice(0, 40)}`;
}

export function localTestProviderOrderId(orderId: string): string {
  return `localtest_${stableDigest(`carping-local-test-provider-order:v1\0${orderId}`).slice(0, 40)}`;
}

export function localTestProviderPaymentId(orderId: string): string {
  return `localtest_${stableDigest(`carping-local-test-provider-payment:v1\0${orderId}`).slice(0, 40)}`;
}

export interface LocalTestQrTag {
  ownerId?: unknown;
  tagType?: unknown;
  paymentStatus?: unknown;
  status?: unknown;
  vehicleId?: unknown;
  orderId?: unknown;
  publicToken?: unknown;
  publicTokenHash?: unknown;
}

export function assertPendingLocalTestQr(
  tag: LocalTestQrTag | null,
  ownerUid: string,
  expectedOrderId: string,
): asserts tag is LocalTestQrTag & { vehicleId: string; publicTokenHash: string } {
  if (!tag || tag.ownerId !== ownerUid || tag.tagType !== 'digital') {
    throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_TAG_UNAVAILABLE');
  }
  if (
    tag.paymentStatus !== 'pending' ||
    !['temporarily_disabled', 'pending_activation'].includes(String(tag.status)) ||
    typeof tag.vehicleId !== 'string' || !tag.vehicleId ||
    typeof tag.publicToken !== 'string' || !tag.publicToken ||
    typeof tag.publicTokenHash !== 'string' || tag.publicTokenHash.length < 32 ||
    (tag.orderId !== undefined && tag.orderId !== expectedOrderId)
  ) {
    throw new LocalTestPaymentError('LOCAL_TEST_PAYMENT_TAG_UNAVAILABLE');
  }
}

export function isCompletedLocalTestQr(
  tag: LocalTestQrTag | null,
  order: Record<string, unknown> | null,
  ownerUid: string,
  expectedOrderId: string,
  expectedProviderOrderId: string,
  expectedProviderPaymentId: string,
): boolean {
  const localTestPayment = order?.localTestPayment as Record<string, unknown> | undefined;
  const shippingDetails = order?.shippingDetails as Record<string, unknown> | undefined;
  return Boolean(
    tag && order &&
    tag.ownerId === ownerUid && tag.tagType === 'digital' &&
    tag.paymentStatus === 'paid' && tag.status === 'active' &&
    tag.orderId === expectedOrderId &&
    order.userId === ownerUid && order.orderId === expectedOrderId &&
    order.paymentGatewayId === 'dev_test' &&
    order.selectedGateway === 'dev_test' &&
    order.paymentGatewayMode === 'sandbox' &&
    order.paymentStatus === 'paid' &&
    localTestPayment?.kind === 'carping-emulator-test-payment-v1' &&
    localTestPayment.synthetic === true &&
    localTestPayment.createdByUid === ownerUid &&
    typeof localTestPayment.tagId === 'string' &&
    shippingDetails?.targetTagId === localTestPayment.tagId &&
    order.verifiedProvider === 'dev_test' &&
    order.verifiedProviderOrderId === expectedProviderOrderId &&
    order.verifiedProviderPaymentId === expectedProviderPaymentId &&
    order.verifiedPaymentMode === 'test'
  );
}
