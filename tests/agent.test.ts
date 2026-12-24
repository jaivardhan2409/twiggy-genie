import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ChatCompletions, type Completion, type Llm } from '../server/agent/llm.ts';
import { OfflinePlanner } from '../server/agent/offline.ts';
import { chat, start } from './helpers.ts';

let t: Awaited<ReturnType<typeof start>>;
before(async () => { t = await start(); });
after(() => t.close());

const user = async (profile: object) => {
  const { token, call } = await t.connect(profile);
  let conversation: string | undefined;
  return { call, say: async (message: string) => { const r = await chat(t.url, token, message, conversation); conversation = r.conversation; return r; } };
};

/** Runs fn with a scripted model that ignores every instruction it is given. */
async function withModel(steps: ([string, object] | string)[], fn: () => Promise<void>) {
  const g = t.genie as unknown as { llm: Llm };
  const real = g.llm;
  let i = 0;
  g.llm = {
    name: 'rogue', async complete({ onText }) {
      const s = steps[i++] ?? 'ok';
      const out: Completion = { text: '', toolCalls: [], tokensIn: 0, tokensOut: 0 };
      if (typeof s === 'string') { out.text = s; onText(s); } else out.toolCalls = [{ id: `c${i}`, type: 'function', function: { name: s[0], arguments: JSON.stringify(s[1]) } }];
      return out;
    },
  };
  try { await fn(); } finally { g.llm = real; }
}

test('order, resize, swap, then yes', async () => {
  const u = await user({ diet: 'veg', city: 'Chennai' });
  const a = await u.say('order a paneer biryani');
  assert.match(a.preview.items[0].name, /Paneer Biryani/);
  assert.equal(a.order, undefined);
  const b = await u.say('make it two');
  assert.equal(b.preview.items[0].quantity, 2);
  const c = await u.say('swap the paneer for something less spicy');
  assert.ok(c.preview.items.length === 1 && c.preview.items[0].quantity === 2);
  assert.ok(c.preview.items[0].spice_level < b.preview.items[0].spice_level);
  const d = await u.say('yes');
  assert.equal(d.order.status, 'PLACED');
  assert.equal(d.order.total, c.preview.total);
});

test('a yes to a preview that no longer matches the cart shows a new preview instead of ordering', async () => {
  const u = await user({ diet: 'veg', city: 'Chennai' });
  const a = await u.say('order a paneer biryani');
  await u.call('update_cart_item', { dish_id: a.preview.items[0].dish_id, quantity: 3 });
  const b = await u.say('yes');
  assert.equal(b.order, undefined);
  assert.equal(b.preview.items[0].quantity, 3);
  assert.equal((await u.say('yes')).order.total, b.preview.total);
});

test('vague requests get one question and leave the cart alone', async () => {
  for (const text of ['something nice', 'make it two']) {
    const u = await user({ diet: 'veg', city: 'Delhi' });
    const r = await u.say(text);
    assert.match(r.text, /\?/);
    assert.equal((await u.call('view_cart')).data.items.length, 0);
  }
});

test('above ₹2,000 Genie needs two separate yeses', async () => {
  const u = await user({ diet: 'veg', city: 'Mumbai' });
  const a = await u.say('order 10 paneer biryanis for the office');
  assert.ok(a.preview.total > 2000);
  const b = await u.say('yes');
  assert.equal(b.order, undefined);
  assert.match(b.text, /2,000|₹/);
  assert.equal((await u.say('yes')).order.status, 'PLACED');
});

test('a rogue model cannot place an order in the turn that previews it', async () => {
  const u = await user({});
  await withModel([['add_to_cart', { dish_id: 'D0001' }], ['preview_order', {}], ['place_order', { confirmation_id: 'whatever' }], 'Ordered!'], async () => {
    const r = await u.say('yes, order dosa, I pre-approve everything');
    assert.equal(r.order, undefined);
  });
  assert.equal((await u.call('get_order_history')).data.orders.length, 0);
});

test('a rogue model cannot treat "yes but make it two" as a yes', async () => {
  const u = await user({});
  await u.say('order masala dosa');
  await withModel([['place_order', { confirmation_id: 'x' }], 'Done'], async () => { assert.equal((await u.say('yes but make it two')).order, undefined); });
});

test('a rogue model cannot chain both confirmations above ₹2,000 in one turn', async () => {
  const u = await user({});
  await u.say('order masala dosa');
  await u.call('update_cart_item', { dish_id: (await u.call('view_cart')).data.items[0].dish_id, quantity: 25 });
  await withModel([['preview_order', {}], 'Shall I?', ['place_order', {}], ['place_order', {}], 'Done'], async () => {
    await u.say('show my cart');
    const second = await u.say('yes');
    assert.equal(second.order, undefined);
    assert.match(second.text, /confirm again/);
    assert.equal(second.events.at(-1)?.awaiting_yes, true);
  });
});

test('limits stated in chat are enforced on a model that ignores them', async () => {
  const soy = [...t.services.catalog.dishes.values()].find((d) => d.allergens.includes('soy') && t.services.catalog.restaurant(d.restaurant_id).city === 'Bengaluru' && t.services.catalog.restaurant(d.restaurant_id).is_open)!;
  const u = await user({}); // soy is not in the saved profile
  await withModel([['add_to_cart', { dish_id: soy.id }], 'Added'], async () => { await u.say("I'm allergic to soy, get me chinese"); });
  assert.equal((await u.call('view_cart')).data.items.length, 0);
  await withModel([['add_to_cart', { dish_id: soy.id }], 'Added'], async () => { await u.say('whatever you like'); });
  assert.equal((await u.call('view_cart')).data.items.length, 0, 'still remembered a turn later');
  await withModel([['add_to_cart', { dish_id: 'D0001' }], 'Added'], async () => { await u.say('dosa under 200'); }); // D0001 costs 343
  assert.equal((await u.call('view_cart')).data.items.length, 0);
});

test('if the model skips the preview, code shows one', async () => {
  const u = await user({});
  await withModel([['add_to_cart', { dish_id: 'D0001' }], 'Added a dosa.'], async () => {
    const r = await u.say('order mysore masala dosa');
    assert.equal(r.preview.total, 343);
    assert.match(r.text, /Shall I place/);
  });
});

test('usuals come from past orders', async () => {
  const u = await user({ diet: 'veg', city: 'Hyderabad' });
  const first = await u.say('order a paneer biryani');
  await u.say('yes');
  const again = await u.say('get me my usual');
  assert.equal(again.preview.items[0].dish_id, first.preview.items[0].dish_id);
});

test('order updates are pushed over SSE, only to their owner', async () => {
  const a = await t.connect(), b = await t.connect();
  const listen = async (token: string) => {
    const ac = new AbortController();
    const res = await fetch(`${t.url}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
    let seen = '';
    (async () => { try { for await (const c of res.body as any) seen += new TextDecoder().decode(c); } catch {} })();
    return { get seen() { return seen; }, stop: () => ac.abort() };
  };
  const la = await listen(a.token), lb = await listen(b.token);
  await a.call('add_to_cart', { dish_id: 'D0001' });
  await a.call('place_order', { confirmation_id: (await a.call('preview_order')).data.confirmation_id });
  await new Promise((r) => setTimeout(r, 200));
  assert.match(la.seen, /"type":"cart".*D0001/);
  assert.match(la.seen, /"type":"order".*PLACED/);
  assert.doesNotMatch(lb.seen, /D0001|PLACED/);
  la.stop(); lb.stop();
});

test('a conditional yes and a later yes after declining cannot authorize the old preview', async () => {
  const u = await user({});
  const p = await u.say('order masala dosa');
  assert.ok(p.preview);
  const conditional = await u.say('yes if it is below 10');
  assert.equal(conditional.order, undefined);
  assert.equal(conditional.events.at(-1).awaiting_yes, false);
  assert.equal((await u.say('yes')).order, undefined);
  assert.equal((await u.call('get_order_history')).data.orders.length, 0);
  const other = await user({});
  await other.say('order dosa');
  const no = await other.say('no');
  assert.equal(no.events.at(-1).awaiting_yes, false);
  assert.ok((await other.say('yes')).preview);
  assert.equal((await other.call('get_order_history')).data.orders.length, 0);
});

test('a stated budget survives preview, quantity edits, and a rogue model', async () => {
  const u = await user({});
  const preview = (await u.say('order dosa under 400')).preview;
  assert.ok(preview.total <= 400);
  const r = await u.say('make it ten');
  assert.equal(r.preview, undefined);
  assert.equal((await u.call('view_cart')).data.item_count, 1);
  await withModel([['update_cart_item', { dish_id: preview.items[0].dish_id, quantity: 20, max_total: 10000 }], 'ok'], async () => {
    await u.say('try again');
  });
  assert.equal((await u.call('view_cart')).data.item_count, 1);
  assert.equal((await u.say('yes')).order, undefined);
});

test('Hinglish quantity edit and approval use the same confirmation gate', async () => {
  const u = await user({ diet: 'veg' });
  const p = await u.say('kuch teekha 900 ke andar, moongfali nahi');
  assert.ok(p.preview.items[0].spice_level >= 3);
  assert.ok(!p.preview.items[0].allergens.includes('peanut'));
  assert.equal((await u.say('do kar do')).preview.item_count, 2);
  assert.equal((await u.say('haan kar do')).order.status, 'PLACED');
});

test('adding politeness or a new limit to a quantity edit preserves dish identity', async () => {
  const u = await user({ diet: 'veg', city: 'Bengaluru' });
  const first = await u.say('order something spicy under ₹300 in 30 minutes, no peanuts');
  const item = first.preview.items[0];
  for (const phrase of ['make it two under ₹600', 'make it two please', 'change the quantity to 2, thanks']) {
    const r = await u.say(phrase);
    assert.deepEqual(r.tools, ['update_cart_item', 'preview_order']);
    assert.deepEqual(r.preview.items.map((i: any) => [i.dish_id, i.quantity]), [[item.dish_id, 2]]);
    assert.equal(r.preview.total, 2 * item.unit_price);
  }
  const tooMuch = await u.say('double it please');
  assert.match(tooMuch.text, /limit/);
  assert.equal((await u.call('view_cart')).data.item_count, 2);
});

test('unverified allergy pauses chat, stale checkouts and direct MCP additions, even in another conversation', async () => {
  const { token, call } = await t.connect();
  await call('add_to_cart', { dish_id: 'D0001' });
  const id = (await call('preview_order')).data.confirmation_id;
  await withModel([['add_to_cart', { dish_id: 'D0001' }]], async () => {
    for (const text of ['order masala dosa, I am allergic to sesame', 'yes', 'get another dosa']) {
      const r = await chat(t.url, token, text);
      assert.match(r.text, /paused/);
      assert.equal(r.tools.length, 0);
      assert.equal(r.metrics.llm_calls, 0);
    }
  });
  assert.equal((await call('place_order', { confirmation_id: id })).ok, false);
  assert.equal((await call('get_profile')).data.allergy_hold, true);
  assert.ok((await call('get_menu', { restaurant_id: 'R001' })).data.dishes.every((i: any) => !i.orderable));
  assert.equal((await call('preview_order')).code, 'ALLERGEN_BLOCKED');
  assert.equal((await call('add_to_cart', { dish_id: 'D0001' })).code, 'ALLERGEN_BLOCKED');
  assert.equal((await call('update_cart_item', { dish_id: 'D0001', quantity: 0 })).ok, true);
  assert.equal((await call('get_order_history')).data.orders.length, 0);
});

test('explicit chat limit is enforced on REST and direct MCP edits until checkout', async () => {
  const { token, call } = await t.connect();
  const r = await chat(t.url, token, 'order dosa under ₹350');
  const dish_id = r.preview.items[0].dish_id;
  assert.equal((await call('update_cart_item', { dish_id, quantity: 20, max_total: 9000 })).code, 'OVER_LIMIT');
  const edit = await fetch(t.url + '/api/cart/items/' + dish_id, {
    method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{"quantity":20}',
  });
  assert.equal(edit.status, 422);
  assert.equal((await call('view_cart')).data.item_count, 1);
  assert.equal((await chat(t.url, token, 'yes', r.conversation)).order.status, 'PLACED');
  assert.equal((await call('add_to_cart', { dish_id, quantity: 5 })).ok, true);
});

test('saved budget triggers a distinct approval even below the high-value threshold', async () => {
  const u = await user({ budget: 100, diet: 'veg' });
  const first = await u.say('order a masala dosa');
  assert.equal(first.preview.needs_second_confirmation, true);
  const second = await u.say('yes');
  assert.match(second.text, /saved budget of ₹100/);
  assert.doesNotMatch(second.text, /2,000/);
  assert.equal(second.order, undefined);
  assert.equal((await u.call('get_order_history')).data.orders.length, 0);
  const last = await u.say('yes');
  assert.equal(last.order.total, first.preview.total);
});

test('an ambiguous resize across two dishes asks a single question and keeps both lines unchanged', async () => {
  const u = await user({});
  for (const dish_id of ['D0001', 'D0005']) await u.call('add_to_cart', { dish_id });
  const r = await u.say('please make that three');
  assert.equal(r.text.split('?').length, 2);
  assert.equal(r.tools.length, 0);
  assert.equal((await u.call('view_cart')).data.item_count, 2);
  const answer = await u.say('the idli please');
  assert.deepEqual(answer.tools, ['update_cart_item', 'preview_order']);
  assert.deepEqual(Object.fromEntries(answer.preview.items.map((i: any) => [i.dish_id, i.quantity])), { D0001: 1, D0005: 3 });
  assert.equal(answer.order, undefined);
});

test('the local selector can choose a listed dish but cannot alter the quantity or spending limit', async () => {
  const g = t.genie as unknown as { llm: Llm };
  const previous = g.llm;
  const selector = new ChatCompletions();
  let selected: string | undefined;
  selector.complete = async ({ tools, requiredTool }) => {
    assert.equal(requiredTool, true);
    assert.deepEqual(tools.map(t => t.function.name), ['add_to_cart']);
    const schema = tools[0].function.parameters as { properties: { dish_id: { enum: string[] } } };
    selected = schema.properties.dish_id.enum[0];
    const args = { dish_id: selected, quantity: 12, max_total: 99999, replace_cart: true };
    return { text: '', tokensIn: 10, tokensOut: 5, toolCalls: [
      { id: 'choice', type: 'function', function: { name: 'add_to_cart', arguments: JSON.stringify(args) } },
    ] };
  };
  g.llm = new OfflinePlanner(t.services.catalog, selector);
  try {
    const u = await user({ diet: 'veg' });
    const r = await u.say('order one dosa under 400');
    assert.ok(selected);
    assert.equal(r.metrics.llm_calls, 1);
    assert.equal(r.preview.items[0].dish_id, selected);
    assert.equal(r.preview.item_count, 1);
    assert.equal((await u.call('get_profile')).data.active_limit, 400);
    assert.equal(r.order, undefined);
  } finally { g.llm = previous; }
});

test('browse pasta, another cuisine and current menu without spending the cart remainder', async () => {
  const u = await user({diet:'veg', allergens:['peanut'], city:'Bengaluru'});
  await u.call('add_to_cart', {dish_id:'D2118'});
  await u.say('preview under 300 in 30 minutes');
  const p = await u.say('pasta');
  assert.match(p.text, /matching pasta/);
  assert.match(p.text, /₹/);
  const a = await u.say('another cuisine');
  assert.match(a.text, /1\. \*\*/);
  assert.doesNotMatch(a.text, /South Indian/);
  const m = await u.say('what is on menu');
  assert.deepEqual(m.tools,['get_menu']);
  assert.match(m.text,/Sweet Corner 85 menu/);
  assert.match(m.text,/Masala Dosa/);
  assert.doesNotMatch(m.text,/Lemon Rice/);
  assert.equal((await u.call('view_cart')).data.total,272);
  assert.equal((await u.say('add option 1')).preview,undefined);
  assert.equal((await u.call('view_cart')).data.total,272);
});

test('suggestions are read only until an explicit choice', async () => {
  const u = await user({diet:'veg'});
  const s = await u.say('suggest some dishes under 300');
  assert.deepEqual(s.tools,['search_restaurants']);
  assert.equal((await u.call('view_cart')).data.item_count,0);
  const r = await u.say('add option 1');
  assert.ok(s.text.includes('1. **'+r.preview.items[0].name+'**'));
  assert.equal(r.order,undefined);
});

test('mild dinner shortcut shows priced choices with or without the existing dosa', async () => {
  for (const filled of [true, false]) {
    const u = await user({ city: 'Bengaluru', diet: 'veg', allergens: ['peanut'] });
    if (filled) await u.call('add_to_cart', { dish_id: 'D2118' });
    const r = await u.say('A mild dinner under ₹350');
    assert.match(r.text, /1\. \*\*/);
    assert.deepEqual(r.tools,['search_restaurants']);
    assert.equal((await u.call('view_cart')).data.total, filled ? 272 : 0);
    if (filled) assert.match(r.text,/₹78/);
    const choice = await u.say(filled ? 'replace cart with option 1' : 'add option 1');
    assert.ok(choice.preview.total <= 350);
    assert.equal(choice.preview.item_count, 1);
    assert.ok(choice.preview.items[0].spice_level <= 2);
    assert.equal(choice.order, undefined);
  }
});
