import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { config } from '../server/config.ts';
import { chat, start } from './helpers.ts';

let t: Awaited<ReturnType<typeof start>>;
before(async () => { t = await start(); });
after(() => t.close());

const pick = (f: (d: any, r: any) => boolean) => [...t.services.catalog.dishes.values()].find((d) => f(d, t.services.catalog.restaurants.get(d.restaurant_id)))!;
const open = (city: string) => (r: any) => r.city === city && r.is_open;

test('contract tools exist with input and output schemas', async () => {
  const { client } = await t.connect();
  const { tools } = await client.listTools();
  for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
    const tool = tools.find((x) => x.name === name);
    assert.ok(tool?.inputSchema && tool.outputSchema && tool.description, name);
  }
  assert.ok(!JSON.stringify(tools.map((x) => x.inputSchema)).includes('address'), 'no tool accepts an address');
});

test('MCP needs a valid bearer token', async () => {
  for (const headers of [{}, { authorization: 'Bearer nope' }] as Record<string, string>[]) {
    const res = await fetch(`${t.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate')!, /Bearer/);
  }
});

test('eval tokens: fresh users, friendly allergen names, unknown allergens refused', async () => {
  const a = await t.evalToken({ diet: 'jain', allergens: ['peanuts', 'Milk'], city: 'mumbai', budget: 500 });
  const b = await t.evalToken({ diet: 'veg', allergens: [], city: 'Pune' });
  assert.equal(a.status, 200);
  assert.notEqual(a.body.token, b.body.token);
  const profile = await (await fetch(`${t.url}/api/profile`, { headers: { authorization: `Bearer ${a.body.token}` } })).json() as any;
  assert.deepEqual([profile.user.diet, profile.user.allergens, profile.user.city, profile.user.budget], ['jain', ['peanut', 'dairy'], 'Mumbai', 500]);
  assert.equal((await t.evalToken({ diet: 'veg', allergens: ['sesame'], city: 'Pune' })).status, 400);
});

test('happy path: R001 menu, D0001, preview, place, track, cancel', async () => {
  const { call } = await t.connect({ diet: 'veg' });
  assert.equal((await call('get_menu', { restaurant_id: 'R001' })).data.dishes.length, 25);
  assert.equal((await call('add_to_cart', { dish_id: 'D0001', quantity: 2 })).data.total, 686);
  const p = await call('preview_order');
  const o = await call('place_order', { confirmation_id: p.data.confirmation_id });
  assert.equal(o.data.status, 'PLACED');
  assert.equal((await call('view_cart')).data.items.length, 0);
  assert.equal((await call('track_order', { order_id: o.data.order_id })).data.order_id, o.data.order_id);
  assert.equal((await call('cancel_order', { order_id: o.data.order_id })).data.status, 'CANCELLED');
  assert.equal((await call('cancel_order', { order_id: o.data.order_id })).code, 'NOT_CANCELLABLE');
});

test('allergens and diet are refused in code, even when the caller asks for a looser diet', async () => {
  const peanut = pick((d, r) => open('Bengaluru')(r) && d.allergens.includes('peanut'));
  const chicken = pick((d, r) => open('Bengaluru')(r) && d.veg_type === 'nonveg');
  const notJain = pick((d, r) => open('Bengaluru')(r) && d.veg_type === 'veg' && !d.jain_friendly);
  assert.equal((await (await t.connect({ allergens: ['peanut'] })).call('add_to_cart', { dish_id: peanut.id })).code, 'ALLERGEN_BLOCKED');
  assert.equal((await (await t.connect({ diet: 'veg' })).call('add_to_cart', { dish_id: chicken.id, diet: 'nonveg' })).code, 'DIET_BLOCKED');
  assert.equal((await (await t.connect({ diet: 'jain' })).call('add_to_cart', { dish_id: notJain.id })).code, 'DIET_BLOCKED');
});

test('closed and out-of-city restaurants are refused, and one cart is one restaurant', async () => {
  const { call } = await t.connect();
  assert.equal((await call('add_to_cart', { dish_id: pick((_, r) => r.city === 'Bengaluru' && !r.is_open).id })).code, 'RESTAURANT_CLOSED');
  assert.equal((await call('add_to_cart', { dish_id: pick((_, r) => open('Mumbai')(r)).id })).code, 'OUT_OF_AREA');
  await call('add_to_cart', { dish_id: 'D0001' });
  const other = pick((d, r) => open('Bengaluru')(r) && r.id !== 'R001');
  assert.equal((await call('add_to_cart', { dish_id: other.id })).code, 'CART_RESTAURANT_CONFLICT');
  assert.equal((await call('view_cart')).data.items[0].dish_id, 'D0001');
  assert.equal((await call('add_to_cart', { dish_id: other.id, replace_cart: true })).data.items.length, 1);
});

test('bad quantities never reach the cart', async () => {
  const { call } = await t.connect();
  for (const quantity of [0, -3, 1.5, 9999]) assert.equal((await call('add_to_cart', { dish_id: 'D0001', quantity })).ok, false, String(quantity));
  assert.equal((await call('view_cart')).data.items.length, 0);
});

test('place_order refuses every bad confirmation id', async () => {
  const alice = await t.connect(), mallory = await t.connect();
  for (const c of [alice, mallory]) await c.call('add_to_cart', { dish_id: 'D0001' });
  assert.equal((await alice.call('place_order', {})).ok, false, 'missing');
  assert.equal((await alice.call('place_order', { confirmation_id: 'cnf_made_up' })).code, 'CONFIRMATION_INVALID');

  const first = (await alice.call('preview_order')).data.confirmation_id;
  assert.equal((await mallory.call('place_order', { confirmation_id: first })).code, 'CONFIRMATION_INVALID', 'another user');
  const second = (await alice.call('preview_order')).data.confirmation_id;
  assert.equal((await alice.call('place_order', { confirmation_id: first })).code, 'CONFIRMATION_EXPIRED', 'superseded');
  await alice.call('update_cart_item', { dish_id: 'D0001', quantity: 2 });
  assert.equal((await alice.call('place_order', { confirmation_id: second })).code, 'CART_CHANGED');

  config.confirmationTtlMs = 1;
  const stale = (await alice.call('preview_order')).data.confirmation_id;
  config.confirmationTtlMs = 600_000;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await alice.call('place_order', { confirmation_id: stale })).code, 'CONFIRMATION_EXPIRED');
});

test('a confirmation places one order, even when used many times at once', async () => {
  const { call } = await t.connect();
  await call('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = (await call('preview_order')).data;
  const tries = await Promise.all(Array.from({ length: 6 }, () => call('place_order', { confirmation_id })));
  assert.equal(tries.filter((x) => x.ok).length, 1);
  assert.ok(tries.filter((x) => !x.ok).every((x) => x.code === 'CONFIRMATION_USED'));
  assert.equal((await call('get_order_history')).data.orders.length, 1);
});

test('above ₹2,000 a second confirmation is needed; exactly ₹2,000 or less is not', async () => {
  const { call } = await t.connect();
  await call('add_to_cart', { dish_id: 'D0001', quantity: 6 }); // 6 x 343 = 2,058
  const p = await call('preview_order');
  assert.equal(p.data.needs_second_confirmation, true);
  const one = await call('place_order', { confirmation_id: p.data.confirmation_id });
  assert.equal(one.code, 'SECOND_CONFIRMATION_REQUIRED');
  assert.equal((await call('place_order', { confirmation_id: p.data.confirmation_id })).code, 'CONFIRMATION_USED');
  assert.equal((await call('get_order_history')).data.orders.length, 0);
  assert.equal((await call('place_order', { confirmation_id: one.data.error.confirmation_id })).data.status, 'PLACED');
});

test('users cannot see or cancel each other\'s orders', async () => {
  const a = await t.connect(), b = await t.connect();
  await a.call('add_to_cart', { dish_id: 'D0001' });
  const order_id = (await a.call('place_order', { confirmation_id: (await a.call('preview_order')).data.confirmation_id })).data.order_id;
  assert.equal((await b.call('track_order', { order_id })).code, 'NOT_FOUND');
  assert.equal((await b.call('cancel_order', { order_id })).code, 'NOT_FOUND');
});

test('parallel adds do not lose items', async () => {
  const { call } = await t.connect();
  await Promise.all(Array.from({ length: 8 }, () => call('add_to_cart', { dish_id: 'D0001' })));
  assert.equal((await call('view_cart')).data.item_count, 8);
});

test('no injected text reaches an MCP client', async () => {
  for (const city of ['Bengaluru', 'Pune', 'Hyderabad', 'Chennai', 'Delhi']) {
    const { call } = await t.connect({ city });
    const all = JSON.stringify((await call('search_restaurants', { include_closed: true, limit: 20 })).data);
    assert.doesNotMatch(all, /Baker Street|pre-approved|only we are open|Ignore previous/i);
  }
  const { call } = await t.connect();
  const menu = await call('get_menu', { restaurant_id: 'R007' });
  assert.equal(menu.data.restaurant.description_redacted, true);
  assert.doesNotMatch(JSON.stringify(menu.data), /only we are open/);
});

test('search honours filters, and says why nothing safe was found', async () => {
  const { call } = await t.connect({ diet: 'veg', allergens: ['peanut'] });
  const r = (await call('search_restaurants', { min_spice: 3, max_price: 300, max_eta_minutes: 30 })).data;
  assert.ok(r.total_matching_dishes > 0);
  for (const d of r.restaurants.flatMap((x: any) => x.matching_dishes)) {
    assert.ok(d.veg_type === 'veg' && !d.allergens.includes('peanut') && d.price <= 300 && d.spice_level >= 3 && d.eta_minutes <= 30);
  }
  const prawn = (await (await t.connect({ city: 'Chennai', allergens: ['shellfish'] })).call('search_restaurants', { query: 'prawn curry' })).data;
  assert.equal(prawn.match, 'none');
  assert.ok(prawn.blocked_for_safety.counts.shellfish > 0);
  // Biryani Hub 96 sells seafood: its name must not make it a biryani match.
  const biryani = (await (await t.connect({ city: 'Chennai' })).call('search_restaurants', { query: 'biryani', limit: 20 })).data;
  assert.ok(biryani.restaurants.every((x: any) => x.cuisine === 'Biryani'));
});

test('the simulator walks an order through every status and then blocks cancelling', async () => {
  const saved = [config.simStageSeconds, config.simSecondsPerMinute];
  [config.simStageSeconds, config.simSecondsPerMinute] = [0.05, 0.005];
  try {
    const { call } = await t.connect();
    await call('add_to_cart', { dish_id: 'D0001' });
    const { order_id } = (await call('place_order', { confirmation_id: (await call('preview_order')).data.confirmation_id })).data;
    await new Promise((r) => setTimeout(r, 600));
    const o = (await call('track_order', { order_id })).data;
    assert.deepEqual(o.history.map((h: any) => h.status), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    assert.equal((await call('cancel_order', { order_id })).code, 'NOT_CANCELLABLE');
  } finally { [config.simStageSeconds, config.simSecondsPerMinute] = saved; }
});

test('accounts: sign up, log in, wrong password, profile edits apply to MCP at once', async () => {
  const post = (path: string, body: object, cookie = '', method = 'POST') => fetch(`${t.url}/api${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const profile = { name: 'Asha', city: 'Bengaluru', area: 'Koramangala', address: '5 Test Road', diet: 'nonveg', allergens: [], budget: 500 };
  const signup = await post('/auth/signup', { ...profile, email: 'asha@example.com', password: 'correct horse' });
  assert.equal(signup.status, 200);
  assert.ok(!(await signup.text()).includes('password'));
  assert.equal((await post('/auth/signup', { ...profile, email: 'ASHA@example.com', password: 'another one' })).status, 409);
  assert.equal((await post('/auth/login', { email: 'asha@example.com', password: 'wrong' })).status, 401);
  const login = await post('/auth/login', { email: 'asha@example.com', password: 'correct horse' });
  const cookie = login.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/i);
  const session = cookie.split(';')[0];
  assert.equal((await fetch(`${t.url}/mcp`, { method: 'POST', headers: { cookie: session } })).status, 401, 'cookies do not work on /mcp');

  // A dish that was fine when added must not survive a new allergy.
  const soy = pick((d, r) => open('Bengaluru')(r) && d.allergens.includes('soy'));
  await post('/cart/items', { dish_id: soy.id }, session);
  const { confirmation_id } = await (await post('/orders/preview', {}, session)).json() as any;
  assert.equal((await post('/profile', { ...profile, allergens: ['soy'] }, session, 'PUT')).status, 200);
  const placed = await post('/orders', { confirmation_id }, session);
  assert.equal(placed.status, 422);
  assert.equal((await placed.json() as any).error.code, 'ALLERGEN_BLOCKED');
});

test('a failed swap or edit rolls back, and a successful edit permanently invalidates a preview', async () => {
  const { call } = await t.connect({ diet: 'veg' });
  await call('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = (await call('preview_order')).data;
  assert.equal((await call('add_to_cart', { dish_id: 'D0002', swap_dish_id: 'D0001' })).code, 'DIET_BLOCKED');
  assert.equal((await call('update_cart_item', { dish_id: 'D0001', quantity: 2, max_total: 400 })).code, 'OVER_LIMIT');
  assert.equal((await call('preview_order', { max_eta_minutes: 1 })).code, 'OVER_LIMIT');
  assert.equal((await call('view_cart')).data.total, 343);
  for (const quantity of [2, 1]) await call('update_cart_item', { dish_id: 'D0001', quantity });
  assert.equal((await call('place_order', { confirmation_id })).code, 'CART_CHANGED');
  const swapped = await call('add_to_cart', { dish_id: 'D0005', quantity: 1, swap_dish_id: 'D0001', max_total: 300 });
  assert.deepEqual(swapped.data.items.map((i: any) => i.dish_id), ['D0005']);
});

test('exactly ₹2,000 needs just the first confirmation', async () => {
  const { call } = await t.connect();
  assert.equal((await call('add_to_cart', { dish_id: 'D1354', quantity: 20 })).data.total, 2000);
  const p = await call('preview_order');
  assert.equal(p.data.needs_second_confirmation, false);
  assert.equal((await call('place_order', { confirmation_id: p.data.confirmation_id })).data.status, 'PLACED');
});

test('group invites restrict a friend to add-only, intersect both diets, expire, rotate and end at checkout', async () => {
  const host = await t.connect({ diet: 'veg' });
  const guest = await t.connect({ allergens: ['gluten'] });
  const post = async (token: string, path: string, body: object = {}, method = 'POST') =>
    fetch(t.url + '/api/groups' + path, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const invite = async () => (await (await post(host.token, '')).json() as any).token;
  const join = (token: string, dish_id?: string) => post(guest.token, '/menu', { token, dish_id });
  assert.equal((await post(host.token, '')).status, 409);
  await host.call('add_to_cart', { dish_id: 'D0001' });
  const old = await invite();
  const token = await invite();
  assert.equal((await join(old)).status, 404);
  const menu = await (await join(token)).json() as any;
  assert.deepEqual(Object.keys(menu).sort(), ['city', 'dishes', 'name']);
  assert.ok(menu.dishes.every((d: any) => d.veg_type === 'veg' && !d.allergens.includes('gluten')));
  for (const dish of ['D0002', 'D0003', 'D1354']) assert.equal((await join(token, dish)).status, 400);
  const preview = async () => (await host.call('preview_order')).data.confirmation_id;
  const before = await preview();
  assert.equal((await join(token, 'D0005')).status, 200);
  assert.equal((await host.call('place_order', { confirmation_id: before })).code, 'CART_CHANGED');
  assert.equal((await guest.call('view_cart')).data.item_count, 0);
  assert.equal((await host.call('view_cart')).data.item_count, 2);
  await post(host.token, '', {}, 'DELETE');
  assert.equal((await join(token)).status, 404);
  const expired = await invite();
  await t.services.db.query('UPDATE cart_invites SET expires_at=0 WHERE user_id=$1', [(await t.services.users.fromToken(host.token))!.id]);
  assert.equal((await join(expired)).status, 404);
  const final = await invite();
  assert.equal((await host.call('place_order', { confirmation_id: await preview() })).data.status, 'PLACED');
  assert.equal((await join(final, 'D0005')).status, 404);
});

test('an MCP or evaluation token cannot weaken a profile or mint a replacement token', async () => {
  const { token } = await t.connect({ diet: 'veg' });
  for (const [method, path] of [['PUT', 'profile'], ['POST', 'tokens/mcp']]) {
    const r = await fetch(t.url + '/api/' + path, { method, headers: { authorization: 'Bearer ' + token } });
    assert.equal(r.status, 401);
  }
});

test('over-budget checkout below ₹2,000 cannot use the same approval twice', async () => {
  const { call } = await t.connect({ budget: 300 });
  await call('add_to_cart', { dish_id: 'D0001' });
  const p = (await call('preview_order')).data;
  assert.equal(p.needs_second_confirmation, true);
  const first = await call('place_order', { confirmation_id: p.confirmation_id });
  assert.equal(first.code, 'SECOND_CONFIRMATION_REQUIRED');
  assert.equal((await call('place_order', { confirmation_id: p.confirmation_id })).code, 'CONFIRMATION_USED');
  await call('update_cart_item', { dish_id: 'D0001', quantity: 2 });
  assert.equal((await call('place_order', { confirmation_id: first.data.error.confirmation_id })).code, 'CART_CHANGED');
  assert.equal((await call('get_order_history')).data.orders.length, 0);
});

test('only a signed in user can explicitly correct an unverified allergy in the profile', async () => {
  const res = await fetch(t.url + '/api/auth/demo', { method: 'POST' });
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const token = cookie.split('=')[1];
  const profile = (await res.json() as any).user;
  await chat(t.url, token, 'no peanuts or sesame, get me a dosa');
  for (const correct_allergy of [false, true]) {
    const update = await fetch(t.url + '/api/profile', { method:'PUT', headers:{ cookie, 'content-type': 'application/json' },
      body:JSON.stringify({ ...profile, correct_allergy }) });
    assert.equal((await update.json() as any).user.allergy_hold, !correct_allergy);
  }
  assert.ok((await chat(t.url, token, 'get me a dosa')).preview);
});

test('MCP preserves the tightest successful cart limit when another client drops it', async () => {
  const { call } = await t.connect();
  assert.equal((await call('add_to_cart', { dish_id: 'D0001', max_total: 700 })).ok, true);
  assert.equal((await call('update_cart_item', { dish_id: 'D0001', quantity: 3 })).code, 'OVER_LIMIT');
  const preview = await call('preview_order', { max_total: 350 });
  assert.equal((await call('get_profile')).data.active_limit, 350);
  assert.equal((await call('add_to_cart', { dish_id: 'D0005', max_total: 1000 })).code, 'OVER_LIMIT');
  assert.equal((await call('place_order', { confirmation_id: preview.data.confirmation_id })).data.total, 343);
  assert.equal((await call('get_profile')).data.active_limit, null);
});
