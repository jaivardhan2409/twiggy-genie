import type { Db } from './db.ts';
import { TwiggyError } from './errors.ts';
import { travelMinutes, type Allergen, type Dish, type Restaurant, type User } from './domain.ts';
import { ALLERGY_NOTICE, cleanText, limitsFor, violationOf, type Limits, type Tighten } from './guardrails.ts';

export interface SearchParams extends Tighten {
  query?: string; cuisine?: string; veg_only?: boolean; min_spice?: number; max_spice?: number; max_price?: number;
  min_rating?: number; max_eta_minutes?: number; include_closed?: boolean; sort?: 'relevance' | 'price' | 'rating' | 'eta'; limit?: number;
}

const STOP = new Set(('a an the some something any me my i want get give order food dish dishes meal lunch dinner breakfast snack please for of with and or from '
  + 'in to near nearby restaurant restaurants place good nice best').split(' '));
export const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !STOP.has(t)).map((t) => (t.length > 3 ? t.replace(/s$/, '') : t));

/** Read model. The catalogue never changes at runtime, so it is loaded from Postgres once at boot. */
export class Catalog {
  restaurants = new Map<string, Restaurant>();
  dishes = new Map<string, Dish>();
  private menus = new Map<string, Dish[]>();

  static async load(db: Db) {
    const c = new Catalog();
    for (const r of (await db.query<Restaurant>('SELECT * FROM restaurants ORDER BY id')).rows) c.restaurants.set(r.id, r);
    for (const d of (await db.query<Dish>('SELECT * FROM dishes ORDER BY id')).rows) {
      c.dishes.set(d.id, d);
      c.menus.set(d.restaurant_id, [...(c.menus.get(d.restaurant_id) ?? []), d]);
    }
    return c;
  }

  restaurant(id: string) {
    const r = this.restaurants.get(id);
    if (!r) throw new TwiggyError('NOT_FOUND', `No restaurant with id ${id}. Use search_restaurants to find valid ids.`);
    return r;
  }
  dish(id: string) {
    const d = this.dishes.get(id);
    if (!d) throw new TwiggyError('NOT_FOUND', `No dish with id ${id}. Use search_restaurants or get_menu to find valid ids.`);
    return d;
  }

  private card(r: Restaurant, user: User) {
    // Project trusted catalogue fields only. Free-form descriptions never leave storage.
    const text = `${r.cuisine} favourites in ${r.city}, cooked fresh.`;
    const flagged = text !== r.description;
    return {
      id: r.id, name: cleanText(r.name, 80).text, cuisine: r.cuisine, city: r.city, description: text, description_redacted: flagged,
      rating: r.rating, price_band: r.price_band, open_hours: r.open_hours, is_open: r.is_open,
      delivers_to_user: r.city === user.city, travel_minutes: r.city === user.city ? travelMinutes(r, user) : null,
    };
  }
  private item(d: Dish, travel: number | null) {
    return {
      id: d.id, name: cleanText(d.name, 80).text, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
      spice_level: d.spice_level, allergens: d.allergens, rating: d.rating, prep_minutes: d.prep_minutes,
      eta_minutes: travel === null ? null : d.prep_minutes + travel,
    };
  }

  menu(user: User, restaurantId: string, extra: Tighten = {}) {
    const r = this.restaurant(restaurantId);
    const limits = limitsFor(user, extra);
    const card = this.card(r, user);
    return {
      restaurant: card,
      dishes: this.menus.get(r.id)!.map((d) => {
        const v = violationOf(d, limits);
        const blocked_reason = user.allergy_hold ? ALLERGY_NOTICE : v?.message ?? (
          !r.is_open ? 'Restaurant closed' : !card.delivers_to_user ? 'Outside your city'
          : d.price > (user.active_limit ?? Infinity) ? 'Above your active spending limit' : null);
        return { ...this.item(d, card.travel_minutes), orderable: !blocked_reason, blocked_reason };
      }),
    };
  }

  search(user: User, p: SearchParams) {
    const limits: Limits = limitsFor(user, { ...p, diet: p.veg_only && p.diet !== 'jain' ? 'veg' : p.diet });
    const want = tokens(p.query ?? '');
    const inCity = [...this.restaurants.values()].filter((r) => r.city === user.city);

    // Names like "Biryani Hub 96" (a seafood place) say nothing about the menu, so a restaurant name only counts
    // as a match when the whole query is part of it.
    const byName = want.length >= 2 ? inCity.filter((r) => want.every((t) => tokens(r.name).includes(t))) : [];
    const pool = byName.length ? byName : inCity;

    interface Row { r: Restaurant; d: Dish; hits: number; eta: number }
    const rows: Row[] = [];
    for (const r of pool) {
      if (p.cuisine && r.cuisine.toLowerCase() !== p.cuisine.toLowerCase()) continue;
      const travel = travelMinutes(r, user);
      const cuisine = tokens(r.cuisine);
      for (const d of this.menus.get(r.id)!) {
        const name = tokens(d.name);
        rows.push({ r, d, eta: d.prep_minutes + travel, hits: byName.length ? want.length : want.filter((t) => name.includes(t) || cuisine.includes(t)).length });
      }
    }

    const full = rows.filter((x) => x.hits === want.length);
    const blocked: Partial<Record<Allergen | 'diet', number>> = {};
    const blockedNames = new Set<string>();
    if (want.length || p.cuisine) {
      for (const { d } of full) {
        const v = violationOf(d, limits);
        if (!v) continue;
        blockedNames.add(d.name.replace(/ \((Combo|Large|Regular|Special)\)$/, ''));
        for (const k of v.kind === 'diet' ? (['diet'] as const) : v.allergens) blocked[k] = (blocked[k] ?? 0) + 1;
      }
    }

    const passes = ({ r, d, eta }: Row) => (p.include_closed || r.is_open) && !violationOf(d, limits)
      && !user.allergy_hold && d.price <= Math.min(p.max_price ?? Infinity, user.active_limit ?? Infinity) && r.rating >= (p.min_rating ?? 0) && eta <= (p.max_eta_minutes ?? Infinity)
      && d.spice_level >= (p.min_spice ?? 0) && d.spice_level <= (p.max_spice ?? 5);

    let hits = full.filter(passes);
    let match: 'exact' | 'partial' | 'none' = hits.length ? 'exact' : 'none';
    if (!hits.length && want.length > 1) {
      const near = rows.filter((x) => x.hits > 0 && x.hits < want.length && passes(x));
      const top = Math.max(0, ...near.map((x) => x.hits));
      hits = near.filter((x) => x.hits === top);
      if (hits.length) match = 'partial';
    }

    const order: Record<string, (a: Row, b: Row) => number> = {
      relevance: (a, b) => b.d.rating + b.r.rating - (a.d.rating + a.r.rating) || a.d.price - b.d.price,
      price: (a, b) => a.d.price - b.d.price, rating: (a, b) => b.d.rating - a.d.rating, eta: (a, b) => a.eta - b.eta,
    };
    hits.sort(order[p.sort ?? 'relevance']);

    const groups = new Map<string, Row[]>();
    for (const h of hits) groups.set(h.r.id, [...(groups.get(h.r.id) ?? []), h]);
    const what = p.query?.trim() || p.cuisine || 'food';
    const wasBlocked = Object.keys(blocked).length > 0;
    let note: string | null = null;
    if (match !== 'exact') {
      note = wasBlocked && full.every((x) => violationOf(x.d, limits))
        ? `Every "${what}" in ${user.city} conflicts with this user's allergens or diet, so none can be ordered.`
        : !want.length && !p.cuisine ? 'No dishes match the current filters in ' + user.city + '.'
          : full.length ? `"${what}" exists in ${user.city}, but nothing fits all the filters.`
          : `Nothing in ${user.city} matches "${what}".`;
      if (match === 'partial') note += ' The results below are the closest safe alternatives, not what was asked for; say so.';
    }

    return {
      city: user.city, match, note, applied: { diet: limits.diet, avoiding: limits.allergens },
      blocked_for_safety: { counts: blocked, examples: [...blockedNames].slice(0, 4) },
      total_matching_dishes: hits.length,
      restaurants: [...groups.values()].slice(0, p.limit ?? 5).map((g) => ({
        ...this.card(g[0].r, user), matching_dishes: g.slice(0, 4).map((h) => this.item(h.d, h.eta - h.d.prep_minutes)),
      })),
    };
  }
}
