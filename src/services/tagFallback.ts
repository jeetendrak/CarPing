import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase.ts';
import type { CatalogProduct, LanguageCode, QrTag, TagStatus, Vehicle } from '../types/index.ts';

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

export async function createDigitalTagDirect(
  uid: string,
  vehicle: Vehicle
): Promise<{ tagId: string; publicToken: string }> {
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
    vehicleId: vehicle.vehicleId,
    ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
    tagType: 'digital',
    status: 'active',
    scanCount: 0,
    activatedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'publicTagIndex', publicTokenHash), {
    publicTokenHash,
    tagId,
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

  batch.set(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: uid,
    vehicleId: vehicle.vehicleId,
    ...(vehicle.organizationId ? { organizationId: vehicle.organizationId } : {}),
    status: 'active',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'DIGITAL_QR_GENERATED',
    entityType: 'qrTag',
    entityId: tagId,
    details: { vehicleId: vehicle.vehicleId },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return { tagId, publicToken };
}

export async function createLiveTestKitDirect(
  uid: string
): Promise<{ vehicleId: string; tagId: string; publicToken: string }> {
  const vehicleId = generateIdBrowser('veh');
  const tagId = generateIdBrowser('tag');
  const publicToken = generateSecureTokenBrowser(24);
  const publicTokenHash = await sha256HexBrowser(publicToken);
  const auditId = generateIdBrowser('aud');

  const batch = writeBatch(db);
  batch.set(doc(db, 'vehicles', vehicleId), {
    vehicleId,
    ownerId: uid,
    vehicleType: 'car',
    brand: 'Tata',
    model: 'Nexon EV',
    registrationNumber: 'MH 12 CP 2026',
    colour: 'Silver',
    description: 'Live CarPing test vehicle near main gate',
    parkingLocation: 'Residency Parking',
    parkingSlot: 'A-101',
    publicDisplaySettings: {
      allowAnonymousMessages: true,
      allowMaskedCalls: false,
      allowEmergency: true,
    },
    status: 'active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'qrTags', tagId), {
    tagId,
    publicToken,
    publicTokenHash,
    ownerId: uid,
    vehicleId,
    tagType: 'digital',
    status: 'active',
    scanCount: 0,
    activatedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'publicTagIndex', publicTokenHash), {
    publicTokenHash,
    tagId,
    vehicleId,
    vehicleType: 'car',
    brand: 'Tata',
    model: 'Nexon EV',
    colour: 'Silver',
    publicDescription: 'Live CarPing test vehicle near main gate',
    status: 'active',
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    allowEmergency: true,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'tagRouting', tagId), {
    tagId,
    ownerId: uid,
    vehicleId,
    status: 'active',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'auditLogs', auditId), {
    auditId,
    actorId: uid,
    action: 'LIVE_TEST_TAG_ACTIVATED',
    entityType: 'qrTag',
    entityId: tagId,
    details: { vehicleId },
    timestamp: serverTimestamp(),
  });

  await batch.commit();
  return { vehicleId, tagId, publicToken };
}

export async function updateTagStatusDirect(
  uid: string,
  tag: QrTag,
  nextStatus: TagStatus
): Promise<void> {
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
