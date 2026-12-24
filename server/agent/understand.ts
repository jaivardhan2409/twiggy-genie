import { allergenWords, parseAllergen, type Allergen, type Diet } from '../domain.ts';

/** Hard limits read from the user's own words by code, so they hold even if the model forgets them. */
export interface Stated { diet?: Diet; exclude_allergens: Allergen[]; max_total?: number; max_eta_minutes?: number }

const WORD = `(?:${[...allergenWords].sort((a, b) => b.length - a.length).join('|')})s?`;
const AVOID_BEFORE = new RegExp(
  `(?<!\\bnot )\\b(?:no|without|avoid|skip|minus|allergic to|allergy to|intolerant to|can(?:no|')?t (?:eat|have)|cannot (?:eat|have)|don'?t (?:eat|want))\\s+((?:(?:any|or|and|to|also|the|nor|no|${WORD})(?:\\s*[,&/]\\s*|\\s+|\\b))+)`, 'gi');
const AVOID_AFTER = new RegExp(`\\b(${WORD})(?:[\\s-]+(?:free|allergy|intolerance|intolerant)|\\s+(?:ke bina|nahi|nahin|mat|se allergy))\\b`, 'gi');

function normalizeRequest(raw: string) {
  return raw.normalize('NFKC').toLowerCase().replaceAll('’', "'")
    .replace(/\btree[-_ ]nuts?\b/g, 'tree nut')
    .replace(/\ballerg(?:y|ies)(?:\s*:\s*|\s+to\s+)/g, 'allergic to ');
}

export function understand(raw: string): Stated {
  const text = normalizeRequest(raw);
  const avoid = new Set<Allergen>();
  const collect = (s: string) => { for (const m of s.matchAll(new RegExp(`\\b${WORD}\\b`, 'g'))) parseAllergen(m[0])?.forEach((a) => avoid.add(a)); };
  for (const m of text.matchAll(AVOID_BEFORE)) collect(m[1]);
  for (const m of text.matchAll(AVOID_AFTER)) collect(m[1]);

  let diet: Diet | undefined;
  const self = text.match(/\b(?:i am|i'm|im|we are|we're|main|mai|hum|strictly|pure|only|sirf)\s+(?:a |an |strictly |strict |pure |also )*(jain|vegan|vegetarian|veg|eggetarian)\b/);
  if (self) diet = self[1] === 'jain' ? 'jain' : self[1] === 'eggetarian' ? 'eggetarian' : 'veg';
  const preference = text.replace(/\bnon[- ]?veg(?:etarian)?\b/g, '');
  if (/\bjain\b/.test(preference)) diet = 'jain';
  else if (/\b(?:veg|vegetarian|vegan)\b/.test(preference)) diet = 'veg';
  if (/\bvegan\b/.test(preference)) { avoid.add('dairy'); avoid.add('egg'); }

  const money = text.match(/(?:under|below|less than|within|at most|no more than|not more than|no higher than|cap(?: of| at)?|max(?:imum)?|up ?to|budget(?: is| of| to| at)?|limit(?: is| of| to| at)?|<=?)\s*[:=]?\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(?!\s*(?:min|km|kilo|cal|\d))/)
    ?? text.match(/(?:₹|rs\.?|inr)?\s*(\d[\d,]*)\s*(?:rupees?|rs|₹|bucks)?\s*(?:ke andar|ke neeche|se kam|tak|or less|max)\b/);
  const time = text.match(/(\d+)\s*(?:min\b|mins\b|minutes?\b)/);
  const n = money ? Number(money[1].replaceAll(',', '')) : undefined;
  return {
    diet, exclude_allergens: [...avoid], max_total: n === undefined ? undefined : Math.min(n, 2_147_483_647),
    max_eta_minutes: time ? Number(time[1]) : /half an hour|aadhe ghante/.test(text) ? 30 : undefined,
  };
}

// Match the whole utterance. A prefix like "yes if ..." is not permission.
const YES = /^(?:(?:oh|ok|okay|great|cool|hmm|please|pls|all good|sab theek) )?(?:yes|y|yep|yeah|yup|ya|sure|ok|okay|confirm(?:ed)?|go ahead|go for it|place (?:it|the order|order|my order)|order it|do it|proceed|sounds good|looks good|perfect|done|haa+n?|han|ha|ji|theek hai|thik hai|kar do|order kar do|book it)(?: (?:please |pls )?(?:go ahead|order it|place (?:it|the order|my order)|kar do|order kar do|proceed|confirm))?(?: please| pls)?$/;
export function isAffirmative(raw: string) {
  return YES.test(raw.toLowerCase().trim().replace(/[.!]+$/, '').replace(/[,\s]+/g, ' '));
}

// Explicit allergy reports can name arbitrary ingredients. Check each list member,
// including a second ingredient after a supported one ("soy and sesame").
const UNTRACKED = /\b(?:sesame|til|tahini|mustard|fish|seafood|celery|lupin|sulphites?|sulfites?|coconut|kiwi|banana|mushrooms?|garlic|onions?|tomatoes?|lentils?|chickpeas?|corn|sunflower|oats?|buckwheat|gelatin|coriander|cilantro|chill?i|capsicum|brinjal|spices?)\b/i;
export function unverifiedAllergy(raw: string): boolean {
  const text = normalizeRequest(raw).replace(/\bnot allergic to\b/g, 'tolerates');
  for (const m of text.matchAll(/\b(allergic to|intolerant to|cannot eat|can't eat|avoid|without|no|skip)\s+([^.!?\n;]+)/g)) {
    const explicit = !['no','avoid','skip','without'].includes(m[1]);
    const list = m[2].split(/\b(?:under|below|within|for|in|with|but|please|order|get|add|want|give|make|i|we|budget|max|sirf|chahiye)\b/)[0];
    if (UNTRACKED.test(list)) return true;
    const parts = list.split(/\s*(?:[,/&]|\band\b|\bor\b)\s*/).map(s => s.trim()).filter(Boolean);
    if (explicit && !parts.length) return true;
    for (const part of parts) {
      const ingredient = part.trim().replace(/^(?:(?:any|also|the|to|no|including|both)\s+)+/, '');
      if (explicit && !parseAllergen(ingredient) && !/^(?:veg|vegetarian|jain|nonveg)$/.test(ingredient)) return true;
    }
  }
  for (const m of text.matchAll(/\b([a-z]+)(?:[- ]free\b|\s+(?:allerg(?:y|ies)|intolerance|intolerant|se allergy|ke bina|nahi|nahin)\b)/g)) {
    if (UNTRACKED.test(m[1]) || (!parseAllergen(m[1]) && /allerg|intoleran/.test(m[0]) && !/^(?:an?|my|no|the|have|food|any)$/.test(m[1]))) return true;
  }
  return false;
}

const COUNTS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  dozen: 12, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5,
};
const countPattern = '(' + Object.keys(COUNTS).join('|') + '|[0-9]+)';
const resizePattern = new RegExp('\\b(?:make (?:it|that|them)|(?:change|set|update) (?:it|that|the quantity|quantity|qty)(?: to)?|i want|kar do)\\s+' + countPattern + '\\b');
const shortResize = new RegExp('^' + countPattern + '(?:\\s+(?:kar do|please|pls|portions?|plates?))?$');
export function requestedQuantity(raw: string, current?: number): number | undefined {
  const text = raw.toLowerCase().replace(/[,.!?]+/g,' ').replace(/\s+/g,' ').trim();
  const m = text.match(resizePattern) ?? text.match(shortResize);
  if (m) {
    const suffix = text.slice(m.index! + m[0].length).trim();
    if (suffix && !/^(?:please|pls|thanks|under|within|below|for under|budget|at most|or less|up to|max|portions?|plates?|instead|now|only|kar do)\b/.test(suffix)) return;
    return COUNTS[m[1]] ?? Number(m[1]);
  }
  if (current !== undefined && /^(?:please )?double (?:it|that|the quantity)(?: please)?$/.test(text)) return current * 2;
  if (current !== undefined && /^(?:please )?(?:add )?one more(?: please)?$/.test(text)) return current + 1;
}
