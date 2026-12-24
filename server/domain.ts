export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];
export const CUISINES = ['South Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Desserts', 'North Indian', 'Seafood'] as const;
export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean;
  spice_level: number; allergens: Allergen[]; price: number; prep_minutes: number; rating: number;
}
export interface User {
  id: string; email: string; name: string; city: string; area: string; address: string; lat: number; lng: number;
  diet: Diet; allergens: Allergen[]; budget: number | null;
  allergy_hold?: boolean; active_limit?: number | null;
}

/** Areas stand in for a geocoder: picking one gives the address its coordinates. The first is the default. */
export const CITIES: Record<string, Record<string, [number, number]>> = {
  Bengaluru: { 'MG Road': [12.9716, 77.5946], Koramangala: [12.9352, 77.6245], Indiranagar: [12.9784, 77.6408], Jayanagar: [12.9308, 77.5838] },
  Mumbai: { Kurla: [19.076, 72.8777], Bandra: [19.0596, 72.8295], Powai: [19.1176, 72.906], Dadar: [19.0178, 72.8478] },
  Delhi: { 'Connaught Place': [28.6139, 77.209], 'Karol Bagh': [28.6519, 77.1909], 'Hauz Khas': [28.5494, 77.2001], 'Lajpat Nagar': [28.5677, 77.2433] },
  Hyderabad: { Abids: [17.385, 78.4867], 'Banjara Hills': [17.4156, 78.4347], Begumpet: [17.4447, 78.4664], Uppal: [17.4058, 78.5591] },
  Chennai: { 'Park Town': [13.0827, 80.2707], 'T Nagar': [13.0418, 80.2341], Adyar: [13.0067, 80.2574], Perambur: [13.1143, 80.2329] },
  Pune: { Shivajinagar: [18.5204, 73.8567], 'Koregaon Park': [18.5362, 73.894], Kothrud: [18.5074, 73.8077], Hadapsar: [18.5089, 73.926] },
};

const ALLERGEN_WORDS: Record<string, Allergen[]> = {
  peanut: ['peanut'], groundnut: ['peanut'], moongfali: ['peanut'], mungfali: ['peanut'],
  nut: ['peanut', 'tree_nut'], 'tree nut': ['tree_nut'], cashew: ['tree_nut'], almond: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'], doodh: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], soy: ['soy'], soya: ['soy'], egg: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'],
};
export const allergenWords = Object.keys(ALLERGEN_WORDS);

/** Maps everyday words ("nuts", "Milk", "tree nuts") to tracked allergens; undefined when we have no data for it. */
export function parseAllergen(raw: string): Allergen[] | undefined {
  const key = raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/s$/, '');
  return Object.hasOwn(ALLERGEN_WORDS, key) ? ALLERGEN_WORDS[key] : undefined;
}

// Diets nest strictly: every jain-friendly dish is veg, every veg dish is fine for an eggetarian, and so on.
const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const strictestDiet = (a: Diet, b?: Diet): Diet => (b && STRICTNESS[b] > STRICTNESS[a] ? b : a);

const RUPEE = new Intl.NumberFormat('en-IN');
export const rupees = (n: number) => `₹${RUPEE.format(n)}`;

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number) {
  const rad = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * rad) / 2) ** 2
    + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLng - aLng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
/** 3 minutes per straight-line km, roughly 20 km/h door to door in city traffic. */
export const travelMinutes = (r: Restaurant, u: Pick<User, 'lat' | 'lng'>) =>
  Math.max(1, Math.ceil(distanceKm(r.lat, r.lng, u.lat, u.lng) * 3));
