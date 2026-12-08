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
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';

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

function validVehicle(vehicleId: string, ownerId: string) {
  return {
    vehicleId,
    ownerId,
    vehicleType: 'car',
    brand: 'CarPing Test Motors',
    model: 'Local Test Car',
    registrationNumber: 'TEST-CP-0001',
    colour: 'Silver',
    description: 'Synthetic rules test vehicle',
    parkingLocation: 'Local Emulator Lot',
    parkingSlot: 'TEST-1',
    publicDisplaySettings: {
      allowAnonymousMessages: true,
      allowMaskedCalls: false,
      allowEmergency: true,
    },
    status: 'active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

async function seedDocument(collectionName: string, documentId: string, data: Record<string, unknown>) {
  await environment().withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), collectionName, documentId), data);
  });
}

async function seedMessagingRulesFixture() {
  const conversationId = 'conversation_rules_messaging_01';
  const ownerUid = 'owner_rules_messaging_01';
  const attackerUid = 'message_sender_rules_messaging_01';
  const adminUid = 'admin_rules_messaging_01';
  const messageId = 'message_rules_messaging_01';
  const visitorTokenHash = 'e'.repeat(64);
  const legacyMessageId = 'legacy_message_rules_messaging_01';

  await environment().withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, 'conversations', conversationId), {
        conversationId,
        alertId: 'alert_rules_messaging_01',
        ownerId: ownerUid,
        visitorTokenHash,
        status: 'active',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'conversations', conversationId, 'messages', messageId), {
        messageId,
        conversationId,
        senderType: 'owner',
        senderId: attackerUid,
        text: 'Historical sender metadata must not grant read access.',
        channel: 'web',
        schemaVersion: 1,
        createdAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'publicConversations', visitorTokenHash), {
        visitorTokenHash,
        conversationId,
        alertId: 'alert_rules_messaging_01',
        status: 'active',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'publicConversations', visitorTokenHash, 'messages', legacyMessageId), {
        messageId: legacyMessageId,
        conversationId,
        senderType: 'visitor',
        message: 'Legacy history remains server-only.',
        createdAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'privateMessageIdempotency', 'record_rules_messaging_01'), {
        conversationId,
        actorScopeHash: 'a'.repeat(64),
        requestFingerprint: 'b'.repeat(64),
        createdAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'vehicles', 'vehicle_rules_messaging_01'), {
        vehicleId: 'vehicle_rules_messaging_01',
        ownerId: ownerUid,
      }),
      setDoc(doc(db, 'admins', adminUid), {
        userId: adminUid,
        email: 'admin@example.com',
        role: 'admin',
        createdAt: Timestamp.now(),
      }),
    ]);
  });

  return { conversationId, ownerUid, attackerUid, adminUid, messageId, visitorTokenHash, legacyMessageId };
}

before(async () => {
  const emulatorAddress = process.env.FIRESTORE_EMULATOR_HOST;
  if (!emulatorAddress) throw new Error('FIRESTORE_EMULATOR_HOST must point to the local Firestore emulator.');
  const emulatorUrl = new URL(`http://${emulatorAddress}`);
  const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-carping-rules';
  if (!projectId.startsWith('demo-')) throw new Error('Rules tests require an isolated demo-* project ID.');

  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: emulatorUrl.hostname,
      port: Number(emulatorUrl.port || 8080),
      rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'),
    },
  });
});

beforeEach(async () => environment().clearFirestore());
after(async () => testEnvironment?.cleanup());

test('verified owner can create a valid vehicle while unverified owners cannot', async () => {
  const vehicleId = 'vehicle_rules_verified_create_01';
  const verifiedDb = environment().authenticatedContext('owner_vehicle_rules_01', {
    email: 'vehicle-owner@example.invalid',
    email_verified: true,
  }).firestore();
  const unverifiedDb = environment().authenticatedContext('owner_vehicle_unverified_01', {
    email: 'unverified-owner@example.invalid',
    email_verified: false,
  }).firestore();

  await assertSucceeds(setDoc(
    doc(verifiedDb, 'vehicles', vehicleId),
    validVehicle(vehicleId, 'owner_vehicle_rules_01'),
  ));
  await assertFails(setDoc(
    doc(unverifiedDb, 'vehicles', 'vehicle_rules_unverified_create_01'),
    validVehicle('vehicle_rules_unverified_create_01', 'owner_vehicle_unverified_01'),
  ));
});

test('owner cannot create or update a vehicle owned by another account', async () => {
  const ownerA = 'owner_vehicle_rules_a_01';
  const ownerB = 'owner_vehicle_rules_b_01';
  const ownerADb = environment().authenticatedContext(ownerA, {
    email: 'owner-a@example.invalid', email_verified: true,
  }).firestore();
  const vehicleId = 'vehicle_rules_owner_b_01';

  await assertFails(setDoc(
    doc(ownerADb, 'vehicles', vehicleId),
    validVehicle(vehicleId, ownerB),
  ));

  await seedDocument('vehicles', vehicleId, {
    ...validVehicle(vehicleId, ownerB),
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  await assertFails(updateDoc(doc(ownerADb, 'vehicles', vehicleId), {
    brand: 'Unauthorized edit',
    updatedAt: serverTimestamp(),
  }));
});

test('vehicle create rule rejects missing and invalid required fields', async () => {
  const ownerId = 'owner_vehicle_rules_invalid_01';
  const db = environment().authenticatedContext(ownerId, {
    email: 'valid-owner@example.invalid', email_verified: true,
  }).firestore();

  const missingModel = validVehicle('vehicle_rules_missing_model_01', ownerId) as Record<string, unknown>;
  delete missingModel.model;
  await assertFails(setDoc(doc(db, 'vehicles', 'vehicle_rules_missing_model_01'), missingModel));

  await assertFails(setDoc(
    doc(db, 'vehicles', 'vehicle_rules_invalid_type_01'),
    { ...validVehicle('vehicle_rules_invalid_type_01', ownerId), vehicleType: 'truck' },
  ));
});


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

test('browser clients cannot create, update, or delete canonical or legacy messages', async () => {
  const fixture = await seedMessagingRulesFixture();
  const db = environment().authenticatedContext(fixture.ownerUid).firestore();
  const canonicalRef = doc(db, 'conversations', fixture.conversationId, 'messages', fixture.messageId);
  const legacyRef = doc(db, 'publicConversations', fixture.visitorTokenHash, 'messages', fixture.legacyMessageId);

  await assertFails(setDoc(doc(db, 'conversations', fixture.conversationId, 'messages', 'new_message_rules_01'), {
    messageId: 'new_message_rules_01',
    conversationId: fixture.conversationId,
    senderType: 'owner',
    senderId: fixture.ownerUid,
    text: 'Client writes must be denied.',
    channel: 'web',
    schemaVersion: 1,
    createdAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(canonicalRef, { text: 'Changed by browser.' }));
  await assertFails(deleteDoc(canonicalRef));

  await assertFails(setDoc(doc(db, 'publicConversations', fixture.visitorTokenHash, 'messages', 'new_legacy_rules_01'), {
    messageId: 'new_legacy_rules_01',
    conversationId: fixture.conversationId,
    senderType: 'visitor',
    message: 'Client writes must be denied.',
    createdAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(legacyRef, { message: 'Changed by browser.' }));
  await assertFails(deleteDoc(legacyRef));
});

test('canonical messages are readable by the conversation owner, not a forged historical sender', async () => {
  const fixture = await seedMessagingRulesFixture();
  const ownerDb = environment().authenticatedContext(fixture.ownerUid).firestore();
  const forgedSenderDb = environment().authenticatedContext(fixture.attackerUid).firestore();
  const adminDb = environment().authenticatedContext(fixture.adminUid).firestore();

  await assertSucceeds(getDoc(doc(ownerDb, 'conversations', fixture.conversationId, 'messages', fixture.messageId)));
  await assertFails(getDoc(doc(forgedSenderDb, 'conversations', fixture.conversationId, 'messages', fixture.messageId)));
  await assertFails(getDoc(doc(adminDb, 'conversations', fixture.conversationId, 'messages', fixture.messageId)));
  await assertFails(getDoc(doc(ownerDb, 'conversations', fixture.conversationId)));
});

test('visitor capability records, legacy message history, and private idempotency records are inaccessible to browsers', async () => {
  const fixture = await seedMessagingRulesFixture();
  const db = environment().authenticatedContext(fixture.ownerUid).firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();
  const capabilityRef = doc(db, 'publicConversations', fixture.visitorTokenHash);
  const legacyMessageRef = doc(db, 'publicConversations', fixture.visitorTokenHash, 'messages', fixture.legacyMessageId);
  const idempotencyRef = doc(db, 'privateMessageIdempotency', 'record_rules_messaging_01');

  await assertFails(getDoc(capabilityRef));
  await assertFails(setDoc(capabilityRef, { conversationId: fixture.conversationId }));
  await assertFails(updateDoc(capabilityRef, { status: 'closed' }));
  await assertFails(deleteDoc(capabilityRef));
  await assertFails(setDoc(doc(db, 'publicConversations', 'f'.repeat(64)), {
    conversationId: fixture.conversationId,
  }));
  await assertFails(getDoc(doc(visitorDb, 'publicConversations', fixture.visitorTokenHash)));
  await assertFails(getDocs(collection(visitorDb, 'publicConversations')));
  await assertFails(getDoc(legacyMessageRef));
  await assertFails(getDoc(doc(visitorDb, 'publicConversations', fixture.visitorTokenHash, 'messages', fixture.legacyMessageId)));
  await assertFails(getDoc(idempotencyRef));
  await assertFails(getDocs(collection(db, 'privateMessageIdempotency')));
  await assertFails(updateDoc(idempotencyRef, { requestFingerprint: 'c'.repeat(64) }));
  await assertFails(deleteDoc(idempotencyRef));
  await assertFails(setDoc(doc(db, 'privateMessageIdempotency', 'new_record_rules_messaging_01'), {
    conversationId: fixture.conversationId,
  }));
});

test('private visitor push subscriptions and conversation bindings are inaccessible to browsers', async () => {
  const ownerDb = environment().authenticatedContext('owner_push_rules_01').firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();
  const subscriptionRef = doc(ownerDb, 'privatePushSubscriptions', 'a'.repeat(64));
  const anonymousSubscriptionRef = doc(visitorDb, 'privatePushSubscriptions', 'a'.repeat(64));
  const bindingRef = doc(
    ownerDb,
    'privatePushSubscriptions',
    'a'.repeat(64),
    'conversationBindings',
    'b'.repeat(64),
  );
  const anonymousBindingRef = doc(
    visitorDb,
    'privatePushSubscriptions',
    'a'.repeat(64),
    'conversationBindings',
    'b'.repeat(64),
  );

  await assertFails(getDoc(subscriptionRef));
  await assertFails(getDocs(collection(ownerDb, 'privatePushSubscriptions')));
  await assertFails(setDoc(subscriptionRef, { status: 'active' }));
  await assertFails(updateDoc(subscriptionRef, { status: 'revoked' }));
  await assertFails(deleteDoc(subscriptionRef));
  await assertFails(getDoc(anonymousSubscriptionRef));
  await assertFails(getDoc(bindingRef));
  await assertFails(getDocs(collection(
    ownerDb,
    'privatePushSubscriptions',
    'a'.repeat(64),
    'conversationBindings',
  )));
  await assertFails(setDoc(bindingRef, { conversationId: 'conversation_rules_01' }));
  await assertFails(updateDoc(bindingRef, { status: 'revoked' }));
  await assertFails(deleteDoc(bindingRef));
  await assertFails(getDoc(anonymousBindingRef));
});

test('private visitor push restoration events are inaccessible to browsers', async () => {
  const ownerDb = environment().authenticatedContext('owner_restore_rules_01').firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();
  const ownerEvent = doc(ownerDb, 'privatePushRestorationEvents', 'c'.repeat(64));
  const visitorEvent = doc(visitorDb, 'privatePushRestorationEvents', 'c'.repeat(64));

  await assertFails(getDoc(ownerEvent));
  await assertFails(getDocs(collection(ownerDb, 'privatePushRestorationEvents')));
  await assertFails(setDoc(ownerEvent, { eventType: 'owner_reply' }));
  await assertFails(updateDoc(ownerEvent, { status: 'exchanged' }));
  await assertFails(deleteDoc(ownerEvent));
  await assertFails(getDoc(visitorEvent));
  await assertFails(getDocs(collection(visitorDb, 'privatePushRestorationEvents')));
  await assertFails(setDoc(visitorEvent, { eventType: 'owner_reply' }));
});

test('private visitor push outbox and delivery records are inaccessible to browsers', async () => {
  const ownerDb = environment().authenticatedContext('owner_outbox_rules_01').firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();
  const jobPath = ['privatePushOutbox', `push_${'d'.repeat(64)}`] as const;
  const ownerJob = doc(ownerDb, ...jobPath);
  const visitorJob = doc(visitorDb, ...jobPath);
  const ownerDelivery = doc(ownerDb, ...jobPath, 'deliveries', 'e'.repeat(64));
  const visitorDelivery = doc(visitorDb, ...jobPath, 'deliveries', 'e'.repeat(64));

  await assertFails(getDoc(ownerJob));
  await assertFails(getDocs(collection(ownerDb, 'privatePushOutbox')));
  await assertFails(setDoc(ownerJob, { status: 'pending' }));
  await assertFails(updateDoc(ownerJob, { status: 'complete' }));
  await assertFails(deleteDoc(ownerJob));
  await assertFails(getDoc(visitorJob));
  await assertFails(setDoc(visitorJob, { status: 'pending' }));
  await assertFails(getDoc(ownerDelivery));
  await assertFails(getDocs(collection(ownerDb, ...jobPath, 'deliveries')));
  await assertFails(setDoc(ownerDelivery, { status: 'accepted' }));
  await assertFails(updateDoc(ownerDelivery, { status: 'accepted' }));
  await assertFails(deleteDoc(ownerDelivery));
  await assertFails(getDoc(visitorDelivery));
  await assertFails(setDoc(visitorDelivery, { status: 'accepted' }));
});

test('messaging rule hardening preserves owner access to unrelated vehicle records', async () => {
  const fixture = await seedMessagingRulesFixture();
  const db = environment().authenticatedContext(fixture.ownerUid).firestore();

  await assertSucceeds(getDoc(doc(db, 'vehicles', 'vehicle_rules_messaging_01')));
});

test('private owner contact profile is readable only by that owner or an authorized admin', async () => {
  const ownerId = 'owner_rules_private_profile_01';
  const profileId = ownerId;
  await seedDocument('privateProfiles', profileId, {
    userId: ownerId,
    email: 'private-owner@example.com',
    phone: '+919876543210',
    whatsappNumber: '+919876543211',
    emailAlerts: true,
    whatsappAlerts: false,
  });
  const ownerDb = environment().authenticatedContext(ownerId).firestore();
  const otherOwnerDb = environment().authenticatedContext('owner_rules_private_profile_02').firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();

  await assertSucceeds(getDoc(doc(ownerDb, 'privateProfiles', profileId)));
  await assertFails(getDoc(doc(otherOwnerDb, 'privateProfiles', profileId)));
  await assertFails(getDoc(doc(visitorDb, 'privateProfiles', profileId)));
  await assertFails(getDocs(collection(ownerDb, 'privateProfiles')));
});

test('Meta notification mappings, callback events and WhatsApp bindings are server-only', async () => {
  const collections = ['notificationProviderIds', 'notificationCallbackEvents', 'whatsappConversationBindings'];
  for (const collectionName of collections) {
    await seedDocument(collectionName, 'meta_rules_private_record_01', {
      provider: 'meta',
      providerId: 'wamid.rules-private-record',
      notificationId: 'meta_rules_notification_01',
      ownerUid: 'owner_rules_meta_01',
      conversationId: 'conversation_rules_meta_01',
      recipientReference: 'a'.repeat(64),
      status: 'accepted',
    });
  }
  const ownerDb = environment().authenticatedContext('owner_rules_meta_01').firestore();
  const visitorDb = environment().unauthenticatedContext().firestore();
  for (const collectionName of collections) {
    const ownerCollection = collection(ownerDb, collectionName);
    const visitorCollection = collection(visitorDb, collectionName);
    const ownerRecord = doc(ownerDb, collectionName, 'meta_rules_private_record_01');
    const visitorRecord = doc(visitorDb, collectionName, 'meta_rules_private_record_01');
    await assertFails(getDoc(ownerRecord));
    await assertFails(getDocs(ownerCollection));
    await assertFails(setDoc(doc(ownerDb, collectionName, 'client-write'), { provider: 'meta' }));
    await assertFails(getDoc(visitorRecord));
    await assertFails(getDocs(visitorCollection));
    await assertFails(setDoc(doc(visitorDb, collectionName, 'client-write'), { provider: 'meta' }));
  }
});
