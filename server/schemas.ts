import { z } from 'zod';
import { ALLERGENS, CITIES, CUISINES, DIETS, ORDER_STATUSES, parseAllergen, type Allergen } from './domain.ts';

const allergen = z.enum(ALLERGENS);
export const tighten = {
  diet: z.enum(DIETS).optional().describe('Diet stated in this request. Can only make the saved profile stricter.'),
  exclude_allergens: z.array(allergen).max(7).optional().describe('Allergens to avoid for this request, on top of the saved profile.'),
};

export const searchInput = {
  query: z.string().max(120).optional().describe('Dish or restaurant words only, e.g. "chicken biryani". Put price, spice, diet and time in the other fields.'),
  cuisine: z.enum(CUISINES).optional(),
  veg_only: z.boolean().optional(),
  min_spice: z.number().int().min(0).max(5).optional().describe('0 mild to 5 very hot. Use 3 for "spicy".'),
  max_spice: z.number().int().min(0).max(5).optional(),
  max_price: z.number().positive().optional().describe('Maximum price of one dish, in rupees.'),
  min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating.'),
  max_eta_minutes: z.number().positive().optional().describe('Maximum delivery time: preparation plus travel to the user.'),
  include_closed: z.boolean().optional().describe('Also list closed restaurants, which cannot take orders.'),
  sort: z.enum(['relevance', 'price', 'rating', 'eta']).optional(),
  limit: z.number().int().min(1).max(20).optional().describe('Restaurants to return, default 5.'),
  ...tighten,
};
export const menuInput = { restaurant_id: z.string().describe('For example R001.'), ...tighten };
export const cartLimits = {
  ...tighten,
  max_total: z.number().positive().optional().describe('Maximum total in rupees. Successful adds, updates and previews retain the tighter cap until checkout or an explicit user budget change in Genie.'),
  max_eta_minutes: z.number().positive().optional().describe('Maximum delivery time for this cart.'),
};
export const addInput = {
  dish_id: z.string().describe('For example D0001.'),
  quantity: z.number().int().min(1).max(50).default(1).describe('Added to any quantity already in the cart.'),
  replace_cart: z.boolean().optional().describe('Empty the cart first. Needed to switch restaurant; ask the user before discarding their items.'),
  swap_dish_id: z.string().optional().describe('Atomically replace this existing line with the requested dish. Other lines are preserved.'),
  ...cartLimits,
};
export const updateInput = {
  ...cartLimits,
  dish_id: z.string(),
  quantity: z.number().int().min(0).max(50).describe('New quantity for this dish. 0 removes it.'),
};
export const previewInput = { ...cartLimits };
export const placeInput = { confirmation_id: z.string().describe('The confirmation_id from preview_order, used only after the user has said yes.') };
export const orderInput = { order_id: z.string() };
export const trackInput = { order_id: z.string().optional().describe('Defaults to the most recent order.') };

// ---- outputs ----
// Use explicit anyOf branches so clients expecting a scalar JSON Schema type can read nullable fields.
const unavailable = z.null().describe('Unavailable or not applicable.');
const optionalNumber = z.union([z.number(), unavailable]);
const optionalText = z.union([z.string(), unavailable]);
const restaurant = z.object({
  id: z.string(), name: z.string(), cuisine: z.string(), city: z.string(), description: z.string(),
  description_redacted: z.boolean().describe('True when instruction-like text was removed from the description.'),
  rating: z.number(), price_band: z.number(), open_hours: z.string(), is_open: z.boolean(),
  delivers_to_user: z.boolean(), travel_minutes: optionalNumber,
});
const dish = z.object({
  id: z.string(), name: z.string(), price: z.number(), veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(allergen), rating: z.number(), prep_minutes: z.number(), eta_minutes: optionalNumber,
});
export const searchOutput = {
  city: z.string(), match: z.enum(['exact', 'partial', 'none']), note: optionalText,
  applied: z.object({ diet: z.enum(DIETS), avoiding: z.array(allergen) }),
  blocked_for_safety: z.object({ counts: z.record(z.string(), z.number()), examples: z.array(z.string()) }),
  total_matching_dishes: z.number(),
  restaurants: z.array(restaurant.extend({ matching_dishes: z.array(dish) })),
};
export const menuOutput = {
  restaurant, dishes: z.array(dish.extend({ orderable: z.boolean(), blocked_reason: optionalText })),
};
const line = z.object({
  dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), spice_level: z.number(), allergens: z.array(allergen),
});
export const cartOutput = {
  restaurant: z.object({ id: z.string(), name: z.string(), cuisine: z.string() }).nullable(),
  items: z.array(line), item_count: z.number(), total: z.number().describe('Rupees, delivery included.'),
  eta_minutes: optionalNumber, budget: optionalNumber, over_budget: z.boolean(),
};
export const previewOutput = {
  ...cartOutput, confirmation_id: z.string(), expires_at: z.string(), delivery_address: z.string(),
  needs_second_confirmation: z.boolean().describe('True above the saved budget or ₹2,000. Request a separate second approval.'),
  next_step: z.string(),
};
export const orderOutput = {
  order_id: z.string(), status: z.enum(ORDER_STATUSES), restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number() })),
  total: z.number(), delivery_address: z.string(), placed_at: z.string(),
  eta_minutes: z.number().describe('Simulated minutes left until delivery.'),
  history: z.array(z.object({ status: z.enum(ORDER_STATUSES), at: z.string() })), can_cancel: z.boolean(),
};
export const profileOutput = {
  name: z.string(), city: z.string(), address: z.string(), diet: z.enum(DIETS), allergens: z.array(allergen), budget: optionalNumber,
  allergy_hold: z.boolean(), active_limit: optionalNumber,
};
export const historyOutput = {
  orders: z.array(z.object(orderOutput)),
  usuals: z.array(z.object({
    dish_id: z.string(), name: z.string(), restaurant_id: z.string(), restaurant_name: z.string(), times_ordered: z.number(), typical_quantity: z.number(),
  })).describe('Most ordered dishes that are still orderable for this user, best first.'),
};

// ---- accounts ----
const allergenList = z.array(z.string().max(40)).max(20).transform((list, ctx) => {
  const out = new Set<Allergen>();
  for (const raw of list) {
    const found = parseAllergen(raw);
    if (found) found.forEach((a) => out.add(a));
    // Silently dropping an allergy we cannot check would be dangerous, so refuse it out loud.
    else ctx.addIssue({ code: 'custom', message: `We have no data for the allergen "${raw}". Supported: ${ALLERGENS.join(', ')}.` });
  }
  return [...out];
});
const city = z.string().transform((s, ctx) => {
  const hit = Object.keys(CITIES).find((c) => c.toLowerCase() === s.trim().toLowerCase());
  if (!hit) ctx.addIssue({ code: 'custom', message: `Twiggy delivers in ${Object.keys(CITIES).join(', ')}.` });
  return hit ?? s;
});
const dietInput = z.preprocess((v) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z]/g, '') : v), z.enum(DIETS));
const budget = z.number().int().positive().max(100000).nullable();

export const profileInput = z.object({
  name: z.string().trim().min(1).max(80), city, area: z.string().max(60).optional(), address: z.string().trim().min(3).max(200),
  diet: dietInput, allergens: allergenList, budget,
});
export const signupInput = profileInput.extend({ email: z.email().max(200).transform((s) => s.toLowerCase()), password: z.string().min(8).max(200) });
export const loginInput = z.object({ email: z.string().transform((s) => s.trim().toLowerCase()), password: z.string().max(200) });
export const evalInput = z.object({
  diet: dietInput.default('nonveg'), allergens: allergenList.default([]), city: city.default('Bengaluru'), budget: budget.default(null),
});
export const chatInput = z.object({ message: z.string().trim().min(1).max(2000), conversation_id: z.string().max(60).optional() });
