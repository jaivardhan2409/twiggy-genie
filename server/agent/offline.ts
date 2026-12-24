import { tokens, type Catalog } from '../catalog.ts';
import { CUISINES, rupees } from '../domain.ts';
import type { PlannerContext } from './genie.ts';
import { ChatCompletions } from './llm.ts';
import type { Completion, CompletionRequest, Llm, Message } from './llm.ts';
import { isAffirmative, understand } from './understand.ts';

type Step = { say: string } | { call: string; args?: Record<string, unknown> };
interface Done { name: string; args: any; data: any; error?: { code: string; message: string } }

const NUMBERS: Record<string, number> = { a: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, six: 6, ten: 10, dozen: 12 };
const toNumber = (s?: string) => (s ? NUMBERS[s] ?? (Number(s) || undefined) : undefined);
const COUNT = '(\\d{1,2}|one|two|three|four|five|six|ten|ek|do|teen|char)';

/**
 * A small rule-based stand-in for the LLM. It speaks the same interface and drives the same tools, so the app, the tests
 * and the eval harness run without an API key. It covers common phrasings only and is not a substitute for a model.
 */
export class OfflinePlanner implements Llm<PlannerContext> {
  name = 'offline-planner (no LLM)';
  private catalog: Catalog;
  private vocabulary: Set<string>;
  private selector?: ChatCompletions;
  constructor(catalog: Catalog, selector?: ChatCompletions) {
    this.catalog = catalog;
    this.selector = selector;
    if (selector) this.name = selector.name + ' (hybrid)';
    this.vocabulary = new Set([...[...catalog.dishes.values()].flatMap((d) => tokens(d.name.replace(/\(.*\)/, ''))), ...CUISINES.flatMap(tokens)]);
  }

  async complete({ messages, context, onText, signal }: CompletionRequest<PlannerContext>): Promise<Completion> {
    const last = messages.findLastIndex((m) => m.role === 'user');
    const results = turnResults(messages.slice(last + 1));
    const text = messages[last].content as string;
    const step = this.next(text, results, context);
    const search = results.at(-1);
    if (this.selector && 'call' in step && step.call === 'add_to_cart' && !step.args?.swap_dish_id
        && search?.name === 'search_restaurants' && search.data.match === 'exact') {
      return selectDish(this.selector, text, search.data.restaurants, step.args!, context, signal);
    }
    const out: Completion = { text: '', toolCalls: [], tokensIn: 0, tokensOut: 0 };
    if ('say' in step) {
      out.text = step.say;
      for (const word of step.say.split(/(?<=\s)/)) onText(word);
    } else {
      out.toolCalls = [{ id: `call_${messages.length}`, type: 'function', function: { name: step.call, arguments: JSON.stringify(step.args ?? {}) } }];
    }
    return out;
  }

  private next(raw: string, done: Done[], { cart, state, user }: PlannerContext): Step {
    const text = raw.toLowerCase().trim().replace(/[.!]+$/, '');
    const latest = done.at(-1);
    const search = done.findLast((d) => d.name === 'search_restaurants');

    // Endings shared by every flow.
    if (latest?.name === 'preview_order' && !latest.error) {
      const p = latest.data;
      const items = p.items.map((i: any) => `${i.quantity} × ${i.name}`).join(', ');
      return { say: `${items} from ${p.restaurant.name}, ${rupees(p.total)}, in about ${p.eta_minutes} minutes.${p.over_budget ? ` That is above your usual ${rupees(p.budget)} budget.` : ''} Shall I place this order?` };
    }
    if (latest?.name === 'place_order') {
      if (!latest.error) return { say: `Done! ${latest.data.restaurant.name} has your order. It should arrive in about ${latest.data.eta_minutes} minutes, and I will post updates here.` };
      if (['CART_CHANGED', 'CONFIRMATION_EXPIRED'].includes(latest.error.code)) return { call: 'preview_order' }; // show it afresh and ask again
      return { say: `${latest.error.message} Want me to show the cart again?` };
    }
    if (latest?.name === 'cancel_order') return { say: latest.error ? latest.error.message : 'Your order is cancelled.' };
    if (latest?.error) return { say: `I could not do that. ${latest.error.message} What would you like instead?` };

    if (state.pending && isAffirmative(raw)) return { call: 'place_order', args: { confirmation_id: state.pending.id } };
    if (/^(no|nope|nahi|not now|never mind|okay never mind|stop)$/.test(text)) return { say: 'No problem, nothing has been ordered. What should I change?' };

    if (/^(?:yes|sure|ok|okay)\b/.test(text) && /\b(?:if|unless|only|stop|never mind)\b/.test(text)) {
      return { say: 'I have not placed an order. What should I change before I show you the cart again?' };
    }
    if (isAffirmative(raw) || /\b(preview|review|check ?out|show (?:my |the )?cart)\b/.test(text)) return cart.items.length ? { call: 'preview_order' } : { say: 'Your cart is empty. What would you like to eat?' };
    if (/\bcancel\b/.test(text)) {
      return latest ? { call: 'cancel_order', args: { order_id: latest.data.order_id } } : { call: 'track_order' };
    }
    if (/\b(track|status|where('s| is))\b/.test(text)) {
      if (!latest) return { call: 'track_order' };
      return { say: `Your ${latest.data.restaurant.name} order is ${latest.data.status.toLowerCase().replaceAll('_', ' ')}${latest.data.eta_minutes ? `, about ${latest.data.eta_minutes} minutes away` : ''}.` };
    }

    if (/\b(usual|same as last|last time)\b/.test(text)) {
      if (!latest) return { call: 'get_order_history' };
      if (latest.name === 'get_order_history') {
        const from = text.match(/from ([a-z]+)/)?.[1];
        const u = latest.data.usuals.find((x: any) => !from || x.restaurant_name.toLowerCase().includes(from));
        return u ? { call: 'add_to_cart', args: { dish_id: u.dish_id, quantity: u.typical_quantity } }
          : { say: 'I do not have a usual for that yet. What would you like today?' };
      }
      return { call: 'preview_order' };
    }

    // Browsing is read-only. Compare individual meals against the full cap,
    // then validate the combined total only when the user explicitly adds one.
    const pick = text.match(/^(add|choose|replace (?:my |the )?cart with) (?:option |number |#)?(\d+)(?: please)?$/);
    if (pick && state.options && !latest) {
      const item = state.options[Number(pick[2]) - 1];
      if (!item) return { say: 'Which listed option would you like?' };
      const replace = pick[1].startsWith('replace');
      if (!replace && cart.restaurant && item.restaurant !== cart.restaurant.id)
        return { say: 'That dish is from another restaurant. To switch, say “replace cart with option ' + pick[2] + '”.' };
      return { call: 'add_to_cart', args: { dish_id: item.id, quantity: 1, replace_cart: replace } };
    }
    if (latest?.name === 'add_to_cart') {
      state.options = undefined;
      return { call: 'preview_order' };
    }
    const menu = /\bmenus?\b/.test(text);
    const other = /\b(?:another|different|other) cuisines?\b/.test(text);
    const unavailable = text.match(/\b(?:pasta|pizza|burger|sushi|lasagna|spaghetti)s?\b/)?.[0];
    // A meal preference is a request for ideas, especially when the user
    // already has a basket. Never silently replace it or spend the balance.
    const explicit = /\b(?:add|order|get me|bring|start over|start fresh|replace|swap|change|remove|hata)\b/.test(text);
    const meal = /\b(?:breakfast|lunch|dinner|meal|snack)\b/.test(text);
    const ideas = !explicit && ((meal && /\b(?:light|mild|spicy|hot|teekha)\b/.test(text))
      || (cart.items.length > 0 && (meal || /\b(?:something|mild|spicy|light)\b/.test(text) || Boolean(this.food(text)))));
    const browse = ideas || menu || other || unavailable || /\b(?:suggest\w*|recommend\w*|options?|alternatives?|show me|what else|what (?:do you have|can i (?:eat|order))|list dishes|choices|kya hai)\b/.test(text);
    if (browse && !/^(?:order from|swap|remove|cancel|track)\b/.test(text)) {
      const named = menu && [...this.catalog.restaurants.values()].find(r => text.includes(r.name.toLowerCase()));
      const cuisine = CUISINES.find(c => text.includes(c.toLowerCase()));
      const restaurant = named || (menu && !other && !cuisine && !unavailable ? cart.restaurant : null);
      const query = unavailable || (other || named ? '' : this.food(text));
      const min = /\b(spicy|teekha)\b/.test(text) ? 3 : 0;
      const max = /\b(mild|light|less spicy)\b/.test(text) ? 2 : 5;
      if (!latest) {
        state.options = undefined;
        if (restaurant) return { call: 'get_menu', args: { restaurant_id: restaurant.id } };
        return { call: 'search_restaurants', args: { query: query || undefined, cuisine, limit: 20, min_spice: max === 2 ? 0 : min, max_spice: max } };
      }
      const missing = done[0].name === 'search_restaurants' && done[0].data.match !== 'exact';
      if (missing && done.length === 1 && (query || cuisine))
        return { call: 'search_restaurants', args: { limit: 20, min_spice: max === 2 ? 0 : min, max_spice: max } };
      const rows: { dish: Candidate; restaurant: string; name: string; cuisine: string }[] = [];
      const groups = restaurant ? [{ ...latest.data.restaurant, matching_dishes: latest.data.dishes.filter((d: any) => d.orderable) }] : latest.data.restaurants;
      for (const r of groups) {
        if (other && r.cuisine === cart.restaurant?.cuisine) continue;
        for (const dish of r.matching_dishes) {
          if (dish.eta_minutes > (state.max_eta_minutes ?? Infinity) || dish.spice_level > max || (max === 5 && dish.spice_level < min)) continue;
          rows.push({ dish, restaurant: r.id, name: r.name, cuisine: r.cuisine });
        }
      }
      rows.sort((a,b) => Number(a.dish.price > (user.budget ?? Infinity)) - Number(b.dish.price > (user.budget ?? Infinity)) || b.dish.rating - a.dish.rating);
      const seen = new Set<string>();
      const unique = rows.filter(r => !seen.has(r.dish.name) && seen.add(r.dish.name));
      const cuisines = new Set<string>();
      const first = unique.filter(r => !cuisines.has(r.cuisine) && cuisines.add(r.cuisine));
      const options = restaurant ? unique : [...first, ...unique.filter(r => !first.includes(r))].slice(0, 6);
      const intro = missing && (query || cuisine) ? 'I couldn’t find a matching ' + (query || cuisine) + ' in ' + user.city + ' with your filters. ' : '';
      if (!options.length) return { say: intro + 'No dishes fit these filters' + (restaurant ? ' at ' + latest.data.restaurant.name : '') + '. Would you like to change the budget or delivery time?' };
      state.options = options.map(r => ({ id: r.dish.id, restaurant: r.restaurant }));
      const heading = restaurant ? latest.data.restaurant.name + ' menu' : missing || other ? 'Other dishes to try' : 'Recommended dishes in ' + user.city;
      const lines = options.map(({dish, name, cuisine}, i) => (i + 1) + '. **' + dish.name + '** · ' + rupees(dish.price) + ' · ' + dish.eta_minutes + ' min' + (restaurant ? '' : ' · ' + name + ' (' + cuisine + ')'));
      const remaining = state.max_total === undefined ? undefined : Math.max(0, state.max_total - cart.total);
      const canAdd = !cart.restaurant || (options[0].restaurant === cart.restaurant.id && options[0].dish.price <= (remaining ?? Infinity));
      const action = canAdd ? 'Say “add option 1” to choose a dish.' : 'To switch meals, say “replace cart with option 1”. Your cart is unchanged.';
      const balance = cart.items.length && state.max_total !== undefined ? ' Your cart is ' + rupees(cart.total) + ' against a ' + rupees(state.max_total) + ' limit (' + rupees(remaining!) + ' left). Prices above are per dish.' : '';
      return { say: [intro + '**' + heading + '**', ...lines, action + balance].join('\n\n') };
    }

    const swap = text.match(/\b(?:swap|replace|change)\b\s+(?:the |my )?(.+?)\s+(?:for|with|to)\s+(.+)/);
    if (swap) {
      const old = cart.items.find((i) => tokens(swap[1]).some((t) => tokens(i.name).includes(t)));
      const want = this.food(swap[2]);
      const searches = done.filter((d) => d.name === 'search_restaurants').length;
      // Try the same cuisine first, then widen to everything nearby.
      if (!search || (searches === 1 && !want && !search.data.restaurants.length)) {
        if (!old) return { say: 'That dish is not in your cart. Which dish should I swap?' };
        const milder = /less spicy|mild/.test(swap[2]);
        return { call: 'search_restaurants', args: { query: want || undefined, cuisine: want || searches ? undefined : cart.restaurant!.cuisine,
          max_spice: milder ? Math.max(0, old.spice_level - 1) : undefined, limit: 20 } };
      }
      const flat = search.data.restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => ({ ...d, r: r.id })));
      const options = flat.filter((d: any) => d.id !== old?.dish_id && (cart.items.length === 1 || d.r === cart.restaurant?.id));
      const pick = search.data.match === 'exact' && (options.find((d: any) => d.r === cart.restaurant?.id) ?? options[0]);
      if (!pick) return { say: 'I could not find a safe replacement for that. Should I keep the cart as it is?' };
      if (latest!.name === 'search_restaurants') {
        return { call: 'add_to_cart', args: { dish_id: pick.id, quantity: old?.quantity ?? 1, swap_dish_id: old?.dish_id } };
      }
      return { call: 'preview_order' };
    }

    if (/\bremove\b|hata/.test(text)) {
      const item = cart.items.find((i) => tokens(text).some((t) => tokens(i.name).includes(t)));
      if (latest) return cart.items.length ? { call: 'preview_order' } : { say: 'Removed. Your cart is empty now. What would you like?' };
      return item ? { call: 'update_cart_item', args: { dish_id: item.dish_id, quantity: 0 } } : { say: 'I cannot see that dish in your cart. Which one should I remove?' };
    }

    // New order.
    const stated = understand(text);
    const quantity = toNumber(text.match(new RegExp(`\\bfor ${COUNT}\\b`))?.[1])
      ?? toNumber(text.match(new RegExp(`(?:^|\\b(?:order|get me|add|want|bring) )${COUNT}\\s+(?!min|rupee|rs|ke|se|tak)[a-z]`))?.[1]) ?? 1;
    const reset = /\b(?:start over|start fresh|replace (?:the |my )?cart)\b/.test(text);
    const available = state.max_total === undefined ? undefined : state.max_total - (reset ? 0 : cart.total);
    if (available !== undefined && available < quantity) return { say: 'That would exceed your limit. What budget should I use?' };
    const place = text.match(/\bfrom ([a-z' ]+?\s*\d*)(?:,|$|\.)/)?.[1]?.trim();
    const query = place ?? this.food(text);
    const spicy = /\b(spicy|teekha|hot)\b/.test(text), mild = /\b(light|mild)\b/.test(text), jain = /\bjain\b/.test(text), veg = /\bveg(etarian)?\b/.test(text) && !/non.?veg/.test(text);
    if (!search) {
      if (!query && !spicy && !mild && !jain && !veg && !stated.max_total && !state.max_total) return { say: 'Happy to help! What are you in the mood for: something spicy, a biryani, or a light meal?' };
      return { call: 'search_restaurants', args: { query: query || undefined, max_price: available === undefined ? undefined : available / quantity, max_eta_minutes: stated.max_eta_minutes ?? state.max_eta_minutes,
        min_spice: spicy ? 3 : undefined, max_spice: mild ? 2 : undefined, veg_only: veg || undefined, diet: jain ? 'jain' : undefined, exclude_allergens: stated.exclude_allergens } };
    }

    const { match, note, restaurants, blocked_for_safety: blocked } = search.data;
    if (match === 'exact') {
      const nearby = restaurants.filter((r: any) => reset || !cart.restaurant || r.id === cart.restaurant.id);
      const choices = nearby.flatMap((r: any) => r.matching_dishes);
      if (!choices.length) return { say: 'That would switch restaurants. Should I keep your cart, or would you like to say “start over” with the new dish?' };
      const dish = choices.find((d: any) => !user.budget || d.price * quantity + (reset ? 0 : cart.total) <= user.budget) ?? choices[0];
      return { call: 'add_to_cart', args: { dish_id: dish.id, quantity, replace_cart: reset || undefined } };
    }
    if (place && match === 'none') return { say: `I could not find a restaurant called "${place}" in your city, so I have not added anything. Is there another place or a dish you would like?` };
    const options = restaurants.slice(0, 2).map((r: any) => `${r.matching_dishes[0].name} from ${r.name} (${rupees(r.matching_dishes[0].price)})`).join(' or ');
    if (!query && !place && !blocked.examples.length) {
      const reason = available === undefined ? 'your current filters' : 'the remaining ' + rupees(available) + ' budget';
      return { say: 'No matching meals fit ' + reason + '.' + (cart.items.length ? ' Your cart is unchanged. Say “show me options” to compare other meals.' : ' Would you like to adjust the price or delivery time?') };
    }
    const why = note.replace(/ The results below.*$/, '').replace("this user's", 'your');
    const unsafe = blocked.examples.length ? ` I left out ${blocked.examples.join(', ')} to keep you safe.` : '';
    return { say: `Sorry, I can't get you that. ${why}${unsafe} ${options ? `As an alternative, how about ${options}?` : 'Would you like an alternative, such as another cuisine?'}` };
  }

  private food(text: string) {
    const cleaned = text.replace(/\b(?:no|without|allergic to)\s+\w+/g, ' ').replace(/\b[a-z]+[ -]free\b/g, ' ');
    return tokens(cleaned).filter((t) => t !== 'veg' && !/^\d+$/.test(t) && this.vocabulary.has(t)).join(' ');
  }
}

function turnResults(messages: Message[]): Done[] {
  const calls = new Map(messages.flatMap((m) => (m.role === 'assistant' ? m.tool_calls ?? [] : [])).map((c) => [c.id, c.function]));
  return messages.flatMap((m) => {
    if (m.role !== 'tool') return [];
    const fn = calls.get(m.tool_call_id)!;
    const data = JSON.parse(m.content);
    return [{ name: fn.name, args: JSON.parse(fn.arguments), data, error: data.error }];
  });
}

interface Candidate { id: string; name: string; price: number; rating: number; spice_level: number; eta_minutes: number }
interface RestaurantMatches { id: string; matching_dishes: Candidate[] }

// Small local models only choose a dish. They cannot change the quantity, user, restaurant
// scope, limits or payment state. The resulting tool call still traverses the MCP gate.
async function selectDish(model: ChatCompletions, request: string, matches: RestaurantMatches[],
  args: Record<string, unknown>, { user, cart, state }: PlannerContext, signal?: AbortSignal): Promise<Completion> {
  const qty = Number(args.quantity);
  const existing = args.replace_cart ? 0 : cart.total;
  const safe = matches.filter(r => args.replace_cart || !cart.restaurant || r.id === cart.restaurant.id)
    .flatMap(r => r.matching_dishes)
    .filter(d => existing + qty * d.price <= (state.max_total ?? Infinity));
  const within = safe.filter(d => !user.budget || existing + qty * d.price <= user.budget);
  const options = (within.length ? within : safe).slice(0, 6);
  if (!options.length) throw new Error('No eligible choices for model selection.');
  const candidates = options.map(d => [d.id, d.name, d.price, d.rating, d.spice_level, d.eta_minutes]);
  const result = await model.complete({
    signal, context: undefined, onText: () => {}, requiredTool: true,
    messages: [
      { role: 'system', content: 'Call add_to_cart once. Pick the best matching dish from the provided choices. Prefer high ratings and lower prices. Columns are ID, name, price, rating, spice, delivery minutes.' },
      { role: 'user', content: JSON.stringify({ request, candidates }) },
    ],
    tools: [{ type: 'function', function: { name: 'add_to_cart', description: 'Select a listed dish by ID.',
      parameters: { type: 'object', properties: { dish_id: { type: 'string', enum: options.map(d => d.id) } },
        required: ['dish_id'], additionalProperties: false } } }],
  });
  const choice = result.toolCalls[0];
  let id: unknown;
  try { id = JSON.parse(choice?.function.arguments ?? '{}').dish_id; } catch { /* fail closed below */ }
  if (result.toolCalls.length !== 1 || choice?.function.name !== 'add_to_cart' || !options.some(d => d.id === id)) {
    throw new Error('The model did not select an eligible dish.');
  }
  choice.function.arguments = JSON.stringify({ ...args, dish_id: id });
  return { ...result, text: '', modelCall: true };
}
