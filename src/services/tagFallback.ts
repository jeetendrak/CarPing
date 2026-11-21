import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase.ts';
import type {
  CatalogProduct,
  LanguageCode,
  OrderRecord,
  QrTag,
  TagStatus,
  Vehicle,
} from '../types/index.ts';

export const BOOTSTRAPPED_SUPERADMIN_EMAIL = 'jeetendrakulkarni1@gmail.com';
export const FULLSTACK_APP_ORIGIN =
  'https://ais-pre-afdz32ocs5q7usdhblfxhf-524725949419.asia-southeast1.run.app';

export const DEFAULT_CATALOG_PRODUCTS: CatalogProduct[] = [
  {
    id: 'prod_digital_qr',
    name: 'Digital CarPing QR',
    tagline: 'Instant download & print-ready tag',
    priceInr: 149,
    type: 'digital',
    tagType: 'digital',
    tagCount: 1,
    shippingFeeInr: 0,
    requiresShipping: false,
    features: [
      'Instant PNG & Print-Ready PDF',
      'Anonymous 2-way visitor chat',
      'Unlimited parking & emergency alerts',
      'Pause or revoke anytime',
    ],
  },
  {
    id: 'prod_physical_car',
    name: 'Physical Car Sticker',
    tagline: 'Weatherproof windshield QR + scratch PIN card',
    priceInr: 299,
    type: 'physical',
    tagType: 'physical_car',
    tagCount: 1,
    shippingFeeInr: 49,
    requiresShipping: true,
    recommended: true,
    features: [
      'UV-resistant interior windshield decal',
      'Sealed 12-character Activation PIN card',
      'Digital backup QR included',
      'Anti-theft claim protection',
    ],
  },
  {
    id: 'prod_physical_bike',
    name: 'Physical Bike / Scooter Tag',
    tagline: 'Compact waterproof tag for 2-wheelers',
    priceInr: 249,
    type: 'physical',
    tagType: 'physical_bike',
    tagCount: 1,
    shippingFeeInr: 49,
    requiresShipping: true,
    features: [
      'Waterproof 3M outdoor adhesive',
      'Sealed 12-character Activation PIN card',
      'Instant phone camera scan',
      'Zero phone number exposure',
    ],
  },
  {
    id: 'prod_family_pack',
    name: 'Multi-Vehicle Family Pack (3 Tags)',
    tagline: 'Cover cars, bikes & family scooters under 1 account',
    priceInr: 699,
    type: 'pack',
    tagType: 'physical_car',
    tagCount: 3,
    shippingFeeInr: 0,
    requiresShipping: true,
    features: [
      '3 physical QR stickers + 3 sealed PIN cards',
      'Free pan-India shipping',
      'Shared household permissions',
      'Document expiry alerts for all 3 vehicles',
    ],
  },
  {
    id: 'prod_society_pack',
    name: 'Housing Society Pack (50 Tags)',
    tagline: 'Resident parking tags + Security Guard portal',
    priceInr: 4999,
    type: 'society',
    tagType: 'society',
    tagCount: 50,
    shippingFeeInr: 0,
    requiresShipping: true,
    features: [
      '50 custom society-branded stickers',
      '50 sealed activation PIN cards',
      'Security Guard incident portal',
      'Block & parking slot directory',
    ],
  },
  {
    id: 'prod_fleet_pack',
    name: 'Commercial Fleet Pack (100 Tags)',
    tagline: 'Bulk QR tags, CSV onboarding & fleet analytics',
    priceInr: 9999,
    type: 'fleet',
    tagType: 'fleet',
    tagCount: 100,
    shippingFeeInr: 0,
    requiresShipping: true,
    features: [
      '100 custom branded fleet stickers',
      'Bulk CSV vehicle import & tag mapping',
      'Fleet manager & driver escalation logs',
      'Priority WhatsApp & email alerts',
    ],
  },
];

export interface FallbackIssueCategory {
  id: string;
  label: string;
  defaultUrgency: 'low' | 'medium' | 'high' | 'emergency';
  description: string;
}

export interface ManagedUserRecord {
  userId: string;
  fullName: string;
  email: string;
  phone: string;
  preferredLanguage: LanguageCode;
  role: 'user' | 'admin' | 'superadmin';
  accountStatus: 'active' | 'suspended';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const FALLBACK_ISSUE_CATEGORIES: FallbackIssueCategory[] = [
  { id: 'wrong_parking', label: 'Wrong Parking', defaultUrgency: 'medium', description: 'Vehicle is parked outside marked bay or wrong slot' },
  { id: 'blocking_car', label: 'Vehicle Blocking My Car', defaultUrgency: 'high', description: 'Blocked from exiting a parking spot' },
  { id: 'gate_blocked', label: 'Gate / Driveway Blocked', defaultUrgency: 'high', description: 'Obstructing society gate, ramp, or driveway' },
  { id: 'headlights_on', label: 'Headlights Left On', defaultUrgency: 'medium', description: 'Lights are still on and battery may drain' },
  { id: 'window_open', label: 'Window Left Open', defaultUrgency: 'medium', description: 'Car window or sunroof is left open' },
  { id: 'vehicle_alarm', label: 'Vehicle Alarm Ringing', defaultUrgency: 'medium', description: 'Security alarm is sounding continuously' },
  { id: 'possible_damage', label: 'Possible Vehicle Damage', defaultUrgency: 'high', description: 'Scratch, dent, flat tyre, or fluid leak noticed' },
  { id: 'slot_issue', label: 'Parking Slot Issue', defaultUrgency: 'low', description: 'Parked in a reserved resident or visitor slot' },
  { id: 'emergency', label: 'Emergency', defaultUrgency: 'emergency', description: 'Urgent vehicle danger, accident, or emergency access blocked' },
  { id: 'other', label: 'Other', defaultUrgency: 'low', description: 'General message for the vehicle owner' },
];

export async function sha256HexBrowser(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateSecureTokenBrowser(byteLength = 24): string {
  const arr = new Uint8Array(byteLength);
  crypto.getRandomValues(arr);
  let binary = '';
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateIdBrowser(prefix: string): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  const hex = Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

export function toEpochMillis(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'string' || typeof val === 'number') {
    const parsed = typeof val === 'number' ? val : Date.parse(val);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof val === 'object') {
    const obj = val as { toMillis?: () => number; seconds?: number };
    if (typeof obj.toMillis === 'function') return obj.toMillis();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  return 0;
}

export function formatTimestampDisplay(val: unknown): string {
  const ms = toEpochMillis(val);
  if (!ms) return 'Pending...';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function isJsonResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json');
}

export function normalizePinBrowser(pin: string): string {
  return pin.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function generateActivationPinBrowser(): { rawPin: string; formattedPin: string } {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(12);
  crypto.getRandomValues(arr);
  let rawPin = '';
  for (let i = 0; i < 12; i++) {
    rawPin += alphabet[arr[i] % alphabet.length];
  }
  const formattedPin = `${rawPin.slice(0, 4)}-${rawPin.slice(4, 8)}-${rawPin.slice(8, 12)}`;
  return { rawPin, formattedPin };
}

export async function hmacClientPinBrowser(
  normalizedPin: string,
  pinSalt: string
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode('carping-client-pin-v1'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${pinSalt}:${normalizedPin}`));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function bulkGeneratePhysicalTagsDirect(params: {
  actorUid: string;
  count: number;
  tagType: string;
}): Promise<
  Array<{
    tagId: string;
    publicToken: string;
    activationPinFormatted: string;
    tagType: string;
  }>
> {
  const safeCount = Math.min(Math.max(Number(params.count || 1), 1), 50);
  const safeType = ['physical_car', 'physical_bike', 'society', 'fleet'].includes(
    params.tagType
  )
    ? params.tagType
    : 'physical_car';

  const batch = writeBatch(db);
  const cards: Array<{
    tagId: string;
    publicToken: string;
    activationPinFormatted: string;
    tagType: string;
  }> = [];

  for (let i = 0; i < safeCount; i++) {
    const tagId = generateIdBrowser('tag');
    const invId = generateIdBrowser('inv');
    const publicToken = generateSecureTokenBrowser(24);
    const publicTokenHash = await sha256HexBrowser(publicToken);
    const { rawPin, formattedPin } = generateActivationPinBrowser();
    const pinSalt = `pub_${generateSecureTokenBrowser(12)}`;
    const activationPinHash = await hmacClientPinBrowser(rawPin, pinSalt);

    batch.set(doc(db, 'qrTags', tagId), {
      tagId,
      publicToken,
      publicTokenHash,
      tagType: safeType,
      status: 'pending_activation',
      scanCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'publicTagIndex', publicTokenHash), {
      publicTokenHash,
      tagId,
      status: 'pending_activation',
      allowAnonymousMessages: true,
      allowMaskedCalls: false,
      allowEmergency: true,
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'tagActivationCredentials', tagId), {
      tagId,
      pinSalt,
      activationPinHash,
      status: 'pending',
      failedAttempts: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'tagInventory', invId), {
      inventoryId: invId,
      tagId,
      tagType: safeType,
      fulfilmentStatus: 'printed',
      assignmentStatus: 'unassigned',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    cards.push({
      tagId,
      publicToken,
      activationPinFormatted: formattedPin,
      tagType: safeType,
    });
  }

  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: params.actorUid,
    action: 'ADMIN_BULK_PHYSICAL_TAGS_GENERATED',
    entityType: 'qrTagBatch',
    entityId: cards[0].tagId,
    details: { count: safeCount, tagType: safeType },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return cards;
}

export async function activatePhysicalTagDirect(params: {
  uid: string;
  tagInput: string;
  activationPin: string;
  vehicleId: string;
}): Promise<{ tagId: string; vehicleId: string; message: string }> {
  const tagOrTokenInput = params.tagInput.trim();
  const normalizedPin = normalizePinBrowser(params.activationPin);
  if (!tagOrTokenInput || normalizedPin.length < 8 || !params.vehicleId) {
    throw new Error(
      'Tag ID (or scanned QR URL), 12-character Activation PIN, and Target Vehicle are required.'
    );
  }

  let tagId = tagOrTokenInput;
  if (tagOrTokenInput.includes('/scan/')) {
    const extractedToken = tagOrTokenInput.split('/scan/')[1].split(/[?#]/)[0];
    const tokenHash = await sha256HexBrowser(extractedToken);
    const pubSnap = await getDoc(doc(db, 'publicTagIndex', tokenHash));
    if (pubSnap.exists() && pubSnap.data().tagId) {
      tagId = String(pubSnap.data().tagId);
    }
  } else if (!tagOrTokenInput.startsWith('tag_')) {
    const tokenHash = await sha256HexBrowser(tagOrTokenInput);
    const pubSnap = await getDoc(doc(db, 'publicTagIndex', tokenHash));
    if (pubSnap.exists() && pubSnap.data().tagId) {
      tagId = String(pubSnap.data().tagId);
    }
  }

  const [tagSnap, credSnap, vehicleSnap] = await Promise.all([
    getDoc(doc(db, 'qrTags', tagId)),
    getDoc(doc(db, 'tagActivationCredentials', tagId)),
    getDoc(doc(db, 'vehicles', params.vehicleId)),
  ]);

  if (!tagSnap.exists() || !credSnap.exists()) {
    throw new Error('Physical sticker record or activation credential not found.');
  }

  const tag = tagSnap.data() as Record<string, unknown>;
  const cred = credSnap.data() as Record<string, unknown>;
  const vehicle = vehicleSnap.exists() ? (vehicleSnap.data() as Vehicle) : null;

  if (!vehicle || vehicle.ownerId !== params.uid) {
    throw new Error('Selected vehicle does not belong to your account.');
  }
  if (tag.status !== 'pending_activation') {
    throw new Error(
      tag.status === 'active'
        ? 'This sticker has already been activated and cannot be claimed again.'
        : `This sticker cannot be activated (current status: ${String(tag.status)}).`
    );
  }
  if (cred.status !== 'pending') {
    throw new Error(`Activation PIN is ${String(cred.status)} and cannot be reused.`);
  }

  const attempts = Number(cred.failedAttempts || 0);
  if (attempts >= 5) {
    throw new Error(
      'This sticker has been locked due to repeated invalid PIN attempts. Please request a replacement activation credential.'
    );
  }

  const pinSalt = String(cred.pinSalt || '');
  if (!pinSalt.startsWith('pub_')) {
    throw new Error(
      `This sticker PIN uses server-side pepper encryption, which cannot be verified on static hosting without the backend API. Please activate this tag on ${FULLSTACK_APP_ORIGIN}/activate-tag or generate a sticker from the Super Admin Portal.`
    );
  }

  const computedHash = await hmacClientPinBrowser(normalizedPin, pinSalt);
  const expectedHash = String(cred.activationPinHash || '');
  if (!constantTimeEqualHex(computedHash, expectedHash)) {
    const nextAttempts = attempts + 1;
    await updateDoc(doc(db, 'tagActivationCredentials', tagId), {
      failedAttempts: nextAttempts,
      updatedAt: serverTimestamp(),
    });
    throw new Error(
      `Incorrect activation PIN. ${Math.max(0, 5 - nextAttempts)} attempt(s) remaining before lockout.`
    );
  }

  const pubSettings = vehicle.publicDisplaySettings || {
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
  };
  const publicTokenHash = String(tag.publicTokenHash);
  const auditId = generateIdBrowser('aud');

  const batch = writeBatch(db);
  batch.update(doc(db, 'tagActivationCredentials', tagId), {
    status: 'used',
    usedBy: params.uid,
    usedAt: new Date().toISOString(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'qrTags', tagId), {
    status: 'active',
    ownerId: params.uid,
    vehicleId: params.vehicleId,
    activatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'publicTagIndex', publicTokenHash), {
    publicTokenHash,
    tagId,
    vehicleId: params.vehicleId,
    ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
    vehicleType: vehicle.vehicleType || 'car',
    brand: vehicle.brand || 'Vehicle',
    model: vehicle.model || '',
    colour: vehicle.colour || '',
    publicDescription: vehicle.description || '',
    status: 'active',
    allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
    allowMaskedCalls: pubSettings.allowMaskedCalls === true,
    allowEmergency: pubSettings.allowEmergency !== false,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: params.uid,
    vehicleId: params.vehicleId,
    ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
    status: 'active',
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: params.uid,
    action: 'PHYSICAL_TAG_ACTIVATED',
    entityType: 'qrTag',
    entityId: tagId,
    details: { vehicleId: params.vehicleId },
    timestamp: serverTimestamp(),
  });

  await batch.commit();

  return {
    tagId,
    vehicleId: params.vehicleId,
    message:
      'Your CarPing sticker is now active. Anyone scanning this sticker can contact you without seeing your mobile number.',
  };
}

export async function listUsersDirect(): Promise<ManagedUserRecord[]> {
  const [usersSnap, privSnap, adminsSnap] = await Promise.all([
    getDocs(collection(db, 'users')),
    getDocs(collection(db, 'privateProfiles')),
    getDocs(collection(db, 'admins')),
  ]);

  const privMap = new Map<string, Record<string, unknown>>();
  privSnap.docs.forEach((d) => {
    privMap.set(d.id, d.data() as Record<string, unknown>);
  });

  const adminMap = new Map<string, Record<string, unknown>>();
  adminsSnap.docs.forEach((d) => {
    adminMap.set(d.id, d.data() as Record<string, unknown>);
  });

  return usersSnap.docs.map((d) => {
    const u = d.data() as Record<string, unknown>;
    const uid = String(u.userId || d.id);
    const priv = privMap.get(uid);
    const adm = adminMap.get(uid);
    const email = String(priv?.email || adm?.email || '');
    const rawAdmRole = String(adm?.role || '');
    const rawUserRole = String(u.role || 'user');

    let role: 'user' | 'admin' | 'superadmin' = 'user';
    if (
      rawAdmRole === 'super_admin' ||
      rawAdmRole === 'superadmin' ||
      rawUserRole === 'superadmin' ||
      rawUserRole === 'super_admin' ||
      email.toLowerCase() === BOOTSTRAPPED_SUPERADMIN_EMAIL
    ) {
      role = 'superadmin';
    } else if (rawAdmRole === 'admin' || rawUserRole === 'admin') {
      role = 'admin';
    }

    return {
      userId: uid,
      fullName: String(u.fullName || 'CarPing User'),
      email,
      phone: String(priv?.phone || ''),
      preferredLanguage: (['en', 'hi', 'mr'].includes(String(u.preferredLanguage))
        ? String(u.preferredLanguage)
        : 'en') as LanguageCode,
      role,
      accountStatus: u.accountStatus === 'suspended' ? 'suspended' : 'active',
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  });
}

export async function updateUserDirect(
  actorUid: string,
  targetUserId: string,
  updates: {
    fullName?: string;
    email?: string;
    phone?: string;
    role?: 'user' | 'admin' | 'superadmin';
    accountStatus?: 'active' | 'suspended';
    preferredLanguage?: LanguageCode;
  }
): Promise<void> {
  const batch = writeBatch(db);
  const userUpdates: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.fullName !== undefined) userUpdates.fullName = updates.fullName;
  if (updates.role !== undefined) userUpdates.role = updates.role;
  if (updates.accountStatus !== undefined) userUpdates.accountStatus = updates.accountStatus;
  if (updates.preferredLanguage !== undefined) {
    userUpdates.preferredLanguage = updates.preferredLanguage;
  }
  batch.update(doc(db, 'users', targetUserId), userUpdates);

  const privSnap = await getDoc(doc(db, 'privateProfiles', targetUserId));
  if (privSnap.exists()) {
    const privUpdates: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (updates.email !== undefined) privUpdates.email = updates.email;
    if (updates.phone !== undefined) privUpdates.phone = updates.phone;
    batch.update(doc(db, 'privateProfiles', targetUserId), privUpdates);
  } else if (updates.email) {
    batch.set(doc(db, 'privateProfiles', targetUserId), {
      userId: targetUserId,
      email: updates.email,
      phone: updates.phone || '',
      alternatePhone: '',
      whatsappNumber: updates.phone || '',
      preferences: {
        inAppAlerts: true,
        emailAlerts: true,
        smsAlerts: false,
        whatsappAlerts: false,
      },
      privacySettings: {
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        enableEmergencyNotifications: true,
      },
      updatedAt: serverTimestamp(),
    });
  }

  if (updates.role === 'admin' || updates.role === 'superadmin') {
    const admSnap = await getDoc(doc(db, 'admins', targetUserId));
    const adminRole = updates.role === 'superadmin' ? 'super_admin' : 'admin';
    const fallbackEmail =
      updates.email ||
      (privSnap.exists() ? String(privSnap.data().email || '') : '') ||
      `${targetUserId}@carping.local`;
    if (admSnap.exists()) {
      batch.update(doc(db, 'admins', targetUserId), {
        role: adminRole,
        ...(updates.email ? { email: updates.email } : {}),
      });
    } else {
      batch.set(doc(db, 'admins', targetUserId), {
        userId: targetUserId,
        email: fallbackEmail,
        role: adminRole,
        createdAt: serverTimestamp(),
      });
    }
  }

  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: actorUid,
    action: 'SUPERADMIN_USER_UPDATED',
    entityType: 'user',
    entityId: targetUserId,
    details: {
      role: updates.role || null,
      accountStatus: updates.accountStatus || null,
    },
    timestamp: serverTimestamp(),
  });

  await batch.commit();

  if (updates.role === 'user') {
    await deleteDoc(doc(db, 'admins', targetUserId)).catch(() => {});
  }
}

export async function deleteUserDirect(
  actorUid: string,
  targetUserId: string
): Promise<void> {
  if (actorUid === targetUserId) {
    throw new Error('You cannot delete your own active Super Admin account.');
  }
  await Promise.all([
    deleteDoc(doc(db, 'users', targetUserId)),
    deleteDoc(doc(db, 'privateProfiles', targetUserId)).catch(() => {}),
    deleteDoc(doc(db, 'admins', targetUserId)).catch(() => {}),
  ]);
  const auditId = generateIdBrowser('aud');
  const batch = writeBatch(db);
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: actorUid,
    action: 'SUPERADMIN_USER_DELETED',
    entityType: 'user',
    entityId: targetUserId,
    details: { authDeleted: false },
    timestamp: serverTimestamp(),
  });
  await batch.commit();
}

export interface DigitalEntitlementState {
  nonRevokedDigital: QrTag[];
  paidOrderIds: Set<string>;
  availablePaidOrderId: string | null;
  unassignedPaidTag: QrTag | undefined;
  unpaidDigitalTags: QrTag[];
  isTagPaid: (t: QrTag) => boolean;
}

export function computeDigitalEntitlement(
  tags: QrTag[],
  orders: OrderRecord[]
): DigitalEntitlementState {
  const paidDigitalCapacities = new Map<string, number>();
  const paidOrderIds = new Set<string>();

  for (const o of orders) {
    if (o.paymentStatus !== 'paid' || !o.orderId) continue;
    paidOrderIds.add(o.orderId);
    const items = Array.isArray(o.items) ? o.items : [];
    const digitalCap = items
      .filter((it) => it.tagType === 'digital')
      .reduce(
        (sum, it) => sum + Number(it.tagCount || 1) * Number(it.quantity || 1),
        0
      );
    if (digitalCap > 0) {
      paidDigitalCapacities.set(o.orderId, digitalCap);
    }
  }

  const nonRevokedDigital = tags.filter(
    (t) => t.tagType === 'digital' && t.status !== 'revoked'
  );

  const existingTagIds = new Set(tags.map((t) => t.tagId));
  const usedPerOrder = new Map<string, number>();
  for (const t of tags) {
    if (t.orderId) {
      usedPerOrder.set(t.orderId, (usedPerOrder.get(t.orderId) || 0) + 1);
    }
  }
  for (const o of orders) {
    if (o.paymentStatus !== 'paid' || !o.orderId) continue;
    const targetTagId = String(
      (o.shippingDetails as Record<string, unknown> | undefined)?.targetTagId || ''
    );
    if (targetTagId && existingTagIds.has(targetTagId)) {
      usedPerOrder.set(o.orderId, Math.max(usedPerOrder.get(o.orderId) || 0, 1));
    }
  }

  let availablePaidOrderId: string | null = null;
  for (const [oId, cap] of paidDigitalCapacities.entries()) {
    if ((usedPerOrder.get(oId) || 0) < cap) {
      availablePaidOrderId = oId;
      break;
    }
  }

  const isTagPaid = (t: QrTag) =>
    t.paymentStatus === 'paid' ||
    (Boolean(t.orderId) && paidOrderIds.has(t.orderId!));

  const unassignedPaidTag = nonRevokedDigital.find(
    (t) => !t.vehicleId && isTagPaid(t)
  );
  const unpaidDigitalTags = nonRevokedDigital.filter((t) => !isTagPaid(t));

  return {
    nonRevokedDigital,
    paidOrderIds,
    availablePaidOrderId,
    unassignedPaidTag,
    unpaidDigitalTags,
    isTagPaid,
  };
}

export async function loadUserDigitalEntitlementDirect(
  uid: string
): Promise<DigitalEntitlementState> {
  const [tagsSnap, ordersSnap] = await Promise.all([
    getDocs(query(collection(db, 'qrTags'), where('ownerId', '==', uid))),
    getDocs(query(collection(db, 'orders'), where('userId', '==', uid))),
  ]);
  const tags = tagsSnap.docs.map((d) => d.data() as QrTag);
  const orders = ordersSnap.docs.map((d) => d.data() as OrderRecord);
  return computeDigitalEntitlement(tags, orders);
}

export async function createDigitalTagDirect(
  uid: string,
  vehicle?: Vehicle | null
): Promise<{
  tagId: string;
  publicToken: string;
  status: TagStatus;
  paymentStatus: 'paid' | 'pending';
}> {
  const state = await loadUserDigitalEntitlementDirect(uid);

  if (vehicle) {
    const existingForVehicle = state.nonRevokedDigital.find(
      (t) => t.vehicleId === vehicle.vehicleId
    );
    if (existingForVehicle) {
      throw new Error(
        `This vehicle already has a Digital QR tag (${existingForVehicle.tagId}). Only one digital QR tag is allowed per vehicle.`
      );
    }
  }

  if (
    state.unpaidDigitalTags.length > 0 &&
    !state.availablePaidOrderId &&
    !state.unassignedPaidTag
  ) {
    const pendingTag = state.unpaidDigitalTags[0];
    throw new Error(
      `Complete payment for your existing Digital QR tag (${pendingTag.tagId}) before generating a new one.`
    );
  }

  // Bind an existing unassigned paid digital tag if a vehicle was provided
  if (vehicle && state.unassignedPaidTag) {
    const tag = state.unassignedPaidTag;
    const batch = writeBatch(db);
    const updatePayload: Record<string, unknown> = {
      vehicleId: vehicle.vehicleId,
      status: 'active',
      activatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (tag.paymentStatus !== 'paid') {
      updatePayload.paymentStatus = 'paid';
    }
    batch.update(doc(db, 'qrTags', tag.tagId), updatePayload);

    if (tag.publicTokenHash) {
      batch.set(doc(db, 'publicTagIndex', tag.publicTokenHash), {
        publicTokenHash: tag.publicTokenHash,
        tagId: tag.tagId,
        vehicleId: vehicle.vehicleId,
        ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
        vehicleType: vehicle.vehicleType || 'car',
        brand: vehicle.brand || 'Vehicle',
        model: vehicle.model || '',
        colour: vehicle.colour || '',
        publicDescription: vehicle.description || '',
        status: 'active',
        allowAnonymousMessages: vehicle.publicDisplaySettings?.allowAnonymousMessages !== false,
        allowMaskedCalls: vehicle.publicDisplaySettings?.allowMaskedCalls === true,
        allowEmergency: vehicle.publicDisplaySettings?.allowEmergency !== false,
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'tagRouting', tag.tagId), {
      tagId: tag.tagId,
      ownerId: uid,
      vehicleId: vehicle.vehicleId,
      ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
      status: 'active',
      updatedAt: serverTimestamp(),
    });

    const auditId = generateIdBrowser('aud');
    batch.set(doc(db, 'auditLogs', auditId), {
      auditId,
      actorId: uid,
      action: 'DIGITAL_QR_VEHICLE_ATTACHED',
      entityType: 'qrTag',
      entityId: tag.tagId,
      details: { vehicleId: vehicle.vehicleId, status: 'active' },
      timestamp: serverTimestamp(),
    });

    await batch.commit();
    return {
      tagId: tag.tagId,
      publicToken: tag.publicToken || '',
      status: 'active',
      paymentStatus: 'paid',
    };
  }

  const hasPaidSlot = Boolean(state.availablePaidOrderId);
  const paymentStatus: 'paid' | 'pending' = hasPaidSlot ? 'paid' : 'pending';
  const initialStatus: TagStatus = hasPaidSlot
    ? vehicle
      ? 'active'
      : 'pending_activation'
    : 'temporarily_disabled';

  const tagId = generateIdBrowser('tag');
  const publicToken = generateSecureTokenBrowser(24);
  const publicTokenHash = await sha256HexBrowser(publicToken);
  const auditId = generateIdBrowser('aud');

  const batch = writeBatch(db);
  batch.set(doc(db, 'qrTags', tagId), {
    tagId,
    publicToken,
    publicTokenHash,
    ownerId: uid,
    ...(vehicle ? { vehicleId: vehicle.vehicleId } : {}),
    ...(vehicle?.organizationId ? { organizationId: vehicle.organizationId } : {}),
    ...(state.availablePaidOrderId ? { orderId: state.availablePaidOrderId } : {}),
    paymentStatus,
    tagType: 'digital',
    status: initialStatus,
    scanCount: 0,
    ...(initialStatus === 'active' ? { activatedAt: serverTimestamp() } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'publicTagIndex', publicTokenHash), {
    publicTokenHash,
    tagId,
    ...(vehicle ? { vehicleId: vehicle.vehicleId } : {}),
    ...(vehicle?.organizationId ? { organizationId: vehicle.organizationId } : {}),
    vehicleType: vehicle?.vehicleType || 'car',
    brand: vehicle?.brand || '',
    model: vehicle?.model || '',
    colour: vehicle?.colour || '',
    publicDescription: vehicle?.description || '',
    status: initialStatus,
    allowAnonymousMessages: vehicle?.publicDisplaySettings?.allowAnonymousMessages !== false,
    allowMaskedCalls: vehicle?.publicDisplaySettings?.allowMaskedCalls === true,
    allowEmergency: vehicle?.publicDisplaySettings?.allowEmergency !== false,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: uid,
    ...(vehicle ? { vehicleId: vehicle.vehicleId } : {}),
    ...(vehicle?.organizationId ? { organizationId: vehicle.organizationId } : {}),
    status: initialStatus,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'DIGITAL_QR_GENERATED',
    entityType: 'qrTag',
    entityId: tagId,
    details: {
      vehicleId: vehicle?.vehicleId || null,
      paymentStatus,
      status: initialStatus,
    },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return { tagId, publicToken, status: initialStatus, paymentStatus };
}

export async function attachVehicleToTagDirect(
  uid: string,
  tag: QrTag,
  vehicle: Vehicle
): Promise<{
  tagId: string;
  vehicleId: string;
  status: TagStatus;
  paymentStatus: 'paid' | 'pending';
}> {
  if (tag.status === 'revoked') {
    throw new Error('Revoked tags cannot be assigned to a vehicle.');
  }

  const state = await loadUserDigitalEntitlementDirect(uid);
  if (tag.tagType === 'digital') {
    const duplicate = state.nonRevokedDigital.find(
      (t) => t.vehicleId === vehicle.vehicleId && t.tagId !== tag.tagId
    );
    if (duplicate) {
      throw new Error(
        `Selected vehicle already has Digital QR tag (${duplicate.tagId}). Only one digital QR tag is allowed per vehicle.`
      );
    }
  }

  const isPaid = tag.tagType !== 'digital' || state.isTagPaid(tag);
  const nextStatus: TagStatus = isPaid ? 'active' : 'temporarily_disabled';

  const batch = writeBatch(db);
  const tagPatch: Record<string, unknown> = {
    vehicleId: vehicle.vehicleId,
    status: nextStatus,
    updatedAt: serverTimestamp(),
  };
  if (isPaid) {
    tagPatch.activatedAt = serverTimestamp();
    if (tag.paymentStatus !== 'paid') {
      tagPatch.paymentStatus = 'paid';
    }
  }
  batch.update(doc(db, 'qrTags', tag.tagId), tagPatch);

  batch.set(
    doc(db, 'tagRouting', tag.tagId),
    {
      tagId: tag.tagId,
      ownerId: tag.ownerId || uid,
      vehicleId: vehicle.vehicleId,
      ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
      status: nextStatus,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  if (tag.publicTokenHash) {
    batch.set(doc(db, 'publicTagIndex', tag.publicTokenHash), {
      publicTokenHash: tag.publicTokenHash,
      tagId: tag.tagId,
      vehicleId: vehicle.vehicleId,
      ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
      vehicleType: vehicle.vehicleType || 'car',
      brand: vehicle.brand || 'Vehicle',
      model: vehicle.model || '',
      colour: vehicle.colour || '',
      publicDescription: vehicle.description || '',
      status: nextStatus,
      allowAnonymousMessages: vehicle.publicDisplaySettings?.allowAnonymousMessages !== false,
      allowMaskedCalls: vehicle.publicDisplaySettings?.allowMaskedCalls === true,
      allowEmergency: vehicle.publicDisplaySettings?.allowEmergency !== false,
      updatedAt: serverTimestamp(),
    });
  }

  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'TAG_VEHICLE_ATTACHED',
    entityType: 'qrTag',
    entityId: tag.tagId,
    details: {
      vehicleId: vehicle.vehicleId,
      status: nextStatus,
      paymentStatus: isPaid ? 'paid' : 'pending',
    },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return {
    tagId: tag.tagId,
    vehicleId: vehicle.vehicleId,
    status: nextStatus,
    paymentStatus: isPaid ? 'paid' : 'pending',
  };
}

export async function updateTagStatusDirect(
  uid: string,
  tag: QrTag,
  nextStatus: TagStatus
): Promise<void> {
  if (tag.tagType === 'digital' && nextStatus === 'active') {
    const ordersSnap = await getDocs(
      query(collection(db, 'orders'), where('userId', '==', uid))
    );
    const paidOrderIds = new Set(
      ordersSnap.docs
        .map((d) => d.data() as OrderRecord)
        .filter((o) => o.paymentStatus === 'paid' && o.orderId)
        .map((o) => o.orderId)
    );
    const isPaid =
      tag.paymentStatus === 'paid' ||
      (Boolean(tag.orderId) && paidOrderIds.has(tag.orderId!));
    if (!isPaid) {
      throw new Error('Payment must be completed before activating this Digital QR tag.');
    }
    if (!tag.vehicleId) {
      throw new Error('Please attach a vehicle to this Digital QR tag before activating it.');
    }
  }

  const batch = writeBatch(db);
  batch.update(doc(db, 'qrTags', tag.tagId), {
    status: nextStatus,
    updatedAt: serverTimestamp(),
  });
  batch.set(
    doc(db, 'tagRouting', tag.tagId),
    {
      tagId: tag.tagId,
      ownerId: tag.ownerId || uid,
      ...(tag.vehicleId ? { vehicleId: tag.vehicleId } : {}),
      status: nextStatus,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  if (tag.publicTokenHash) {
    batch.update(doc(db, 'publicTagIndex', tag.publicTokenHash), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
}

export async function restoreRevokedTagDirect(
  uid: string,
  tag: QrTag
): Promise<{
  status: TagStatus;
  vehicleId: string | null;
  isPaid: boolean;
  detachedReason: 'deleted_vehicle' | 'duplicate_vehicle_tag' | null;
}> {
  if (tag.status !== 'revoked') {
    throw new Error('Only revoked tags can be restored.');
  }

  const state = await loadUserDigitalEntitlementDirect(uid);
  const isPaid = tag.tagType === 'digital' ? state.isTagPaid(tag) : Boolean(tag.activatedAt);

  let keepVehicle: Vehicle | null = null;
  let detachedReason: 'deleted_vehicle' | 'duplicate_vehicle_tag' | null = null;

  if (tag.vehicleId) {
    const vSnap = await getDoc(doc(db, 'vehicles', tag.vehicleId));
    if (!vSnap.exists()) {
      detachedReason = 'deleted_vehicle';
    } else {
      const vData = vSnap.data() as Vehicle;
      if (vData.ownerId !== (tag.ownerId || uid)) {
        detachedReason = 'deleted_vehicle';
      } else if (
        tag.tagType === 'digital' &&
        state.nonRevokedDigital.some(
          (t) => t.vehicleId === tag.vehicleId && t.tagId !== tag.tagId
        )
      ) {
        detachedReason = 'duplicate_vehicle_tag';
      } else {
        keepVehicle = vData;
      }
    }
  }

  let restoredStatus: TagStatus;
  if (tag.tagType === 'digital') {
    if (!isPaid) {
      restoredStatus = 'temporarily_disabled';
    } else if (keepVehicle) {
      restoredStatus = 'active';
    } else {
      restoredStatus = 'pending_activation';
    }
  } else {
    restoredStatus = isPaid && keepVehicle ? 'active' : 'pending_activation';
  }

  const batch = writeBatch(db);
  const tagPatch: Record<string, unknown> = {
    status: restoredStatus,
    updatedAt: serverTimestamp(),
  };

  if (!keepVehicle && tag.vehicleId) {
    tagPatch.vehicleId = deleteField();
    if (tag.organizationId) {
      tagPatch.organizationId = deleteField();
    }
  }
  if (tag.tagType === 'digital' && !isPaid && tag.activatedAt) {
    tagPatch.activatedAt = deleteField();
  }
  if (restoredStatus === 'active' && !tag.activatedAt) {
    tagPatch.activatedAt = serverTimestamp();
  }
  if (tag.tagType === 'digital' && isPaid && tag.paymentStatus !== 'paid') {
    tagPatch.paymentStatus = 'paid';
  }

  batch.update(doc(db, 'qrTags', tag.tagId), tagPatch);

  batch.set(doc(db, 'tagRouting', tag.tagId), {
    tagId: tag.tagId,
    ownerId: tag.ownerId || uid,
    ...(keepVehicle ? { vehicleId: keepVehicle.vehicleId } : {}),
    ...(keepVehicle?.organizationId ? { organizationId: keepVehicle.organizationId } : {}),
    status: restoredStatus,
    updatedAt: serverTimestamp(),
  });

  if (tag.publicTokenHash) {
    if (keepVehicle) {
      const pubSettings = keepVehicle.publicDisplaySettings || {
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        allowEmergency: true,
      };
      batch.set(doc(db, 'publicTagIndex', tag.publicTokenHash), {
        publicTokenHash: tag.publicTokenHash,
        tagId: tag.tagId,
        vehicleId: keepVehicle.vehicleId,
        ...(keepVehicle.organizationId ? { organizationId: keepVehicle.organizationId } : {}),
        vehicleType: keepVehicle.vehicleType || 'car',
        brand: keepVehicle.brand || 'Vehicle',
        model: keepVehicle.model || '',
        colour: keepVehicle.colour || '',
        publicDescription: keepVehicle.description || '',
        status: restoredStatus,
        allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
        allowMaskedCalls: pubSettings.allowMaskedCalls === true,
        allowEmergency: pubSettings.allowEmergency !== false,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(doc(db, 'publicTagIndex', tag.publicTokenHash), {
        publicTokenHash: tag.publicTokenHash,
        tagId: tag.tagId,
        vehicleType: 'car',
        brand: '',
        model: '',
        colour: '',
        publicDescription: '',
        status: restoredStatus,
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        allowEmergency: true,
        updatedAt: serverTimestamp(),
      });
    }
  }

  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'TAG_REVOKE_CANCELLED',
    entityType: 'qrTag',
    entityId: tag.tagId,
    details: {
      restoredStatus,
      vehicleId: keepVehicle?.vehicleId || null,
      detachedReason,
    },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return {
    status: restoredStatus,
    vehicleId: keepVehicle?.vehicleId || null,
    isPaid,
    detachedReason,
  };
}

export async function deleteRevokedTagDirect(uid: string, tag: QrTag): Promise<void> {
  if (tag.status !== 'revoked') {
    throw new Error('Only revoked QR tags can be permanently deleted. Revoke the tag first.');
  }
  const batch = writeBatch(db);
  if (tag.publicTokenHash) {
    batch.delete(doc(db, 'publicTagIndex', tag.publicTokenHash));
  }
  batch.delete(doc(db, 'tagRouting', tag.tagId));
  batch.delete(doc(db, 'qrTags', tag.tagId));
  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'REVOKED_TAG_DELETED',
    entityType: 'qrTag',
    entityId: tag.tagId,
    details: { tagType: tag.tagType, vehicleId: tag.vehicleId || null },
    timestamp: serverTimestamp(),
  });
  await batch.commit();
}

export async function deleteVehicleDirect(
  uid: string,
  vehicleId: string
): Promise<{ deletedTags: number; revokedTags: number; deletedDocuments: number }> {
  const { query: fsQuery, where: fsWhere } = await import('firebase/firestore');
  const [tagsSnap, docsSnap] = await Promise.all([
    getDocs(
      fsQuery(
        collection(db, 'qrTags'),
        fsWhere('ownerId', '==', uid),
        fsWhere('vehicleId', '==', vehicleId)
      )
    ),
    getDocs(
      fsQuery(
        collection(db, 'vehicleDocuments'),
        fsWhere('ownerId', '==', uid),
        fsWhere('vehicleId', '==', vehicleId)
      )
    ),
  ]);

  const batch = writeBatch(db);
  let deletedTags = 0;
  let revokedTags = 0;

  for (const tagDoc of tagsSnap.docs) {
    const t = tagDoc.data() as QrTag;
    if (t.status === 'revoked') {
      if (t.publicTokenHash) {
        batch.delete(doc(db, 'publicTagIndex', t.publicTokenHash));
      }
      batch.delete(doc(db, 'tagRouting', t.tagId));
      batch.delete(doc(db, 'qrTags', t.tagId));
      deletedTags++;
    } else {
      batch.update(doc(db, 'qrTags', t.tagId), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'tagRouting', t.tagId),
        {
          tagId: t.tagId,
          ownerId: t.ownerId || uid,
          vehicleId,
          status: 'revoked',
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      if (t.publicTokenHash) {
        batch.update(doc(db, 'publicTagIndex', t.publicTokenHash), {
          status: 'revoked',
          updatedAt: serverTimestamp(),
        });
      }
      revokedTags++;
    }
  }

  for (const vDoc of docsSnap.docs) {
    batch.delete(doc(db, 'vehicleDocuments', vDoc.id));
  }

  batch.delete(doc(db, 'vehicles', vehicleId));
  const auditId = generateIdBrowser('aud');
  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'VEHICLE_DELETED',
    entityType: 'vehicle',
    entityId: vehicleId,
    details: { deletedTags, revokedTags, deletedDocuments: docsSnap.size },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return { deletedTags, revokedTags, deletedDocuments: docsSnap.size };
}
