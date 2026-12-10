import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { parseFirestoreRulesEmulatorHost } from './firestoreRulesEmulatorGuard.ts';

let testEnvironment: RulesTestEnvironment | undefined;

function environment(): RulesTestEnvironment {
  if (!testEnvironment) throw new Error('Firestore rules test environment is not initialized.');
  return testEnvironment;
}

function buyerDb() {
  return environment().authenticatedContext('buyer_rules_01', {
    email: 'buyer@example.com',
    email_verified: true,
  }).firestore();
}

function baseOrder(orderId: string, paymentStatus: 'pending' | 'paid' = 'pending') {
  return {
    orderId,
    userId: 'buyer_rules_01',
    items: [{
      productId: 'prod_digital_qr',
      name: 'Digital QR',
      tagType: 'digital',
      tagCount: 1,
      quantity: 1,
      unitPriceInr: 149,
    }],
    subtotal: 149,
    shippingFee: 0,
    discountAmount: 0,
    totalAmount: 149,
    currency: 'INR',
    selectedGateway: 'razorpay',
    paymentStatus,
    fulfilmentStatus: paymentStatus === 'paid' ? 'delivered' : 'pending',
    invoiceNumber: 'CP-2026-RULES',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

function digitalTag(tagId: string, orderId?: string) {
  return {
    tagId,
    publicToken: 'rules-public-token',
    publicTokenHash: 'd'.repeat(64),
    ownerId: 'buyer_rules_01',
    ...(orderId ? { orderId } : {}),
    paymentStatus: 'pending',
    tagType: 'digital',
    status: 'temporarily_disabled',
    scanCount: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

async function seedDocument(collectionName: string, documentId: string, data: Record<string, unknown>) {
  await environment().withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), collectionName, documentId), data);
  });
}

before(async () => {
  const emulatorAddress = parseFirestoreRulesEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST);
  const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-carping-rules';
  if (!projectId.startsWith('demo-')) throw new Error('Rules tests require an isolated demo-* project ID.');

  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: emulatorAddress.host,
      port: emulatorAddress.port,
      rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'),
    },
  });
});

beforeEach(async () => environment().clearFirestore());
after(async () => testEnvironment?.cleanup());


test('ordinary Admin browser cannot create, update, or delete payment gateway settings', async () => {
  const uid = 'admin_rules_gateway_settings_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  const settingsRef = doc(adminDb, 'applicationSettings', 'payment_gateways');

  await assertFails(setDoc(settingsRef, {
    activeGateway: 'cashfree',
    updatedAt: serverTimestamp(),
  }));

  await seedDocument('applicationSettings', 'payment_gateways', {
    activeGateway: 'razorpay',
    updatedAt: Timestamp.now(),
  });
  await assertFails(updateDoc(settingsRef, {
    activeGateway: 'cashfree',
    updatedAt: serverTimestamp(),
  }));
  await assertFails(deleteDoc(settingsRef));
});

test('Super Admin browser cannot create, update, or delete payment gateway settings', async () => {
  const uid = 'super_admin_rules_gateway_settings_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'super-admin@example.com',
    role: 'super_admin',
    createdAt: Timestamp.now(),
  });
  const superAdminDb = environment().authenticatedContext(uid, {
    email: 'super-admin@example.com', email_verified: true,
  }).firestore();
  const settingsRef = doc(superAdminDb, 'applicationSettings', 'payment_gateways');

  await assertFails(setDoc(settingsRef, {
    activeGateway: 'cashfree',
    updatedAt: serverTimestamp(),
  }));

  await seedDocument('applicationSettings', 'payment_gateways', {
    activeGateway: 'razorpay',
    updatedAt: Timestamp.now(),
  });
  await assertFails(updateDoc(settingsRef, {
    activeGateway: 'cashfree',
    updatedAt: serverTimestamp(),
  }));
  await assertFails(deleteDoc(settingsRef));
});

test('verified customer cannot create a pending order directly through Firestore', async () => {
  const orderId = 'ord_rules_client_create_01';
  await assertFails(setDoc(doc(buyerDb(), 'orders', orderId), {
    ...baseOrder(orderId),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('verified customer cannot mark their own pending order as paid', async () => {
  const orderId = 'ord_rules_customer_paid_01';
  await seedDocument('orders', orderId, baseOrder(orderId));
  const db = buyerDb();
  await assertFails(updateDoc(doc(db, 'orders', orderId), {
    paymentStatus: 'paid',
    fulfilmentStatus: 'delivered',
    updatedAt: serverTimestamp(),
  }));
});

test('ordinary Admin browser session cannot mark an order as paid', async () => {
  const orderId = 'ord_rules_admin_paid_01';
  await seedDocument('orders', orderId, baseOrder(orderId));
  await seedDocument('admins', 'admin_rules_01', {
    userId: 'admin_rules_01',
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  const adminDb = environment().authenticatedContext('admin_rules_01', {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  await assertFails(updateDoc(doc(adminDb, 'orders', orderId), {
    paymentStatus: 'paid',
    fulfilmentStatus: 'delivered',
    updatedAt: serverTimestamp(),
  }));
});

test('Super Admin browser session also cannot directly mark an order as paid', async () => {
  const orderId = 'ord_rules_super_admin_paid_01';
  await seedDocument('orders', orderId, baseOrder(orderId));
  await seedDocument('admins', 'super_admin_rules_01', {
    userId: 'super_admin_rules_01',
    email: 'super-admin@example.com',
    role: 'super_admin',
    createdAt: Timestamp.now(),
  });
  const superAdminDb = environment().authenticatedContext('super_admin_rules_01', {
    email: 'super-admin@example.com', email_verified: true,
  }).firestore();
  await assertFails(updateDoc(doc(superAdminDb, 'orders', orderId), {
    paymentStatus: 'paid',
    fulfilmentStatus: 'delivered',
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot mark a physical-tag PIN credential as used from the browser', async () => {
  const tagId = 'tag_rules_pin_client_bypass_01';
  await seedDocument('tagActivationCredentials', tagId, {
    tagId,
    pinSalt: 'server-only-salt',
    activationPinHash: 'a'.repeat(64),
    status: 'pending',
    failedAttempts: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  const db = buyerDb();
  await assertFails(updateDoc(doc(db, 'tagActivationCredentials', tagId), {
    status: 'used',
    usedBy: 'buyer_rules_01',
    usedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('no client role can read a physical-tag PIN credential document', async () => {
  const tagId = 'tag_rules_pin_read_private_01';
  await seedDocument('tagActivationCredentials', tagId, {
    tagId,
    pinSalt: 'server-only-salt',
    activationPinHash: 'a'.repeat(64),
    status: 'pending',
    failedAttempts: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  await seedDocument('admins', 'super_admin_rules_pin_read_01', {
    userId: 'super_admin_rules_pin_read_01',
    email: 'super-admin@example.com',
    role: 'super_admin',
    createdAt: Timestamp.now(),
  });
  await assertFails(getDoc(doc(buyerDb(), 'tagActivationCredentials', tagId)));
  const superAdminDb = environment().authenticatedContext('super_admin_rules_pin_read_01', {
    email: 'super-admin@example.com', email_verified: true,
  }).firestore();
  await assertFails(getDoc(doc(superAdminDb, 'tagActivationCredentials', tagId)));
});

test('ordinary Admin browser cannot create a PIN credential even in pending state', async () => {
  await seedDocument('admins', 'admin_rules_pin_create_01', {
    userId: 'admin_rules_pin_create_01',
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  const adminDb = environment().authenticatedContext('admin_rules_pin_create_01', {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  await assertFails(setDoc(doc(adminDb, 'tagActivationCredentials', 'tag_rules_pin_admin_create_01'), {
    tagId: 'tag_rules_pin_admin_create_01',
    pinSalt: 'server-only-salt',
    activationPinHash: 'b'.repeat(64),
    status: 'pending',
    failedAttempts: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('ordinary Admin browser cannot publish an unassigned physical inventory route', async () => {
  await seedDocument('admins', 'admin_rules_inventory_01', {
    userId: 'admin_rules_inventory_01',
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  const adminDb = environment().authenticatedContext('admin_rules_inventory_01', {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  const tagId = 'tag_rules_inventory_pending_01';
  const tokenHash = 'e'.repeat(64);
  const batch = writeBatch(adminDb);
  batch.set(doc(adminDb, 'qrTags', tagId), {
    tagId,
    publicToken: 'inventory-token',
    publicTokenHash: tokenHash,
    tagType: 'physical_car',
    status: 'pending_activation',
    scanCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(adminDb, 'publicTagIndex', tokenHash), {
    publicTokenHash: tokenHash,
    tagId,
    status: 'pending_activation',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  });
  await assertFails(batch.commit());
});

test('ordinary Admin cannot create an already-used physical-tag PIN credential', async () => {
  await seedDocument('admins', 'admin_rules_pin_create_01', {
    userId: 'admin_rules_pin_create_01',
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  const adminDb = environment().authenticatedContext('admin_rules_pin_create_01', {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  await assertFails(setDoc(doc(adminDb, 'tagActivationCredentials', 'tag_rules_pin_admin_create_01'), {
    tagId: 'tag_rules_pin_admin_create_01',
    pinSalt: 'server-only-salt',
    activationPinHash: 'b'.repeat(64),
    status: 'used',
    usedBy: 'admin_rules_pin_create_01',
    usedAt: serverTimestamp(),
    failedAttempts: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot create a payment ledger record even for an existing paid order', async () => {
  const orderId = 'ord_rules_fake_payment_01';
  await seedDocument('orders', orderId, baseOrder(orderId, 'paid'));
  const db = buyerDb();
  await assertFails(setDoc(doc(db, 'payments', 'rp_fake_payment_rules_01'), {
    paymentId: 'rp_fake_payment_rules_01',
    orderId,
    userId: 'buyer_rules_01',
    provider: 'razorpay',
    providerOrderId: 'order_provider_rules_01',
    providerPaymentId: 'pay_provider_fake_01',
    amount: 149,
    currency: 'INR',
    status: 'captured',
    mode: 'test',
    verifiedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
  }));
});

test('browser clients cannot read or create payment webhook replay receipts', async () => {
  const eventRef = doc(buyerDb(), 'paymentWebhookEvents', 'a'.repeat(64));
  await assertFails(getDoc(eventRef));
  await assertFails(setDoc(eventRef, {
    provider: 'razorpay',
    eventType: 'payment.captured',
    orderId: 'order_rules_01',
  }));
});

test('anonymous conversation reads and writes fail closed when chat or per-tag messaging is disabled', async () => {
  const publicTokenHash = 'b'.repeat(64);
  const globalAlertId = 'alert_chat_flag_disabled';
  const tagAlertId = 'alert_tag_chat_disabled';
  const globalConversationId = 'conv_chat_flag_disabled';
  const tagConversationId = 'conv_tag_chat_disabled';
  const globalVisitorHash = 'c'.repeat(64);
  const tagVisitorHash = 'd'.repeat(64);
  await seedDocument('applicationSettings', 'feature_flags', { flags: { anonymousChat: false } });
  await seedDocument('qrTags', 'tag_chat_global', { tagId: 'tag_chat_global', publicTokenHash });
  await seedDocument('qrTags', 'tag_chat_per_tag', { tagId: 'tag_chat_per_tag', publicTokenHash: 'e'.repeat(64) });
  await seedDocument('publicTagIndex', publicTokenHash, {
    publicTokenHash, tagId: 'tag_chat_global', allowAnonymousMessages: true,
  });
  await seedDocument('publicTagIndex', 'e'.repeat(64), {
    publicTokenHash: 'e'.repeat(64), tagId: 'tag_chat_per_tag', allowAnonymousMessages: false,
  });
  await seedDocument('alerts', globalAlertId, { alertId: globalAlertId, tagId: 'tag_chat_global' });
  await seedDocument('alerts', tagAlertId, { alertId: tagAlertId, tagId: 'tag_chat_per_tag' });
  await seedDocument('publicConversations', globalVisitorHash, {
    visitorTokenHash: globalVisitorHash, conversationId: globalConversationId,
    alertId: globalAlertId, status: 'waiting_for_owner',
  });
  await seedDocument('publicConversations', tagVisitorHash, {
    visitorTokenHash: tagVisitorHash, conversationId: tagConversationId,
    alertId: tagAlertId, status: 'waiting_for_owner',
  });
  await assertFails(getDoc(doc(buyerDb(), 'publicConversations', globalVisitorHash)));
  await assertFails(setDoc(doc(buyerDb(), 'publicConversations', globalVisitorHash, 'messages', 'msg_blocked'), {
    messageId: 'msg_blocked', conversationId: globalConversationId, senderType: 'visitor',
    message: 'Should be denied', createdAt: serverTimestamp(),
  }));

  await seedDocument('applicationSettings', 'feature_flags', { flags: { anonymousChat: true } });
  await assertFails(getDoc(doc(buyerDb(), 'publicConversations', tagVisitorHash)));
  await assertFails(setDoc(doc(buyerDb(), 'publicConversations', tagVisitorHash, 'messages', 'msg_tag_blocked'), {
    messageId: 'msg_tag_blocked', conversationId: tagConversationId, senderType: 'visitor',
    message: 'Per-tag setting should deny this message.', createdAt: serverTimestamp(),
  }));
});

test('anonymous conversation fallback remains permitted when global and tag settings allow it', async () => {
  const publicTokenHash = 'f'.repeat(64);
  const alertId = 'alert_chat_allowed';
  const tagId = 'tag_chat_allowed';
  const visitorHash = 'a'.repeat(64);
  const conversationId = 'conv_chat_allowed';
  await seedDocument('applicationSettings', 'feature_flags', { flags: { anonymousChat: true } });
  await seedDocument('qrTags', tagId, { tagId, publicTokenHash });
  await seedDocument('publicTagIndex', publicTokenHash, {
    publicTokenHash, tagId, allowAnonymousMessages: true,
  });
  await seedDocument('alerts', alertId, { alertId, tagId });

  const visitorDb = buyerDb();
  await assertSucceeds(setDoc(doc(visitorDb, 'publicConversations', visitorHash), {
    visitorTokenHash: visitorHash,
    conversationId,
    alertId,
    status: 'waiting_for_owner',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(setDoc(doc(visitorDb, 'publicConversations', visitorHash, 'messages', 'msg_allowed'), {
    messageId: 'msg_allowed',
    conversationId,
    senderType: 'visitor',
    message: 'Allowed while anonymous chat is enabled.',
    createdAt: serverTimestamp(),
  }));
});

test('customer cannot create a paid QR tag linked to a paid order', async () => {
  const orderId = 'ord_rules_paid_tag_create_01';
  await seedDocument('orders', orderId, baseOrder(orderId, 'paid'));
  const db = buyerDb();
  await assertFails(setDoc(doc(db, 'qrTags', 'tag_rules_fake_paid_01'), {
    ...digitalTag('tag_rules_fake_paid_01', orderId),
    paymentStatus: 'paid',
    status: 'pending_activation',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot change an existing QR tag payment status to paid', async () => {
  const tagId = 'tag_rules_fake_paid_02';
  await seedDocument('qrTags', tagId, digitalTag(tagId));
  const db = buyerDb();
  await assertFails(updateDoc(doc(db, 'qrTags', tagId), {
    paymentStatus: 'paid',
    status: 'active',
    vehicleId: 'veh_rules_paid_01',
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot link an unpaid QR tag to a paid order', async () => {
  const orderId = 'ord_rules_link_tamper_01';
  const tagId = 'tag_rules_link_tamper_01';
  await seedDocument('orders', orderId, baseOrder(orderId, 'paid'));
  await seedDocument('qrTags', tagId, digitalTag(tagId));
  const db = buyerDb();
  await assertFails(updateDoc(doc(db, 'qrTags', tagId), {
    orderId,
    status: 'active',
    vehicleId: 'veh_rules_link_tamper_01',
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot activate a paid physical sticker without a consumed PIN credential', async () => {
  const tagId = 'tag_rules_physical_pin_required_01';
  await seedDocument('qrTags', tagId, {
    tagId,
    publicToken: 'physical-public-token',
    publicTokenHash: 'f'.repeat(64),
    ownerId: 'buyer_rules_01',
    paymentStatus: 'paid',
    tagType: 'physical_car',
    status: 'pending_activation',
    scanCount: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  await seedDocument('tagActivationCredentials', tagId, {
    tagId,
    pinSalt: 'server-only-salt',
    activationPinHash: 'a'.repeat(64),
    status: 'pending',
    failedAttempts: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  const db = buyerDb();
  await assertFails(updateDoc(doc(db, 'qrTags', tagId), {
    vehicleId: 'veh_rules_physical_pin_required_01',
    status: 'active',
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot publish an active route without a paid active QR tag', async () => {
  const tagId = 'tag_rules_route_unpaid_01';
  await seedDocument('qrTags', tagId, digitalTag(tagId));
  const db = buyerDb();
  await assertFails(setDoc(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: 'buyer_rules_01',
    vehicleId: 'veh_rules_route_01',
    status: 'active',
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot publish an active public index without a paid active QR tag', async () => {
  const tagId = 'tag_rules_index_unpaid_01';
  const tokenHash = 'e'.repeat(64);
  await seedDocument('qrTags', tagId, { ...digitalTag(tagId), publicTokenHash: tokenHash });
  const db = buyerDb();
  await assertFails(setDoc(doc(db, 'publicTagIndex', tokenHash), {
    publicTokenHash: tokenHash,
    tagId,
    status: 'active',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  }));
});

test('customer can create an unpaid disabled Digital QR tag with matching inactive route records', async () => {
  const db = buyerDb();
  const tagId = 'tag_rules_unpaid_allowed_01';
  const tokenHash = 'c'.repeat(64);
  const batch = writeBatch(db);
  batch.set(doc(db, 'qrTags', tagId), {
    ...digitalTag(tagId),
    publicTokenHash: tokenHash,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'publicTagIndex', tokenHash), {
    publicTokenHash: tokenHash,
    tagId,
    status: 'temporarily_disabled',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: 'buyer_rules_01',
    status: 'temporarily_disabled',
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());
});

test('customer cannot link a Digital QR tag to another user’s vehicle while inactive', async () => {
  const tagId = 'tag_rules_foreign_vehicle_inactive_01';
  const foreignVehicleId = 'veh_rules_foreign_owner_01';
  await seedDocument('vehicles', foreignVehicleId, {
    vehicleId: foreignVehicleId, ownerId: 'another_user_01',
  });
  await seedDocument('qrTags', tagId, digitalTag(tagId));

  await assertFails(updateDoc(doc(buyerDb(), 'qrTags', tagId), {
    vehicleId: foreignVehicleId,
    updatedAt: serverTimestamp(),
  }));
});

test('customer cannot publish a route with a vehicle different from the QR tag owner', async () => {
  const tagId = 'tag_rules_foreign_route_01';
  const tokenHash = 'b'.repeat(64);
  const foreignVehicleId = 'veh_rules_foreign_route_01';
  await seedDocument('vehicles', foreignVehicleId, {
    vehicleId: foreignVehicleId, ownerId: 'another_user_02',
  });
  await seedDocument('qrTags', tagId, { ...digitalTag(tagId), publicTokenHash: tokenHash });

  await assertFails(setDoc(doc(buyerDb(), 'publicTagIndex', tokenHash), {
    publicTokenHash: tokenHash,
    tagId,
    vehicleId: foreignVehicleId,
    status: 'temporarily_disabled',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  }));
});

test('customer can attach a paid-order Digital QR tag and publish its route atomically', async () => {
  const orderId = 'ord_rules_paid_tag_attach_01';
  const tagId = 'tag_rules_paid_attach_01';
  const tokenHash = 'd'.repeat(64);
  await seedDocument('orders', orderId, baseOrder(orderId, 'paid'));
  await seedDocument('vehicles', 'veh_rules_paid_attach_01', {
    vehicleId: 'veh_rules_paid_attach_01', ownerId: 'buyer_rules_01',
  });
  await seedDocument('qrTags', tagId, { ...digitalTag(tagId, orderId), publicTokenHash: tokenHash });
  await seedDocument('publicTagIndex', tokenHash, {
    publicTokenHash: tokenHash,
    tagId,
    status: 'temporarily_disabled',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: Timestamp.now(),
  });
  await seedDocument('tagRouting', tagId, {
    tagId,
    ownerId: 'buyer_rules_01',
    status: 'temporarily_disabled',
    updatedAt: Timestamp.now(),
  });

  const db = buyerDb();
  const batch = writeBatch(db);
  batch.update(doc(db, 'qrTags', tagId), {
    vehicleId: 'veh_rules_paid_attach_01',
    status: 'active',
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'publicTagIndex', tokenHash), {
    publicTokenHash: tokenHash,
    tagId,
    vehicleId: 'veh_rules_paid_attach_01',
    status: 'active',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: 'buyer_rules_01',
    vehicleId: 'veh_rules_paid_attach_01',
    status: 'active',
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());
});

test('Admin can update shipping metadata on an order containing Phase 2 payment snapshots', async () => {
  const uid = 'admin_rules_order_snapshot_edit_01';
  const orderId = 'ord_rules_snapshot_schema_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  await seedDocument('orders', orderId, {
    ...baseOrder(orderId),
    paymentGatewayId: 'razorpay',
    paymentGatewayMode: 'sandbox',
    providerOrderId: 'order_provider_snapshot_01',
    providerSessionId: null,
    credentialVersionId: 'credential_version_01',
    credentialVersion: 'credential_version_01',
    verifiedProvider: 'razorpay',
    verifiedProviderOrderId: 'order_provider_snapshot_01',
    verifiedProviderPaymentId: 'payment_provider_snapshot_01',
    verifiedPaymentMode: 'test',
    shippingDetails: { fullName: 'Original Name' },
  });
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();

  await assertSucceeds(updateDoc(doc(adminDb, 'orders', orderId), {
    shippingDetails: { fullName: 'Updated Name' },
    updatedAt: serverTimestamp(),
  }));
});

test('Admin browser cannot alter any Phase 2 payment snapshot field on an order', async () => {
  const uid = 'admin_rules_order_snapshot_lock_01';
  const orderId = 'ord_rules_snapshot_lock_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  await seedDocument('orders', orderId, {
    ...baseOrder(orderId),
    paymentGatewayId: 'razorpay',
    paymentGatewayMode: 'sandbox',
    providerOrderId: 'order_provider_snapshot_02',
    providerSessionId: null,
    credentialVersionId: 'credential_version_01',
    credentialVersion: 'credential_version_01',
    verifiedProvider: 'razorpay',
    verifiedProviderOrderId: 'order_provider_snapshot_02',
    verifiedProviderPaymentId: 'payment_provider_snapshot_02',
    verifiedPaymentMode: 'test',
  });
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  const orderRef = doc(adminDb, 'orders', orderId);
  const mutations: Record<string, string> = {
    paymentGatewayId: 'cashfree',
    paymentGatewayMode: 'live',
    providerOrderId: 'order_provider_substituted',
    providerSessionId: 'session_substituted',
    credentialVersionId: 'credential_version_02',
    credentialVersion: 'credential_version_02',
    verifiedProvider: 'cashfree',
    verifiedProviderOrderId: 'order_provider_substituted',
    verifiedProviderPaymentId: 'payment_provider_substituted',
    verifiedPaymentMode: 'production',
  };

  for (const [field, value] of Object.entries(mutations)) {
    await assertFails(updateDoc(orderRef, {
      [field]: value,
      updatedAt: serverTimestamp(),
    }));
  }
});

test('ordinary Admin browser cannot delete an order or its payment history', async () => {
  const uid = 'admin_rules_order_delete_01';
  const orderId = 'ord_rules_delete_blocked_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  await seedDocument('orders', orderId, baseOrder(orderId, 'paid'));
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();

  await assertFails(deleteDoc(doc(adminDb, 'orders', orderId)));
});

test('Admin cannot reassign a QR tag or alter its type or public token hash', async () => {
  const uid = 'admin_rules_qr_tag_lock_01';
  const tagId = 'tag_rules_admin_mutation_lock_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  await seedDocument('qrTags', tagId, digitalTag(tagId));
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();
  const tagRef = doc(adminDb, 'qrTags', tagId);

  await assertFails(updateDoc(tagRef, {
    ownerId: uid,
    updatedAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(tagRef, {
    tagType: 'physical_car',
    updatedAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(tagRef, {
    publicTokenHash: 'f'.repeat(64),
    updatedAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(tagRef, {
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
});

test('Admin can update metadata on an active physical tag when its consumed PIN belongs to the tag owner', async () => {
  const uid = 'admin_rules_active_physical_edit_01';
  const tagId = 'tag_rules_active_physical_owner_pin_01';
  await seedDocument('admins', uid, {
    userId: uid,
    email: 'admin@example.com',
    role: 'admin',
    createdAt: Timestamp.now(),
  });
  await seedDocument('qrTags', tagId, {
    tagId,
    publicToken: 'active-physical-token',
    publicTokenHash: 'a'.repeat(64),
    ownerId: 'buyer_rules_01',
    paymentStatus: 'paid',
    tagType: 'physical_car',
    status: 'active',
    vehicleId: 'veh_rules_physical_owner_01',
    scanCount: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  await seedDocument('tagActivationCredentials', tagId, {
    tagId,
    pinSalt: 'server-only-salt',
    activationPinHash: 'a'.repeat(64),
    status: 'used',
    usedBy: 'buyer_rules_01',
    usedAt: Timestamp.now(),
    failedAttempts: 0,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  await seedDocument('vehicles', 'veh_rules_physical_owner_02', {
    vehicleId: 'veh_rules_physical_owner_02', ownerId: 'buyer_rules_01',
  });
  const adminDb = environment().authenticatedContext(uid, {
    email: 'admin@example.com', email_verified: true,
  }).firestore();

  await assertSucceeds(updateDoc(doc(adminDb, 'qrTags', tagId), {
    vehicleId: 'veh_rules_physical_owner_02',
    updatedAt: serverTimestamp(),
  }));
});

test('notification status is owner-readable while browser writes and callback records stay server-only', async () => {
  const notificationId = 'notification_rules_owner_only_01';
  await seedDocument('notifications', notificationId, {
    notificationId,
    ownerId: 'buyer_rules_01',
    provider: 'meta',
    executionMode: 'mock',
    status: 'simulated',
    providerMessageId: null,
  });
  const owner = buyerDb();
  const other = environment().authenticatedContext('other_notification_owner', {
    email: 'other@example.com', email_verified: true,
  }).firestore();
  const record = doc(owner, 'notifications', notificationId);

  await assertSucceeds(getDoc(record));
  await assertFails(getDoc(doc(other, 'notifications', notificationId)));
  await assertFails(setDoc(doc(owner, 'notifications', 'browser_forged_notification'), {
    notificationId: 'browser_forged_notification', ownerId: 'buyer_rules_01', status: 'delivered',
  }));
  await assertFails(updateDoc(record, { status: 'delivered' }));
  await assertFails(deleteDoc(record));
  await assertFails(getDoc(doc(owner, 'notificationProviderIds', 'forged_mapping')));
  await assertFails(setDoc(doc(owner, 'notificationCallbackEvents', 'forged_event'), { status: 'delivered' }));
});
