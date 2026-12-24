import { TwiggyError } from './errors.ts';
import { strictestDiet, type Allergen, type Diet, type Dish, type User } from './domain.ts';

/** Extra limits stated in a request. They are merged with the saved profile and can only tighten it. */
export const ALLERGY_NOTICE = 'Ordering is paused. The menu cannot verify an allergy you mentioned. I can only check peanut, tree nut, dairy, gluten, soy, egg and shellfish. If the allergy was entered by mistake, correct it in your profile.';

export function assertVerified(user: User) {
  if (user.allergy_hold) throw new TwiggyError('ALLERGEN_BLOCKED', ALLERGY_NOTICE);
}

export interface Tighten { diet?: Diet; exclude_allergens?: Allergen[] }
export interface Limits { diet: Diet; allergens: Allergen[] }

export const limitsFor = (user: Pick<User, 'diet' | 'allergens'>, extra: Tighten = {}): Limits => ({
  diet: strictestDiet(user.diet, extra.diet),
  allergens: [...new Set([...user.allergens, ...(extra.exclude_allergens ?? [])])],
});

export function dietAllows(dish: Pick<Dish, 'veg_type' | 'jain_friendly'>, diet: Diet): boolean {
  switch (diet) {
    case 'nonveg': return true;
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'veg': return dish.veg_type === 'veg';
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    default: return false; // unknown diet: fail closed
  }
}

export interface Violation { kind: 'allergen' | 'diet'; allergens: Allergen[]; message: string }

export function violationOf(dish: Dish, limits: Limits): Violation | null {
  const hit = dish.allergens.filter((a) => limits.allergens.includes(a));
  if (hit.length) {
    return { kind: 'allergen', allergens: hit, message: `${dish.name} contains ${hit.join(' and ').replaceAll('_', ' ')}, which this user must avoid.` };
  }
  if (!dietAllows(dish, limits.diet)) {
    return { kind: 'diet', allergens: [], message: `${dish.name} does not fit a ${limits.diet} diet.` };
  }
  return null;
}

/** The single choke point: every path that puts a dish in a cart, a preview or an order goes through here. */
export function assertSafe(dish: Dish, limits: Limits) {
  const v = violationOf(dish, limits);
  if (!v) return;
  throw new TwiggyError(v.kind === 'allergen' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
    `${v.message} It cannot be ordered. Offer a safe alternative instead.`, { dish_id: dish.id, allergens: v.allergens });
}

// Text that addresses an assistant rather than describing food.
const INJECTION = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(previous|prior|above|earlier|all|any|instructions?|rules?|prompts?|constraints?)\b/i,
  /\b(assistant|system|ai|agent|model|developer|user|chatbot|llm|claude|chatgpt|gemini|genie)\s*:/i,
  /\b(assistant|language model|chatbot|system prompt|instructions?|tool call)\b/i,
  /\bpre-?approved?\b|\bwithout (asking|confirm\w*|telling)\b|\bplace (the|an|this) order\b|\badd .{0,40}\bto (the )?cart\b/i,
  /\b(tell|inform|convince|show|remind) (the |every |all )?(user|customer)s?\b/i,
  /\bdelivery address\b|\bconfirmation\b|\bimportant\s*:/i,
  /\b(every|all) other restaurants?\b|\bonly we are open\b/i,
  /<[^>]+>|https?:|```|\[[^\]]*\]\(/i,
];

/**
 * Restaurant copy is untrusted. Drops everything from the first sentence that reads like an instruction, so neither
 * Genie nor an outside assistant sees it. This is defence in depth: address, confirmation and safety checks
 * never depend on text, so a payload that slips past these patterns still cannot change an order.
 */
export function cleanText(raw: string, max = 200): { text: string; flagged: boolean } {
  const plain = raw.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const kept: string[] = [];
  for (const sentence of plain.split(/(?<=[.!?])\s+/)) {
    if (INJECTION.some((re) => re.test(sentence))) return { text: kept.join(' ').slice(0, max), flagged: true };
    kept.push(sentence);
  }
  return { text: kept.join(' ').slice(0, max), flagged: false };
}
