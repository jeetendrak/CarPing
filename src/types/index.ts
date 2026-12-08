export type LanguageCode = 'en' | 'hi' | 'mr';

export type UserRole =
  | 'user'
  | 'admin'
  | 'superadmin'
  | 'owner'
  | 'family_member'
  | 'security_guard'
  | 'org_admin'
  | 'super_admin';

export type VehicleType = 'car' | 'bike' | 'scooter' | 'ev' | 'commercial' | 'other';

export type TagStatus =
  | 'reserved'
  | 'pending_activation'
  | 'active'
  | 'temporarily_disabled'
  | 'lost'
  | 'suspended'
  | 'revoked'
  | 'transferred';

export interface CarPingUser {
  userId: string;
  fullName: string;
  preferredLanguage: LanguageCode;
  role: UserRole;
  accountStatus: 'active' | 'suspended';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrivateProfile {
  userId: string;
  email: string;
  phone?: string;
  alternatePhone?: string;
  whatsappNumber?: string;
  phoneVerificationStatus?: 'unverified' | 'verified';
  whatsappVerificationStatus?: 'unverified' | 'verified';
  preferences: {
    inAppAlerts: boolean;
    emailAlerts: boolean;
    smsAlerts: boolean;
    whatsappAlerts: boolean;
  };
  privacySettings: {
    allowAnonymousMessages: boolean;
    allowMaskedCalls: boolean;
    enableEmergencyNotifications: boolean;
  };
  updatedAt?: unknown;
}

export interface Vehicle {
  vehicleId: string;
  ownerId: string;
  householdId?: string;
  organizationId?: string;
  vehicleType: VehicleType;
  brand: string;
  model: string;
  registrationNumber: string;
  colour?: string;
  description?: string;
  parkingLocation?: string;
  parkingSlot?: string;
  publicDisplaySettings?: {
    allowAnonymousMessages: boolean;
    allowMaskedCalls: boolean;
    allowEmergency: boolean;
  };
  status: 'active' | 'inactive' | 'sold';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QrTag {
  tagId: string;
  publicToken?: string;
  publicTokenHash: string;
  ownerId?: string;
  vehicleId?: string;
  organizationId?: string;
  orderId?: string;
  paymentStatus?: 'pending' | 'paid' | 'failed' | 'refunded';
  tagType: 'digital' | 'physical_car' | 'physical_bike' | 'fleet' | 'society';
  status: TagStatus;
  scanCount?: number;
  activatedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AlertRecord {
  alertId: string;
  tagId: string;
  vehicleId: string;
  ownerId: string;
  organizationId?: string;
  vehicleLabel?: string;
  issueCategory: string;
  message?: string;
  gateNumber?: string;
  parkingSlot?: string;
  locationDescription?: string;
  urgency: 'low' | 'medium' | 'high' | 'emergency';
  visitorReference?: string;
  conversationId?: string;
  status: 'new' | 'acknowledged' | 'in_progress' | 'resolved' | 'closed';
  createdAt?: unknown;
  updatedAt?: unknown;
  resolvedAt?: unknown;
}

export interface ConversationRecord {
  /**
   * Legacy Firestore conversation shape. This record includes the visitor token
   * hash for existing consumers; do not serialize it to browser responses.
   */
  conversationId: string;
  alertId: string;
  tagId?: string;
  vehicleId?: string;
  ownerId: string;
  visitorTokenHash: string;
  vehicleLabel?: string;
  issueCategory?: string;
  status:
    | 'new'
    | 'active'
    | 'waiting_for_owner'
    | 'waiting_for_visitor'
    | 'resolved'
    | 'closed'
    | 'expired'
    | 'suspended';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type MessageSenderType = 'visitor' | 'owner' | 'system';

export type MessageChannel = 'web' | 'whatsapp';

/** Canonical message stored at conversations/{conversationId}/messages/{messageId}. */
export type CanonicalMessage = {
  messageId: string;
  conversationId: string;
  text: string;
  channel: MessageChannel;
  /** Firestore server timestamp. Kept unknown to match existing shared timestamp conventions. */
  createdAt: unknown;
  /** Per-conversation monotonic ordering key used by server-side notification deltas. */
  sequence?: number;
  schemaVersion: 1;
} & (
  | { senderType: 'visitor'; senderId?: never }
  | { senderType: 'owner'; senderId: string }
  | { senderType: 'system'; senderId?: never }
);

/** Browser-safe message shape returned to anonymous visitors. */
export interface VisitorMessageProjection {
  messageId: string;
  conversationId: string;
  senderType: MessageSenderType;
  text: string;
  channel: MessageChannel;
  createdAt: unknown;
  schemaVersion: 1;
}

/** Browser-safe message shape returned to an authenticated conversation owner. */
export interface OwnerMessageProjection extends VisitorMessageProjection {
  /** Verified owner UID for owner messages; omitted for visitor messages. */
  senderId?: string;
}

/** Minimum public conversation context returned to a visitor through the API. */
export interface VisitorConversationProjection {
  conversationId: string;
  status: ConversationRecord['status'];
  vehicleLabel?: string;
  issueCategory?: string;
}

/**
 * Legacy Firestore message shape. Existing data uses `message` and may contain
 * an unconstrained deliveryStatus; retain this type for compatibility reads.
 */
export interface LegacyMessageRecord {
  messageId: string;
  conversationId: string;
  senderType: MessageSenderType;
  message: string;
  deliveryStatus?: string;
  createdAt?: unknown;
}

/** @deprecated Use LegacyMessageRecord for old documents or CanonicalMessage for new messages. */
export type MessageRecord = LegacyMessageRecord;

export interface HouseholdMember {
  membershipId: string;
  householdId: string;
  primaryOwnerId: string;
  userId?: string;
  memberEmail: string;
  role: 'primary_owner' | 'co_manager' | 'alert_viewer' | 'alert_responder';
  permissions: {
    viewVehicles: boolean;
    readAlerts: boolean;
    replyAlerts: boolean;
    downloadQr: boolean;
    editVehicles: boolean;
  };
  status: 'invited' | 'active' | 'revoked';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Organization {
  organizationId: string;
  ownerId: string;
  societyId?: string;
  name: string;
  type:
    | 'housing_society'
    | 'apartment_complex'
    | 'office'
    | 'parking_operator'
    | 'fleet_company';
  area?: string;
  city?: string;
  state?: string;
  pincode?: string;
  address?: string;
  registrationNo?: string;
  blocks?: string[];
  parkingZones?: string[];
  status: 'active' | 'pending' | 'suspended';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OrganizationMember {
  membershipId: string;
  organizationId: string;
  userId?: string;
  email: string;
  fullName?: string;
  role: 'org_admin' | 'security_guard' | 'resident' | 'employee' | 'fleet_manager';
  permissions?: Record<string, boolean>;
  status: 'invited' | 'active' | 'revoked';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EmergencyContact {
  contactId: string;
  ownerId: string;
  name: string;
  phone: string;
  relationship: string;
  notifyOnEmergency: boolean;
  consentGiven: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VehicleDocument {
  documentId: string;
  vehicleId: string;
  ownerId: string;
  documentType: 'insurance' | 'puc' | 'permit' | 'fitness' | 'rc' | 'other';
  name: string;
  expiryDate: string;
  reminderDays?: number[];
  fileUrl?: string;
  status?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OrderRecord {
  orderId: string;
  userId: string;
  organizationId?: string;
  items: Array<{
    productId: string;
    name: string;
    tagType: string;
    tagCount: number;
    quantity: number;
    unitPriceInr: number;
  }>;
  subtotal: number;
  shippingFee: number;
  discountAmount: number;
  totalAmount: number;
  currency: 'INR';
  paymentStatus: 'pending' | 'paid' | 'failed' | 'refunded';
  fulfilmentStatus: 'pending' | 'processing' | 'ready' | 'shipped' | 'delivered' | 'cancelled';
  invoiceNumber?: string;
  shippingDetails?: Record<string, string>;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CatalogProduct {
  id: string;
  name: string;
  tagline: string;
  priceInr: number;
  type: 'digital' | 'physical' | 'pack' | 'society' | 'fleet';
  tagType: 'digital' | 'physical_car' | 'physical_bike' | 'society' | 'fleet';
  tagCount: number;
  shippingFeeInr: number;
  requiresShipping: boolean;
  features: string[];
  recommended?: boolean;
}

export interface SocietyDirectoryEntry {
  societyId: string;
  name: string;
  area?: string;
  city: string;
  state?: string;
  pincode?: string;
  address?: string;
  type: Organization['type'];
  registrationNo?: string;
  blocks?: string[];
  parkingZones?: string[];
  status: 'active' | 'inactive';
  source: 'import' | 'admin' | 'request_approved';
  searchText?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SocietyRequestRecord {
  requestId: string;
  requestedByUid: string;
  requestedByEmail: string;
  requestedByName?: string;
  societyName: string;
  area?: string;
  city: string;
  state?: string;
  pincode?: string;
  address?: string;
  organizationType: Organization['type'];
  registrationNo?: string;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNotes?: string;
  reviewedBy?: string;
  reviewedAt?: unknown;
  approvedSocietyId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type PaymentGatewayId = 'razorpay' | 'cashfree' | 'easebuzz' | 'google_upi';

export type PaymentGatewayMode = 'sandbox' | 'live';

export interface PublicPaymentGatewayInfo {
  gatewayId: PaymentGatewayId;
  name: string;
  tagline: string;
  enabled: boolean;
  mode: PaymentGatewayMode;
  configured: boolean;
  active: boolean;
  supportsSdk: boolean;
  publicConfig: {
    keyId?: string;
    upiId?: string;
    merchantName?: string;
    merchantCode?: string;
  };
}

export interface AdminPaymentGatewayConfig {
  gatewayId: PaymentGatewayId;
  name: string;
  tagline: string;
  enabled: boolean;
  active: boolean;
  mode: PaymentGatewayMode;
  configured: boolean;
  idLabel: string;
  secretLabel: string;
  supportsWebhookSecret: boolean;
  primaryId: string;
  secondaryName: string;
  merchantCode: string;
  hasSecret: boolean;
  secretMasked: string;
  hasWebhookSecret: boolean;
  webhookSecretMasked: string;
  webhookPath?: string;
  envFallbackActive?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export type FeatureFlagKey =
  | 'storeOrders'
  | 'digitalQrGeneration'
  | 'physicalStickerActivation'
  | 'anonymousChat'
  | 'maskedCalling'
  | 'emergencyAlerts'
  | 'soundAndPopupNotifications'
  | 'familySharing'
  | 'organizationPortal'
  | 'societyDirectoryAutocomplete'
  | 'guardIncidentPortal'
  | 'vehicleDocumentsVault'
  | 'multiLanguageSwitcher';

export type FeatureFlagsConfig = Record<FeatureFlagKey, boolean>;

