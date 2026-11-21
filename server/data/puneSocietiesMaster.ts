import crypto from 'node:crypto';

export type MasterSocietyType =
  | 'housing_society'
  | 'apartment_complex'
  | 'office'
  | 'parking_operator'
  | 'fleet_company';

export interface MasterSocietySeed {
  name: string;
  area: string;
  city: string;
  state: string;
  pincode: string;
  address: string;
  type: MasterSocietyType;
  registrationNo?: string;
  blocks?: string[];
  parkingZones?: string[];
}

export interface PunePincodeMeta {
  pincode: string;
  area: string;
  city: string;
  zone: string;
  approxRegisteredCount?: number;
  lat: number;
  lon: number;
}

export const PUNE_PINCODE_CATALOG: PunePincodeMeta[] = [
  { pincode: '411001', area: 'Camp, Koregaon Park, Bund Garden, Somwar Peth', city: 'Pune', zone: 'Central & East Pune', approxRegisteredCount: 349, lat: 18.5245, lon: 73.8842 },
  { pincode: '411002', area: 'Rasta Peth, Raviwar Peth, Nana Peth, Shukrawar Peth', city: 'Pune', zone: 'Central Pune', approxRegisteredCount: 410, lat: 18.5135, lon: 73.8615 },
  { pincode: '411003', area: 'Khadki, Bopodi, Range Hills', city: 'Pune', zone: 'North Central Pune', approxRegisteredCount: 165, lat: 18.5679, lon: 73.8398 },
  { pincode: '411004', area: 'Deccan Gymkhana, Erandwane, Prabhat Road, Law College Road', city: 'Pune', zone: 'Central West Pune', approxRegisteredCount: 620, lat: 18.5135, lon: 73.8348 },
  { pincode: '411005', area: 'Shivajinagar, JM Road, Fergusson College Road', city: 'Pune', zone: 'Central Pune', approxRegisteredCount: 280, lat: 18.5308, lon: 73.8475 },
  { pincode: '411006', area: 'Kalyani Nagar, Yerwada, Shastri Nagar', city: 'Pune', zone: 'East Pune', approxRegisteredCount: 298, lat: 18.5495, lon: 73.8925 },
  { pincode: '411007', area: 'Aundh, Sanewadi, Ganeshkhind', city: 'Pune', zone: 'West Pune', approxRegisteredCount: 245, lat: 18.5580, lon: 73.8075 },
  { pincode: '411008', area: 'NCL, Pashan Road, Baner Phata', city: 'Pune', zone: 'West Pune', approxRegisteredCount: 190, lat: 18.5442, lon: 73.8090 },
  { pincode: '411009', area: 'Sahakar Nagar, Parvati, Aranyeshwar', city: 'Pune', zone: 'South Pune', approxRegisteredCount: 310, lat: 18.4876, lon: 73.8505 },
  { pincode: '411011', area: 'Kasba Peth, Somwar Peth, Mangalwar Peth', city: 'Pune', zone: 'Central Pune', approxRegisteredCount: 270, lat: 18.5210, lon: 73.8645 },
  { pincode: '411013', area: 'Magarpatta Cybercity, Hadapsar Industrial, Wanowrie Border', city: 'Pune', zone: 'East Pune', approxRegisteredCount: 185, lat: 18.5112, lon: 73.9212 },
  { pincode: '411014', area: 'Kharadi, Viman Nagar, Vadgaon Sheri, Chandan Nagar', city: 'Pune', zone: 'East IT Corridor', approxRegisteredCount: 858, lat: 18.5590, lon: 73.9320 },
  { pincode: '411015', area: 'Dhanori, Vishrantwadi, Kalas, Tingre Nagar', city: 'Pune', zone: 'North East Pune', approxRegisteredCount: 771, lat: 18.5845, lon: 73.8875 },
  { pincode: '411016', area: 'Model Colony, Senapati Bapat Road, Gokhalenagar', city: 'Pune', zone: 'Central West Pune', approxRegisteredCount: 240, lat: 18.5325, lon: 73.8315 },
  { pincode: '411017', area: 'Pimpri Gaon, Rahatani Border, Kalewadi', city: 'Pimpri-Chinchwad', zone: 'PCMC West', approxRegisteredCount: 320, lat: 18.6180, lon: 73.7915 },
  { pincode: '411018', area: 'Pimpri Colony, Nehru Nagar, Vallabh Nagar, Ajmera', city: 'Pimpri-Chinchwad', zone: 'PCMC Central', approxRegisteredCount: 410, lat: 18.6298, lon: 73.7997 },
  { pincode: '411019', area: 'Chinchwad, Chinchwad Gaon, Morwadi, Empire Estate', city: 'Pimpri-Chinchwad', zone: 'PCMC Central', approxRegisteredCount: 480, lat: 18.6492, lon: 73.7707 },
  { pincode: '411020', area: 'Khadki Range Hills, Botanical Garden, Aundh East', city: 'Pune', zone: 'North West Pune', approxRegisteredCount: 140, lat: 18.5625, lon: 73.8220 },
  { pincode: '411021', area: 'Bavdhan, Pashan, Sus Road', city: 'Pune', zone: 'West Pune', approxRegisteredCount: 510, lat: 18.5280, lon: 73.7745 },
  { pincode: '411026', area: 'Bhosari, Indrayani Nagar, Sector 1-7', city: 'Pimpri-Chinchwad', zone: 'PCMC North', approxRegisteredCount: 340, lat: 18.6340, lon: 73.8380 },
  { pincode: '411027', area: 'Pimple Saudagar, Pimple Nilakh, Sangvi, Aundh Annexe', city: 'Pimpri-Chinchwad', zone: 'PCMC South', approxRegisteredCount: 495, lat: 18.5890, lon: 73.8020 },
  { pincode: '411028', area: 'Hadapsar, Magarpatta City, Amanora Park Town, Sasane Nagar', city: 'Pune', zone: 'East Pune', approxRegisteredCount: 792, lat: 18.5105, lon: 73.9275 },
  { pincode: '411030', area: 'Sadashiv Peth, Narayan Peth, Shanivar Peth, Tilak Road', city: 'Pune', zone: 'Central Pune', approxRegisteredCount: 540, lat: 18.5094, lon: 73.8479 },
  { pincode: '411033', area: 'Chinchwad East, Punawale, Thergaon, Tathawade', city: 'Pimpri-Chinchwad', zone: 'PCMC West', approxRegisteredCount: 460, lat: 18.6285, lon: 73.7525 },
  { pincode: '411035', area: 'Akurdi, Pradhikaran Sector 25-27', city: 'Pimpri-Chinchwad', zone: 'PCMC West', approxRegisteredCount: 285, lat: 18.6486, lon: 73.7642 },
  { pincode: '411036', area: 'Mundhwa, Keshav Nagar, Ghorpadi', city: 'Pune', zone: 'East Pune', approxRegisteredCount: 120, lat: 18.5290, lon: 73.9365 },
  { pincode: '411037', area: 'Bibwewadi, Market Yard, Gultekdi, Salisbury Park', city: 'Pune', zone: 'South Central Pune', approxRegisteredCount: 470, lat: 18.4810, lon: 73.8685 },
  { pincode: '411038', area: 'Kothrud, Paud Road, Ideal Colony, Dahanukar Colony', city: 'Pune', zone: 'West Pune', approxRegisteredCount: 918, lat: 18.5074, lon: 73.8077 },
  { pincode: '411039', area: 'Bhosari MIDC, Dighi Road, Charholi Border', city: 'Pimpri-Chinchwad', zone: 'PCMC North East', approxRegisteredCount: 215, lat: 18.6294, lon: 73.8482 },
  { pincode: '411040', area: 'Wanowrie, Fatima Nagar, Kedari Nagar', city: 'Pune', zone: 'South East Pune', approxRegisteredCount: 365, lat: 18.4963, lon: 73.9014 },
  { pincode: '411041', area: 'Dhayari, Nanded City, Narhe, Vadgaon Budruk', city: 'Pune', zone: 'South West Pune', approxRegisteredCount: 490, lat: 18.4589, lon: 73.7985 },
  { pincode: '411042', area: 'Swargate, Mukund Nagar, Guruwar Peth', city: 'Pune', zone: 'Central South Pune', approxRegisteredCount: 230, lat: 18.5018, lon: 73.8636 },
  { pincode: '411043', area: 'Dhankawadi, Balaji Nagar, Chintamani Nagar', city: 'Pune', zone: 'South Pune', approxRegisteredCount: 380, lat: 18.4665, lon: 73.8548 },
  { pincode: '411044', area: 'Nigdi, Yamunanagar, Nigdi Pradhikaran', city: 'Pimpri-Chinchwad', zone: 'PCMC North West', approxRegisteredCount: 425, lat: 18.6656, lon: 73.7654 },
  { pincode: '411045', area: 'Baner, Balewadi, Balewadi High Street, Pancard Club Road', city: 'Pune', zone: 'West IT Corridor', approxRegisteredCount: 527, lat: 18.5640, lon: 73.7820 },
  { pincode: '411046', area: 'Katraj, Ambegaon Budruk, Sukhsagar Nagar, Dattanagar', city: 'Pune', zone: 'South Pune', approxRegisteredCount: 640, lat: 18.4460, lon: 73.8510 },
  { pincode: '411047', area: 'Lohegaon, Porwal Road, Dhanori Extension', city: 'Pune', zone: 'North East Pune', approxRegisteredCount: 310, lat: 18.6001, lon: 73.9302 },
  { pincode: '411048', area: 'Kondhwa Budruk, Kondhwa Khurd, NIBM Road, Yewalewadi', city: 'Pune', zone: 'South East Pune', approxRegisteredCount: 590, lat: 18.4695, lon: 73.8891 },
  { pincode: '411051', area: 'Sinhagad Road, Anand Nagar, Manik Baug, Hingne Khurd', city: 'Pune', zone: 'South West Pune', approxRegisteredCount: 530, lat: 18.4744, lon: 73.8226 },
  { pincode: '411052', area: 'Karve Nagar, Hingne Home Colony, Navasahyadri', city: 'Pune', zone: 'South West Pune', approxRegisteredCount: 445, lat: 18.4910, lon: 73.8211 },
  { pincode: '411057', area: 'Wakad, Hinjewadi Phase 1-3, Marunji, Kaspate Vasti', city: 'Pune', zone: 'West IT Corridor', approxRegisteredCount: 685, lat: 18.5950, lon: 73.7538 },
  { pincode: '411058', area: 'Warje, Warje Malwadi, Atul Nagar, Popular Nagar', city: 'Pune', zone: 'South West Pune', approxRegisteredCount: 390, lat: 18.4820, lon: 73.8012 },
  { pincode: '411060', area: 'Undri, NIBM Annexe, Mohammed Wadi, Pisoli', city: 'Pune', zone: 'South East Pune', approxRegisteredCount: 360, lat: 18.4526, lon: 73.9114 },
  { pincode: '411061', area: 'Pimple Gurav, Kate Puram, New Sangvi', city: 'Pimpri-Chinchwad', zone: 'PCMC South', approxRegisteredCount: 255, lat: 18.5880, lon: 73.8170 },
  { pincode: '412101', area: 'Ravet, Dehu Road, Kiwale, Gahunje', city: 'Pimpri-Chinchwad', zone: 'PCMC North West', approxRegisteredCount: 295, lat: 18.6502, lon: 73.7433 },
  { pincode: '412105', area: 'Moshi, Chikhali, Spine Road', city: 'Pimpri-Chinchwad', zone: 'PCMC North', approxRegisteredCount: 260, lat: 18.6725, lon: 73.8505 },
  { pincode: '412207', area: 'Wagholi, Kesnand, Bakori Road', city: 'Pune', zone: 'East Pune Outskirts', approxRegisteredCount: 290, lat: 18.5808, lon: 73.9787 },
  { pincode: '412308', area: 'Fursungi, Bhekrai Nagar, Phursungi IT Park', city: 'Pune', zone: 'South East Outskirts', approxRegisteredCount: 210, lat: 18.4810, lon: 73.9633 },
];

export const PUNE_MASTER_SOCIETIES: MasterSocietySeed[] = [
  // 411045 - Baner & Balewadi
  { name: 'ANP Privado', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Pancard Club Road, Baner, Pune 411045', type: 'apartment_complex', blocks: ['Tower A', 'Tower B', 'Tower C'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Lodha Massimo', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Pancard Club Road, Baner, Pune 411045', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Podium', 'Visitor Bay'] },
  { name: 'Kasturi The Balmoral Hillside', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner-Sus Road, Baner, Pune 411045', type: 'apartment_complex', blocks: ['Wing A', 'Wing B', 'Wing C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Blossom N Springs CHS', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner-Pashan Link Road, Baner, Pune 411045', type: 'housing_society', blocks: ['Building A', 'Building B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Shubhashree Co-operative Housing Society', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Veerbhadra Nagar, Baner, Pune 411045', type: 'housing_society', blocks: ['Wing A', 'Wing B', 'Wing C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Rajyog Co-operative Housing Society', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Veerbhadra Nagar, Baner, Pune 411045', type: 'housing_society', blocks: ['Wing A', 'Wing B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Kumar Piccadilly', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner Road, Baner, Pune 411045', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Kalpataru Exquisite', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Wakad-Baner Road, Baner, Pune 411045', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Irene Tower Co-operative Housing Society', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Aundh-Baner Link Road, Baner, Pune 411045', type: 'housing_society', blocks: ['Tower A', 'Tower B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Gulmarg Co-operative Housing Society', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner Gaon, Baner, Pune 411045', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Aditiq Ribera CHS', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner Road, Baner, Pune 411045', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Hill View Residency CHS', area: 'Baner', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Baner Hill Slope, Baner, Pune 411045', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Mantra Meridian', area: 'Balewadi', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Balewadi High Street Road, Balewadi, Pune 411045', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'VJ Palladio Presidential Suites', area: 'Balewadi', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Near Balewadi Stadium, Balewadi, Pune 411045', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Ganga Kingston', area: 'Balewadi', city: 'Pune', state: 'Maharashtra', pincode: '411045', address: 'Balewadi Phata, Balewadi, Pune 411045', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },

  // 411057 - Wakad & Hinjewadi
  { name: 'Goel Ganga Greenfinity', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Datta Mandir Road, Wakad, Pune 411057', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Park Ivory CHS', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Kaspate Vasti, Wakad, Pune 411057', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Mont Vert Tropez', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Kaspate Vasti, Wakad, Pune 411057', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Golden Palms Society', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Bhumkar Nagar, Wakad, Pune 411057', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Solitaire Paradise Co-operative Housing Society', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Shankar Kalat Nagar, Wakad, Pune 411057', type: 'housing_society', blocks: ['Wing A', 'Wing B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Padmavati Dhara Housing Society', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Wakad Road, Wakad, Pune 411057', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Ashiana Town Wakad', area: 'Wakad', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Wakad-Hinjewadi Link, Wakad, Pune 411057', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Blue Ridge Integrated Township', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Hinjewadi Phase 1, Rajiv Gandhi Infotech Park, Pune 411057', type: 'apartment_complex', blocks: ['T1', 'T2', 'T3', 'T4', 'T5'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Megapolis Splendour & Sunshine Township', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Hinjewadi Phase 3, Pune 411057', type: 'apartment_complex', blocks: ['R1', 'R2', 'R3', 'S1', 'S2'], parkingZones: ['Basement 1', 'Podium', 'Visitor Bay'] },
  { name: 'Godrej 24 Hinjewadi', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Hinjewadi Phase 1, Pune 411057', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Godrej Woodsville', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Hinjewadi Phase 1, Pune 411057', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kolte Patil Life Republic', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'Marunji-Hinjewadi Road, Pune 411057', type: 'apartment_complex', blocks: ['R4', 'R10', 'R16', 'Atmos'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Rajiv Gandhi Infotech Park (Phase 1-3)', area: 'Hinjewadi', city: 'Pune', state: 'Maharashtra', pincode: '411057', address: 'MIDC Hinjewadi Phase 1, Pune 411057', type: 'office', blocks: ['Phase 1', 'Phase 2', 'Phase 3'], parkingZones: ['MLCP', 'Basement 1', 'Visitor Bay'] },

  // 411038 - Kothrud & Bavdhan Khurd
  { name: 'Mahatma Society CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Paud Road, Kothrud, Pune 411038', type: 'housing_society', blocks: ['Sector A', 'Sector B', 'Sector C'], parkingZones: ['Open Bay', 'Visitor Bay'] },
  { name: 'Sobha Nesara', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Chandni Chowk, Kothrud, Pune 411038', type: 'apartment_complex', blocks: ['Wing 1', 'Wing 2', 'Wing 3'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Venkatesh Viom', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Paud Road, Kothrud, Pune 411038', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Lodha Palais', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'MIT College Road, Kothrud, Pune 411038', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Parisar CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Near Vanaz Corner, Paud Road, Kothrud, Pune 411038', type: 'housing_society', blocks: ['A', 'B', 'C', 'D', 'E'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Kumar Hill View Residency', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Rambaug Colony, Paud Road, Kothrud, Pune 411038', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Kumar Shantiniketan CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Ideal Colony, Kothrud, Pune 411038', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Dahanukar Colony CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Dahanukar Colony, Kothrud, Pune 411038', type: 'housing_society', blocks: ['Lane 1', 'Lane 2', 'Lane 3'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Ideal Colony CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Paud Road, Kothrud, Pune 411038', type: 'housing_society', blocks: ['Block A', 'Block B'], parkingZones: ['Open Bay', 'Visitor Bay'] },
  { name: 'Kumbre Garden CHS', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Dahanukar Colony, Kothrud, Pune 411038', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Springfield Co-operative Housing Society', area: 'Kothrud', city: 'Pune', state: 'Maharashtra', pincode: '411038', address: 'Bhusari Colony, Kothrud, Pune 411038', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },

  // 411021 - Bavdhan, Pashan, Sus
  { name: 'Windmill Village CHS', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'NDA Pashan Road, Bavdhan, Pune 411021', type: 'housing_society', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Goel Ganga Legend', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'NDA Road, Bavdhan, Pune 411021', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Puraniks Abitante Fiore', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'Bavdhan Khurd, Pune 411021', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Geras Isle Royale', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'NDA Pashan Road, Bavdhan, Pune 411021', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kolte Patil 24K Stargaze', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'Bavdhan, Pune 411021', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Silvermoon CHS', area: 'Bavdhan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'NDA Road, Bavdhan, Pune 411021', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Kubera Bahaar Co-operative Housing Society', area: 'Pashan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'Baner-Pashan Link Road, Pashan, Pune 411021', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Mont Vert Mirage', area: 'Pashan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'Pashan-Sus Road, Pashan, Pune 411021', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Alpine Ridge CHS', area: 'Pashan', city: 'Pune', state: 'Maharashtra', pincode: '411021', address: 'Pashan Road, Pashan, Pune 411021', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // 411007 - Aundh
  { name: 'Aviraj Co-operative Housing Society', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'Park Avenue Lane, Aundh, Pune 411007', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Chintamani CHS Aundh', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'DP Road, Aundh, Pune 411007', type: 'housing_society', blocks: ['Wing A', 'Wing B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Kalpanamati CHS', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'Near Bremen Chowk, Aundh, Pune 411007', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Soham Eternity', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'ITI Road, Aundh, Pune 411007', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Rohan Nilay CHS', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'Spicer College Road, Aundh, Pune 411007', type: 'housing_society', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Kumar Prerana CHS', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'DP Road, Aundh, Pune 411007', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Megha Terrace Co-operative Housing Society Ltd', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'Sanewadi, Aundh, Pune 411007', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Sanghvi Nagar CHS', area: 'Aundh', city: 'Pune', state: 'Maharashtra', pincode: '411007', address: 'Sanghvi Nagar, Aundh, Pune 411007', type: 'housing_society', blocks: ['Block A', 'Block B'], parkingZones: ['Open Bay', 'Stilt'] },

  // 411014 - Kharadi & Viman Nagar
  { name: 'Panchshil Towers Kharadi', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Vitthal Nagar, Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['Tower A', 'Tower B', 'Tower C', 'Tower D'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Forest County CHS', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'EON IT Park Road, Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['Maple', 'Oak', 'Cedar', 'Pine'], parkingZones: ['Basement 1', 'Podium', 'Visitor Bay'] },
  { name: 'Marvel Zephyr', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'EON Free Zone Road, Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Gera World of Joy', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Upper Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'VTP Pegasus', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'New Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['T1', 'T2', 'T3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Nyati Elysia', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Rakshak Nagar, Kharadi, Pune 411014', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Godrej Park Vista', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Kharadi Annexe, Pune 411014', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'EON Free Zone IT Park', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'MIDC Knowledge Park, Kharadi, Pune 411014', type: 'office', blocks: ['Cluster A', 'Cluster B', 'Cluster C', 'Cluster D'], parkingZones: ['MLCP', 'Basement 1', 'Visitor Bay'] },
  { name: 'World Trade Center Pune', area: 'Kharadi', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Kharadi Dholepatil Farms Road, Pune 411014', type: 'office', blocks: ['Tower 1', 'Tower 2', 'Tower 3', 'Tower 4'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Marvel Diva', area: 'Viman Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Viman Nagar, Pune 411014', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Primavera', area: 'Viman Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Datta Mandir Chowk, Viman Nagar, Pune 411014', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Lunkad Sky Lounge', area: 'Viman Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Kalyani Nagar-Viman Nagar Link Road, Pune 411014', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Eden Garden Co-operative Housing Society', area: 'Viman Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Nagar Road, Viman Nagar, Pune 411014', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Clover Park CHS', area: 'Viman Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411014', address: 'Viman Nagar, Pune 411014', type: 'housing_society', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Stilt', 'Open Bay'] },

  // 411028 & 411013 - Hadapsar & Magarpatta
  { name: 'Magarpatta City Cosmos CHS', area: 'Magarpatta', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Magarpatta City, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B', 'C', 'D', 'E'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Magarpatta City Iris CHS', area: 'Magarpatta', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Magarpatta City, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Magarpatta City Heliconia CHS', area: 'Magarpatta', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Magarpatta City, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Magarpatta City Zinnia CHS', area: 'Magarpatta', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Magarpatta City, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Amanora Park Town Future Towers', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Amanora Park Town, Hadapsar, Pune 411028', type: 'apartment_complex', blocks: ['Wing A', 'Wing B', 'Wing C'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Amanora Aspire Towers', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Amanora Park Town, Hadapsar, Pune 411028', type: 'apartment_complex', blocks: ['T1', 'T2', 'T3', 'T4'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Santorini', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Sasane Nagar, Hadapsar, Pune 411028', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Runwal Seagull CHS', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Handewadi Road, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Dreams Aakruti Co-operative Housing Society Ltd', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Kalepadal, Hadapsar, Pune 411028', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Vaibhav Heights Co-operative Housing Society Ltd', area: 'Hadapsar', city: 'Pune', state: 'Maharashtra', pincode: '411028', address: 'Hadapsar Gaon, Pune 411028', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Cybercity Magarpatta', area: 'Magarpatta', city: 'Pune', state: 'Maharashtra', pincode: '411013', address: 'Magarpatta City, Hadapsar, Pune 411013', type: 'office', blocks: ['Tower 1', 'Tower 2', 'Tower 4', 'Tower 6', 'Tower 9'], parkingZones: ['MLCP', 'Basement 1', 'Visitor Bay'] },

  // 411006 - Kalyani Nagar & Yerwada
  { name: 'Sagitarius Bluegrass Residences', area: 'Kalyani Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Central Avenue, Kalyani Nagar, Pune 411006', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Clover Verde CHS', area: 'Kalyani Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Lane 7, Kalyani Nagar, Pune 411006', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Kruti CHS', area: 'Kalyani Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Kalyani Nagar, Pune 411006', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Bramhacorp The Collection', area: 'Kalyani Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Nagar Road, Kalyani Nagar, Pune 411006', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Nyati Evoque', area: 'Kalyani Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Kalyani Nagar, Pune 411006', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Commerzone IT Park Yerwada', area: 'Yerwada', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Samrat Ashok Path, Yerwada, Pune 411006', type: 'office', blocks: ['Building 1', 'Building 2', 'Building 4', 'Building 6', 'Building 8'], parkingZones: ['Basement 1', 'MLCP', 'Visitor Bay'] },
  { name: 'Maharashtra Co-operative Housing Society Yerwada', area: 'Yerwada', city: 'Pune', state: 'Maharashtra', pincode: '411006', address: 'Jail Road, Yerwada, Pune 411006', type: 'housing_society', blocks: ['Sector A', 'Sector B'], parkingZones: ['Open Bay', 'Stilt'] },

  // 411001 - Koregaon Park & Camp
  { name: 'Yoo Pune by Panchshil', area: 'Koregaon Park', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'Hadapsar-Koregaon Park Annex, Pune 411001', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3', 'Tower 4', 'Tower 5', 'Tower 6'], parkingZones: ['Basement 1', 'Basement 2', 'Visitor Bay'] },
  { name: 'Panchshil Forest Castle', area: 'Koregaon Park', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'North Main Road, Koregaon Park, Pune 411001', type: 'apartment_complex', blocks: ['Block A', 'Block B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Vascon Windermere', area: 'Koregaon Park', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'Lane 7, Koregaon Park, Pune 411001', type: 'apartment_complex', blocks: ['Wing A', 'Wing B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Marvel Altius', area: 'Koregaon Park', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'Koregaon Park Annex, Pune 411001', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Aashiyana Palace Co-operative Housing Society Ltd', area: 'Bund Garden', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'Bund Garden Road, Pune 411001', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Bramhacorp Hues of Sky', area: 'Camp', city: 'Pune', state: 'Maharashtra', pincode: '411001', address: 'MG Road Border, Camp, Pune 411001', type: 'apartment_complex', blocks: ['Tower A'], parkingZones: ['Basement 1', 'Visitor Bay'] },

  // 411036 - Mundhwa & Keshav Nagar
  { name: 'Godrej Infinity', area: 'Keshav Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411036', address: 'Keshav Nagar, Mundhwa, Pune 411036', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D', 'E'], parkingZones: ['Basement 1', 'Podium', 'Visitor Bay'] },
  { name: 'Godrej Elaris', area: 'Mundhwa', city: 'Pune', state: 'Maharashtra', pincode: '411036', address: 'Mundhwa-Kharadi Road, Pune 411036', type: 'apartment_complex', blocks: ['T1', 'T2', 'T3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Goel Ganga Jewels', area: 'Keshav Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411036', address: 'Keshav Nagar, Mundhwa, Pune 411036', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },

  // 412207 - Wagholi
  { name: 'Kolte Patil Ivy Estate', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Nagar Road, Wagholi, Pune 412207', type: 'apartment_complex', blocks: ['Vrindavan', 'Umang', 'Nia', 'Oakwood'], parkingZones: ['Stilt', 'Basement 1', 'Visitor Bay'] },
  { name: 'Kolte Patil Springshire', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Wagholi, Pune 412207', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'VTP Urban Nest', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Bakori Road, Wagholi, Pune 412207', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Pristine O2 World', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Kesnand Road, Wagholi, Pune 412207', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Majestique Verona', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Nagar Road, Wagholi, Pune 412207', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Green Crest Co-operative Housing Society Ltd', area: 'Wagholi', city: 'Pune', state: 'Maharashtra', pincode: '412207', address: 'Wagholi, Pune 412207', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // 412308 - Fursungi
  { name: 'Eisha Bella Vista Co-operative Housing Society Ltd', area: 'Fursungi', city: 'Pune', state: 'Maharashtra', pincode: '412308', address: 'Hadapsar-Saswad Road, Fursungi, Pune 412308', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Bramhagiri Terrace Co-operative Housing Society Ltd', area: 'Fursungi', city: 'Pune', state: 'Maharashtra', pincode: '412308', address: 'Bhekrai Nagar, Fursungi, Pune 412308', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // 411015 - Dhanori & Vishrantwadi
  { name: 'Nyati Era', area: 'Dhanori', city: 'Pune', state: 'Maharashtra', pincode: '411015', address: 'Dhanori-Lohegaon Road, Dhanori, Pune 411015', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Mantra 29 Gold Coast', area: 'Dhanori', city: 'Pune', state: 'Maharashtra', pincode: '411015', address: 'Airport-Dhanori Road, Pune 411015', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Goel Ganga Newtown', area: 'Dhanori', city: 'Pune', state: 'Maharashtra', pincode: '411015', address: 'Dhanori Road, Pune 411015', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Bramha Sky City', area: 'Dhanori', city: 'Pune', state: 'Maharashtra', pincode: '411015', address: 'Dhanori, Pune 411015', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Amba Nagari Co-operative Housing Society Ltd', area: 'Dhanori', city: 'Pune', state: 'Maharashtra', pincode: '411015', address: 'Dhanori Road, Vishrantwadi, Pune 411015', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },

  // 411047 - Lohegaon
  { name: 'Goodwill Metropolis', area: 'Lohegaon', city: 'Pune', state: 'Maharashtra', pincode: '411047', address: 'Porwal Road, Lohegaon, Pune 411047', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Nivasa Enchante', area: 'Lohegaon', city: 'Pune', state: 'Maharashtra', pincode: '411047', address: 'DY Patil Knowledge City Road, Lohegaon, Pune 411047', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Shriram Divine Garden', area: 'Lohegaon', city: 'Pune', state: 'Maharashtra', pincode: '411047', address: 'Lohegaon, Pune 411047', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // 411048 & 411060 & 411040 - Kondhwa, Undri, Wanowrie, NIBM
  { name: 'K Raheja Vistas', area: 'Kondhwa', city: 'Pune', state: 'Maharashtra', pincode: '411048', address: 'NIBM-Kondhwa Main Road, Kondhwa, Pune 411048', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Bramha Horizon Co-operative Housing Society', area: 'Kondhwa', city: 'Pune', state: 'Maharashtra', pincode: '411048', address: 'Kondhwa Khurd, Pune 411048', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Hill Mist Harmony Co-operative Housing Society', area: 'Kondhwa', city: 'Pune', state: 'Maharashtra', pincode: '411048', address: 'Kondhwa Road, Pune 411048', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Kul Utsav Housing Society', area: 'Kondhwa', city: 'Pune', state: 'Maharashtra', pincode: '411048', address: 'Near Khadi Machine Chowk, Kondhwa, Pune 411048', type: 'housing_society', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Provident Kenvista', area: 'Kondhwa', city: 'Pune', state: 'Maharashtra', pincode: '411048', address: 'Kondhwa Budruk, Pune 411048', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Nyati County', area: 'Undri', city: 'Pune', state: 'Maharashtra', pincode: '411060', address: 'Mohammed Wadi-Undri Road, Pune 411060', type: 'apartment_complex', blocks: ['Exuberance', 'Enclave', 'Windchimes', 'Eternia'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Godrej Prana', area: 'Undri', city: 'Pune', state: 'Maharashtra', pincode: '411060', address: 'Undri, Pune 411060', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Palmspring', area: 'Undri', city: 'Pune', state: 'Maharashtra', pincode: '411060', address: 'NIBM Annexe, Undri, Pune 411060', type: 'apartment_complex', blocks: ['Tower A', 'Tower B', 'Tower C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Lodha Bella Vita', area: 'NIBM Annexe', city: 'Pune', state: 'Maharashtra', pincode: '411060', address: 'NIBM Annexe, Mohammed Wadi, Pune 411060', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Mayuri Residency CHS', area: 'Undri', city: 'Pune', state: 'Maharashtra', pincode: '411060', address: 'Kondhwa-Undri Road, Pune 411060', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Aura Solis', area: 'Wanowrie', city: 'Pune', state: 'Maharashtra', pincode: '411040', address: 'Wanowrie, Pune 411040', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Natasha Enclave CHS', area: 'Wanowrie', city: 'Pune', state: 'Maharashtra', pincode: '411040', address: 'NIBM Road, Wanowrie, Pune 411040', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },

  // 411037, 411009, 411043, 411046 - Bibwewadi, Sahakar Nagar, Dhankawadi, Katraj
  { name: 'Ganga Dham Phase 1 & 2 CHS', area: 'Bibwewadi', city: 'Pune', state: 'Maharashtra', pincode: '411037', address: 'Market Yard Road, Bibwewadi, Pune 411037', type: 'housing_society', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Tara Co-operative Housing Society Ltd', area: 'Bibwewadi', city: 'Pune', state: 'Maharashtra', pincode: '411037', address: 'Bibwewadi, Pune 411037', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Empire The Horizon', area: 'Bibwewadi', city: 'Pune', state: 'Maharashtra', pincode: '411037', address: 'Bibwewadi-Kondhwa Road, Pune 411037', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kumar Prithvi CHS', area: 'Bibwewadi', city: 'Pune', state: 'Maharashtra', pincode: '411037', address: 'Kondhwa-Bibwewadi Road, Pune 411037', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Laxmi Parvati Co-operative Housing Society Ltd', area: 'Sahakar Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411009', address: 'Parvati Paytha, Sahakar Nagar, Pune 411009', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Aranyeshwar Park CHS', area: 'Sahakar Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411009', address: 'Sahakar Nagar, Pune 411009', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Amit 9 Green Park', area: 'Sahakar Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411009', address: 'Taware Colony, Sahakar Nagar, Pune 411009', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Chintamani Nagar CHS', area: 'Dhankawadi', city: 'Pune', state: 'Maharashtra', pincode: '411043', address: 'Satara Road, Dhankawadi, Pune 411043', type: 'housing_society', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Swati Co-operative Housing Society', area: 'Dhankawadi', city: 'Pune', state: 'Maharashtra', pincode: '411043', address: 'Opp. Telephone Exchange, Dhankawadi, Pune 411043', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Lake Town Co-operative Housing Society', area: 'Katraj', city: 'Pune', state: 'Maharashtra', pincode: '411046', address: 'Bibwewadi-Katraj Road, Pune 411046', type: 'housing_society', blocks: ['A', 'B', 'C', 'D', 'E'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Shree Datta Niwas Co-operative Housing Society', area: 'Katraj', city: 'Pune', state: 'Maharashtra', pincode: '411046', address: 'Katraj, Pune 411046', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Shubham Sahakari Gruhrachana Sanstha Maryadit', area: 'Katraj', city: 'Pune', state: 'Maharashtra', pincode: '411046', address: 'Sukhsagar Nagar, Katraj, Pune 411046', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Ganpriy Co-operative Housing Society Ltd', area: 'Ambegaon', city: 'Pune', state: 'Maharashtra', pincode: '411046', address: 'Ambegaon Budruk, Katraj, Pune 411046', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // 411041, 411051, 411052, 411058 - Nanded City, Sinhagad Road, Karve Nagar, Warje
  { name: 'Nanded City Township (Asavari, Bahaar, Madhuvan)', area: 'Nanded City', city: 'Pune', state: 'Maharashtra', pincode: '411041', address: 'Sinhagad Road, Nanded City, Pune 411041', type: 'apartment_complex', blocks: ['Asavari', 'Bahaar', 'Madhuvan', 'Sargam', 'Pancham'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'DSK Vishwa', area: 'Dhayari', city: 'Pune', state: 'Maharashtra', pincode: '411041', address: 'Dhayari-Sinhagad Road, Pune 411041', type: 'housing_society', blocks: ['Meghmalhar', 'Paryavaran', 'Gaurav'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Majestique Swapnangan', area: 'Dhayari', city: 'Pune', state: 'Maharashtra', pincode: '411041', address: 'Dhayari Phata, Sinhagad Road, Pune 411041', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Suvidha Ambar', area: 'Narhe', city: 'Pune', state: 'Maharashtra', pincode: '411041', address: 'Narhe-Ambegaon Road, Pune 411041', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Kalpataru Blossoms', area: 'Sinhagad Road', city: 'Pune', state: 'Maharashtra', pincode: '411051', address: 'Sinhagad Road, Anand Nagar, Pune 411051', type: 'apartment_complex', blocks: ['Tower A', 'Tower B', 'Tower C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Chandra Co-operative Housing Society', area: 'Manik Baug', city: 'Pune', state: 'Maharashtra', pincode: '411051', address: 'Sinhagad Road, Manik Baug, Pune 411051', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Swapna Nagari Co-operative Housing Society', area: 'Manik Baug', city: 'Pune', state: 'Maharashtra', pincode: '411051', address: 'Sinhagad Road, Pune 411051', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Vibhav Co-operative Housing Society', area: 'Warje', city: 'Pune', state: 'Maharashtra', pincode: '411051', address: 'Warje-Sinhagad Road Link, Pune 411051', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Navasahyadri Co-operative Housing Society', area: 'Karve Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411052', address: 'Karve Nagar, Pune 411052', type: 'housing_society', blocks: ['Block A', 'Block B', 'Block C'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Sneh Co-operative Housing Society', area: 'Karve Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411052', address: 'Karve Nagar, Pune 411052', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Siddhivinayak Residency CHS', area: 'Karve Nagar', city: 'Pune', state: 'Maharashtra', pincode: '411052', address: 'Karve Nagar, Pune 411052', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Rahul Park Atul Nagar CHS', area: 'Warje', city: 'Pune', state: 'Maharashtra', pincode: '411058', address: 'Mumbai-Bangalore Highway, Warje, Pune 411058', type: 'housing_society', blocks: ['Phase 1', 'Phase 2', 'Phase 3'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Aditya Garden City', area: 'Warje', city: 'Pune', state: 'Maharashtra', pincode: '411058', address: 'Warje-Dhayari Link Road, Pune 411058', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Visitor Bay'] },

  // 411004, 411005, 411016, 411030 - Core Pune (Erandwane, Deccan, Shivajinagar, Model Colony, Sadashiv Peth)
  { name: 'Erandwane Co-operative Housing Society', area: 'Erandwane', city: 'Pune', state: 'Maharashtra', pincode: '411004', address: 'Erandwane, Pune 411004', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Suryaphool Co-operative Housing Society Ltd', area: 'Deccan Gymkhana', city: 'Pune', state: 'Maharashtra', pincode: '411004', address: 'Bhandarkar Road, Deccan Gymkhana, Pune 411004', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Himali Co-operative Housing Society Ltd', area: 'Erandwane', city: 'Pune', state: 'Maharashtra', pincode: '411004', address: 'Erandwane, Pune 411004', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Happy Home Co-operative Housing Society Ltd', area: 'Deccan Gymkhana', city: 'Pune', state: 'Maharashtra', pincode: '411004', address: 'Law College Road, Pune 411004', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Venkatesh Erandwane Central', area: 'Erandwane', city: 'Pune', state: 'Maharashtra', pincode: '411004', address: 'Near Mhatre Bridge, Erandwane, Pune 411004', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Shivaji Housing Society', area: 'Shivajinagar', city: 'Pune', state: 'Maharashtra', pincode: '411005', address: 'Senapati Bapat Road, Shivajinagar, Pune 411005', type: 'housing_society', blocks: ['Sector 1', 'Sector 2'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'GPL Indraprastha', area: 'Shivajinagar', city: 'Pune', state: 'Maharashtra', pincode: '411005', address: 'Shivajinagar, Pune 411005', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Tej Mayurban CHS', area: 'Model Colony', city: 'Pune', state: 'Maharashtra', pincode: '411016', address: 'Model Colony Road, Shivajinagar, Pune 411016', type: 'housing_society', blocks: ['Wing A'], parkingZones: ['Basement 1', 'Stilt'] },
  { name: 'Naiknavare Central Vista', area: 'Sadashiv Peth', city: 'Pune', state: 'Maharashtra', pincode: '411030', address: 'Laxmi Park Colony, Navi Peth, Pune 411030', type: 'apartment_complex', blocks: ['Wing A', 'Wing B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Rama Gulmohar CHS', area: 'Sadashiv Peth', city: 'Pune', state: 'Maharashtra', pincode: '411030', address: 'Sane Guruji Road, Sadashiv Peth, Pune 411030', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },

  // PCMC: 411027, 411061, 411018, 411019, 411033, 411035, 411044, 412101, 412105
  { name: 'Kunal Icon CHS', area: 'Pimple Saudagar', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Kunal Icon Road, Pimple Saudagar, Pune 411027', type: 'housing_society', blocks: ['A', 'B', 'C', 'D', 'E'], parkingZones: ['Stilt', 'Open Bay', 'Visitor Bay'] },
  { name: 'Rose Icon CHS', area: 'Pimple Saudagar', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Kunal Icon Road, Pimple Saudagar, Pune 411027', type: 'housing_society', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Planet Millennium CHS', area: 'Pimple Saudagar', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Pimple Saudagar, Pune 411027', type: 'housing_society', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Sukhwani Minerva CHS', area: 'Pimple Saudagar', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Near Kunal Icon Road, Pimple Saudagar, Pune 411027', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Govind Garden CHS', area: 'Pimple Saudagar', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Govind Garden Road, Pimple Saudagar, Pune 411027', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Midori Towers', area: 'Pimple Nilakh', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Pimple Nilakh, Pune 411027', type: 'apartment_complex', blocks: ['Tower 1', 'Tower 2', 'Tower 3'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Garve Cullinan', area: 'Pimple Nilakh', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Vishal Nagar, Pimple Nilakh, Pune 411027', type: 'apartment_complex', blocks: ['Tower A', 'Tower B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Brahmavrind Housing Society', area: 'Pimple Nilakh', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411027', address: 'Pimple Nilakh, Pune 411027', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Samrajya Housing Society', area: 'Pimple Gurav', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411061', address: 'Kate Puram, Pimple Gurav, Pune 411061', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Blue Bell Housing Society', area: 'Pimple Gurav', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411061', address: 'Pimple Gurav, Pune 411061', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Ajmera Housing Society', area: 'Pimpri', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411018', address: 'Ajmera Colony, Pimpri, Pune 411018', type: 'housing_society', blocks: ['Phase 1', 'Phase 2', 'Phase 3'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Sukhwani Complex CHS', area: 'Pimpri', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411018', address: 'Vallabh Nagar, Pimpri, Pune 411018', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Open Bay'] },
  { name: 'Rakshak Co-operative Housing Society', area: 'Pimpri', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411018', address: 'Pimpri Colony, Pune 411018', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Open Bay'] },
  { name: 'Empire Estate CHS (Phase 1 & 2)', area: 'Chinchwad', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411019', address: 'Old Mumbai-Pune Highway, Chinchwad, Pune 411019', type: 'housing_society', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Stilt', 'Basement 1', 'Visitor Bay'] },
  { name: 'Moraya Raj Park CHS', area: 'Chinchwad', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411019', address: 'Chinchwad Gaon, Pune 411019', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Premsadan Housing Society', area: 'Chinchwad', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411019', address: 'Chinchwade Nagar, Chinchwad, Pune 411019', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Open Bay', 'Stilt'] },
  { name: 'Yashada Evo / Splendid', area: 'Punawale', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411033', address: 'Punawale, Pimpri-Chinchwad, Pune 411033', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Kolte Patil Echoes', area: 'Punawale', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411033', address: 'Punawale, Pune 411033', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Shubh Veda', area: 'Akurdi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411035', address: 'Akurdi, Pimpri-Chinchwad, Pune 411035', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Runal Bahar Co-operative Housing Society', area: 'Nigdi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411044', address: 'Sector 25, Nigdi Pradhikaran, Pune 411044', type: 'housing_society', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'City One Panache', area: 'Nigdi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411044', address: 'Nigdi Pradhikaran, Pune 411044', type: 'apartment_complex', blocks: ['A', 'B'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'Namrata Housing Society', area: 'Nigdi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '411044', address: 'Pradhikaran, Nigdi, Pune 411044', type: 'housing_society', blocks: ['A', 'B'], parkingZones: ['Stilt'] },
  { name: 'Celestial City Phase 2', area: 'Ravet', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '412101', address: 'BRTS Road, Ravet, Pune 412101', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Stilt', 'Visitor Bay'] },
  { name: 'Vision City Ravet', area: 'Ravet', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '412101', address: 'Ravet-Aundh BRTS Road, Ravet, Pune 412101', type: 'apartment_complex', blocks: ['A', 'B', 'C'], parkingZones: ['Stilt', 'Visitor Bay'] },
  { name: 'Kohinoor Shangri-La', area: 'Moshi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '412105', address: 'Nashik Highway, Moshi, Pune 412105', type: 'apartment_complex', blocks: ['A', 'B', 'C', 'D'], parkingZones: ['Basement 1', 'Visitor Bay'] },
  { name: 'River Residency Moshi', area: 'Moshi', city: 'Pimpri-Chinchwad', state: 'Maharashtra', pincode: '412105', address: 'Chikhali-Moshi Spine Road, Pune 412105', type: 'apartment_complex', blocks: ['Phase 1', 'Phase 2'], parkingZones: ['Stilt', 'Visitor Bay'] },
];

export function makeMasterSocietyId(name: string, pincode: string, area: string): string {
  const base = `${name}_${area}_${pincode}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  const hash = crypto
    .createHash('sha1')
    .update(`${name.trim().toLowerCase()}|${area.trim().toLowerCase()}|${pincode.trim()}`)
    .digest('hex')
    .slice(0, 8);
  return `soc_${base || 'entry'}_${hash}`.slice(0, 120);
}

export async function lookupIndiaPostPincode(pincode: string): Promise<{
  pincode: string;
  localities: string[];
  city: string;
  state: string;
}> {
  const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);
  const meta = PUNE_PINCODE_CATALOG.find((p) => p.pincode === cleanPin);
  if (meta) {
    return {
      pincode: cleanPin,
      localities: meta.area.split(',').map((s) => s.trim()).filter(Boolean),
      city: meta.city,
      state: 'Maharashtra',
    };
  }

  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(cleanPin)}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const json = (await res.json()) as Array<{
        Status?: string;
        PostOffice?: Array<{ Name?: string; District?: string; State?: string; Block?: string }>;
      }>;
      const first = json?.[0];
      if (first?.Status === 'Success' && Array.isArray(first.PostOffice) && first.PostOffice.length > 0) {
        const names = Array.from(
          new Set(
            first.PostOffice.map((po) => (po.Name || '').replace(/\s+(S\.O|B\.O|H\.O)$/i, '').trim()).filter(Boolean)
          )
        );
        const district = first.PostOffice[0]?.District || 'Pune';
        const state = first.PostOffice[0]?.State || 'Maharashtra';
        return {
          pincode: cleanPin,
          localities: names,
          city: /pune/i.test(district) ? 'Pune' : district,
          state,
        };
      }
    }
  } catch {
    // Graceful fallback if India Post API is unreachable
  }

  return {
    pincode: cleanPin,
    localities: [],
    city: 'Pune',
    state: 'Maharashtra',
  };
}

export async function fetchNominatimSocietiesForPincode(
  pincode: string,
  localities: string[],
  city = 'Pune'
): Promise<MasterSocietySeed[]> {
  const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);
  if (!cleanPin) return [];

  const collected = new Map<string, MasterSocietySeed>();
  const primaryArea = localities[0] || '';
  const searchTerms = [
    `Housing Society ${primaryArea} ${city} ${cleanPin}`.trim(),
    `Apartments ${primaryArea} ${city} ${cleanPin}`.trim(),
    `Co-operative Housing Society ${city} ${cleanPin}`.trim(),
  ];

  for (const q of searchTerms) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&addressdetails=1&countrycodes=in&limit=15`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'CarPingDirectoryManager/1.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const rows = (await res.json()) as Array<{
        name?: string;
        display_name?: string;
        class?: string;
        type?: string;
        address?: Record<string, string>;
      }>;
      for (const r of rows) {
        const name = (r.name || '').trim();
        if (!name || name.length < 3) continue;
        if (/^(housing society|apartments|residential|building|pune)$/i.test(name)) continue;
        if (!['landuse', 'building', 'place'].includes(r.class || '')) continue;
        const addr = r.address || {};
        const area =
          addr.suburb ||
          addr.neighbourhood ||
          addr.city_district ||
          primaryArea ||
          'Pune';
        const road = addr.road || '';
        const formattedAddr =
          [road, area, city, 'Maharashtra', cleanPin].filter(Boolean).join(', ') ||
          (r.display_name || '').slice(0, 280);
        const key = `${name.toLowerCase()}|${cleanPin}`;
        if (!collected.has(key)) {
          collected.set(key, {
            name: name.slice(0, 180),
            area: area.slice(0, 120),
            city: /pimpri|chinchwad/i.test(addr.city || city) ? 'Pimpri-Chinchwad' : 'Pune',
            state: 'Maharashtra',
            pincode: cleanPin,
            address: formattedAddr.slice(0, 320),
            type: r.type === 'apartments' ? 'apartment_complex' : 'housing_society',
            blocks: [],
            parkingZones: ['Visitor Bay', 'Stilt'],
          });
        }
      }
    } catch {
      // Ignore single-query timeout
    }
  }

  return Array.from(collected.values());
}
