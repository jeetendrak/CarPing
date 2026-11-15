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

export const DEFAULT_PRODUCTS: CatalogProduct[] = [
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

export interface IssueCategoryItem {
  id: string;
  label: string;
  defaultUrgency: 'low' | 'medium' | 'high' | 'emergency';
  description: string;
}

export const DEFAULT_ISSUE_CATEGORIES: IssueCategoryItem[] = [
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
