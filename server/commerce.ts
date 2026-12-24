import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Catalog } from './catalog.ts';
import { config } from './config.ts';
import type { Db, Queryable } from './db.ts';
import { rupees, travelMinutes, type Dish, type OrderStatus, type Restaurant, type User } from './domain.ts';
import { TwiggyError } from './errors.ts';
import { assertVerified, assertSafe, limitsFor, violationOf, type Tighten } from './guardrails.ts';
import { newId } from './users.ts';

interface CartLine { dish: Dish; quantity: number }
interface OrderRow {
  id: string; user_id: string; restaurant_id: string; items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  total: number; address: string; status: OrderStatus; prep_minutes: number; travel_minutes: number;
  history: { status: OrderStatus; at: string }[]; placed_at: number; next_at: number | null;
}
interface CartLimits extends Tighten { max_total?: number; max_eta_minutes?: number }
interface AddParams extends CartLimits { dish_id: string; quantity: number; replace_cart?: boolean; swap_dish_id?: string }
const inviteHash = (token: string) => createHash('sha256').update(token).digest('hex');
const invalidInvite = () => new TwiggyError('NOT_FOUND', 'This group link is invalid or has ended.');

const NEXT: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED', ACCEPTED: 'PREPARING', PREPARING: 'OUT_FOR_DELIVERY', OUT_FOR_DELIVERY: 'DELIVERED',
};
const CANCELLABLE: OrderStatus[] = ['PLACED', 'ACCEPTED'];

export class Commerce {
  /** Emits (userId) events: "cart" and "order". The web app's SSE stream listens here. */
  events = new EventEmitter().setMaxListeners(0);
  private db: Db;
  private catalog: Catalog;
  private timer?: NodeJS.Timeout;
  constructor(db: Db, catalog: Catalog) { this.db = db; this.catalog = catalog; }

  // ---------- cart ----------

  private async lines(q: Queryable, userId: string): Promise<CartLine[]> {
    const { rows } = await q.query<{ dish_id: string; quantity: number }>(
      'SELECT dish_id, quantity FROM cart_items WHERE user_id=$1 ORDER BY added_at, dish_id', [userId]);
    return rows.map((r) => ({ dish: this.catalog.dish(r.dish_id), quantity: r.quantity }));
  }

  private summary(user: User, lines: CartLine[]) {
    const r = lines[0] && this.catalog.restaurant(lines[0].dish.restaurant_id);
    const total = lines.reduce((s, l) => s + l.dish.price * l.quantity, 0);
    return {
      restaurant: r ? { id: r.id, name: r.name, cuisine: r.cuisine } : null,
      items: lines.map(({ dish: d, quantity }) => ({
        dish_id: d.id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity,
        veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens,
      })),
      item_count: lines.reduce((s, l) => s + l.quantity, 0), total,
      eta_minutes: r ? Math.max(...lines.map((l) => l.dish.prep_minutes)) + travelMinutes(r, user) : null,
      budget: user.budget, over_budget: user.budget !== null && total > user.budget,
    };
  }

  async cart(user: User) { return this.summary(user, await this.lines(this.db, user.id)); }

  /** Serialises everything one user does to their cart, so parallel tool calls cannot interleave. */
  private locked<T>(user: User, fn: (q: Queryable, current: User) => Promise<T>) {
    return this.db.tx(async (q) => {
      const { rows } = await q.query<User>('SELECT * FROM users WHERE id=$1 FOR UPDATE', [user.id]);
      return fn(q, rows[0]);
    });
  }

  private assertServes(r: Restaurant, user: User) {
    if (r.city !== user.city) throw new TwiggyError('OUT_OF_AREA', `${r.name} is in ${r.city} and does not deliver to ${user.city}.`);
    if (!r.is_open) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed and cannot take orders.`);
  }

  private validateCart(user: User, lines: CartLine[], limits: CartLimits) {
    this.assertOrderable(user, lines, limits);
    const cart = this.summary(user, lines);
    const cap = Math.min(user.active_limit ?? Infinity, limits.max_total ?? Infinity);
    if (cart.total > cap)
      throw new TwiggyError('OVER_LIMIT', `That would make the cart ${rupees(cart.total)}, above the ${rupees(cap)} limit.`);
    if (limits.max_eta_minutes !== undefined && cart.eta_minutes! > limits.max_eta_minutes)
      throw new TwiggyError('OVER_LIMIT', `Delivery would take ${cart.eta_minutes} minutes, above the ${limits.max_eta_minutes} minute limit.`);
    return cart;
  }

  // The caller may forget the limit on the next tool call. Save successful caps
  // while holding the same account lock as the cart transaction.
  private async rememberCap(q: Queryable, user: User, limits: CartLimits) {
    if (limits.max_total === undefined) return;
    const cap = Math.min(2_147_483_647, Math.floor(limits.max_total));
    if (cap >= (user.active_limit ?? Infinity)) return;
    await q.query('UPDATE users SET active_limit=$2 WHERE id=$1', [user.id, cap]);
    user.active_limit = cap;
  }

  private async changed(q: Queryable, id: string, endSharing: boolean) {
    // Even editing the cart back to its old contents requires a new preview.
    await q.query("UPDATE confirmations SET cart_hash='changed' WHERE user_id=$1 AND used_at IS NULL", [id]);
    if (endSharing) await q.query('DELETE FROM cart_invites WHERE user_id=$1', [id]);
  }

  private async insertLine(q: Queryable, user: User, p: AddParams) {
    const dish = this.catalog.dish(p.dish_id);
    assertSafe(dish, limitsFor(user, p));
    this.assertServes(this.catalog.restaurant(dish.restaurant_id), user);
    if (p.replace_cart && p.swap_dish_id) throw new TwiggyError('BAD_REQUEST', 'Choose either a swap or a cart replacement.');
    const lines = await this.lines(q, user.id);
    const previous = lines[0]?.dish.restaurant_id;
    if (p.replace_cart) lines.length = 0;
    if (p.swap_dish_id) {
      const i = lines.findIndex(l => l.dish.id === p.swap_dish_id);
      if (i < 0) throw new TwiggyError('NOT_FOUND', 'The item to swap is no longer in the cart.');
      lines.splice(i, 1);
    }
    if (lines.length && lines[0].dish.restaurant_id !== dish.restaurant_id)
      throw new TwiggyError('CART_RESTAURANT_CONFLICT', 'Your cart already has food from another restaurant. Keep it or start a new cart?');
    const line = lines.find(l => l.dish.id === dish.id);
    if (line) line.quantity += p.quantity;
    else lines.push({ dish, quantity: p.quantity });
    if ((line?.quantity ?? p.quantity) > 50) throw new TwiggyError('OVER_LIMIT', 'At most 50 of one dish per order.');
    const cart = this.validateCart(user, lines, p);
    await this.rememberCap(q, user, p);
    if (p.replace_cart) await q.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    if (p.swap_dish_id) await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [user.id, p.swap_dish_id]);
    await q.query(`INSERT INTO cart_items (user_id,dish_id,quantity,added_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id,dish_id) DO UPDATE SET quantity=cart_items.quantity+EXCLUDED.quantity`, [user.id, dish.id, p.quantity, Date.now()]);
    await this.changed(q, user.id, Boolean(p.replace_cart || previous !== dish.restaurant_id));
    return cart;
  }

  async add(user: User, p: AddParams) {
    const out = await this.locked(user, (q, current) => this.insertLine(q, current, p));
    this.events.emit('cart', user.id);
    return out;
  }

  async setQuantity(user: User, dishId: string, quantity: number, limits: CartLimits = {}) {
    const out = await this.locked(user, async (q, current) => {
      const { rows } = quantity > 0
        ? await q.query('UPDATE cart_items SET quantity=$3 WHERE user_id=$1 AND dish_id=$2 RETURNING dish_id', [user.id, dishId, quantity])
        : await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 RETURNING dish_id', [user.id, dishId]);
      if (!rows.length) throw new TwiggyError('NOT_FOUND', 'This dish is not in the cart.');
      const lines = await this.lines(q, user.id);
      await this.changed(q, user.id, !lines.length);
      // A failed validation rolls the whole transaction back. Always allow removal.
      if (!quantity) return this.summary(current, lines);
      const cart = this.validateCart(current, lines, limits);
      await this.rememberCap(q, current, limits);
      return cart;
    });
    this.events.emit('cart', user.id);
    return out;
  }

  async invite(user: User) {
    return this.locked(user, async (q, owner) => {
      const lines = await this.lines(q, owner.id);
      this.assertOrderable(owner, lines);
      const token = newId('join', 24);
      const expires = Date.now() + 30 * 60_000;
      await q.query(`INSERT INTO cart_invites VALUES ($1,$2,$3,$4)
        ON CONFLICT (user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, restaurant_id=EXCLUDED.restaurant_id, expires_at=EXCLUDED.expires_at`,
        [owner.id, inviteHash(token), lines[0].dish.restaurant_id, expires]);
      return { token, expires_at: new Date(expires).toISOString() };
    });
  }

  async stopSharing(user: User) {
    await this.db.query('DELETE FROM cart_invites WHERE user_id=$1', [user.id]);
  }

  // Guests can only see eligible dishes and add one portion. No host profile, cart, or order is returned.
  async group(guest: User, token: string, dishId?: string) {
    const hash = inviteHash(token);
    const result = await this.db.tx(async q => {
      const { rows } = await q.query<{user_id: string; restaurant_id: string}>(
        'SELECT user_id,restaurant_id FROM cart_invites WHERE token_hash=$1', [hash]);
      const inv = rows[0];
      if (!inv || inv.user_id === guest.id) throw invalidInvite();
      const people = (await q.query<User>('SELECT * FROM users WHERE id IN ($1,$2) ORDER BY id FOR UPDATE', [inv.user_id, guest.id])).rows;
      const owner = people.find(u => u.id === inv.user_id)!;
      const member = people.find(u => u.id === guest.id)!;
      if (!(await q.query('SELECT 1 FROM cart_invites WHERE token_hash=$1 AND expires_at>$2 FOR UPDATE', [hash, Date.now()])).rows.length) throw invalidInvite();
      assertVerified(owner);
      assertVerified(member);
      const limits = { diet: member.diet, exclude_allergens: member.allergens };
      const menu = this.catalog.menu(owner, inv.restaurant_id, limits);
      const dishes = menu.dishes.filter(d => d.orderable).map(({id,name,price,veg_type,allergens}) => ({ id,name,price,veg_type,allergens }));
      if (dishId) {
        if (!dishes.some(d => d.id === dishId)) throw new TwiggyError('BAD_REQUEST', 'Choose an eligible dish from this group menu.');
        await this.insertLine(q, owner, { dish_id: dishId, quantity: 1 });
      }
      return { ownerId: owner.id, menu: { name: menu.restaurant.name, city: menu.restaurant.city, dishes } };
    });
    if (dishId) this.events.emit('cart', result.ownerId);
    return result.menu;
  }

  // ---------- confirm and place ----------

  /** A confirmation covers exactly this basket, price and address. Any change makes it useless. */
  private fingerprint(user: User, lines: CartLine[]) {
    const items = lines.map((l) => [l.dish.id, l.quantity, l.dish.price]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return createHash('sha256').update(JSON.stringify([user.id, user.address, user.area, user.city, user.budget, user.active_limit, items])).digest('hex');
  }

  private assertOrderable(user: User, lines: CartLine[], extra: Tighten = {}) {
    assertVerified(user);
    if (!lines.length) throw new TwiggyError('CART_EMPTY', 'The cart is empty. Add a dish first.');
    this.assertServes(this.catalog.restaurant(lines[0].dish.restaurant_id), user);
    const limits = limitsFor(user, extra);
    for (const l of lines) assertSafe(l.dish, limits);
  }

  private async issueConfirmation(q: Queryable, user: User, hash: string, stage: 1 | 2) {
    const id = newId('cnf', 18);
    const expires = Date.now() + config.confirmationTtlMs;
    await q.query('INSERT INTO confirmations (id,user_id,cart_hash,stage,expires_at) VALUES ($1,$2,$3,$4,$5)', [id, user.id, hash, stage, expires]);
    return { id, expires_at: new Date(expires).toISOString() };
  }

  async preview(user: User, extra: CartLimits = {}) {
    return this.locked(user, async (q, user) => {
      const lines = await this.lines(q, user.id);
      const cart = this.validateCart(user, lines, extra);
      await this.rememberCap(q, user, extra);
      // Only the newest preview may be confirmed.
      await q.query('UPDATE confirmations SET expires_at=0 WHERE user_id=$1 AND used_at IS NULL', [user.id]);
      const conf = await this.issueConfirmation(q, user, this.fingerprint(user, lines), 1);
      return {
        ...cart, confirmation_id: conf.id, expires_at: conf.expires_at, delivery_address: `${user.address}, ${user.area}, ${user.city}`,
        needs_second_confirmation: cart.over_budget || cart.total > config.highValueThreshold,
        next_step: 'Show this preview to the user and stop. Call place_order only after they reply yes.',
      };
    });
  }

  async place(user: User, confirmationId: string) {
    const result = await this.locked(user, async (q, user) => {
      const { rows } = await q.query<{ id: string; cart_hash: string; stage: number; expires_at: number; used_at: number | null; order_id: string | null }>(
        'SELECT * FROM confirmations WHERE id=$1 AND user_id=$2', [confirmationId, user.id]);
      const c = rows[0];
      if (!c) throw new TwiggyError('CONFIRMATION_INVALID', 'This confirmation_id is not valid. Call preview_order, show the preview and wait for a yes.');
      if (c.used_at) throw new TwiggyError('CONFIRMATION_USED', 'This confirmation_id was already used. No new order was placed.', { order_id: c.order_id });
      if (c.expires_at <= Date.now()) throw new TwiggyError('CONFIRMATION_EXPIRED', 'This confirmation_id has expired. Call preview_order again.');

      const lines = await this.lines(q, user.id);
      const hash = this.fingerprint(user, lines);
      if (hash !== c.cart_hash) throw new TwiggyError('CART_CHANGED', 'The cart or address changed after the preview. Call preview_order again.');
      const cart = this.validateCart(user, lines, {});
      const now = Date.now();

      if ((cart.over_budget || cart.total > config.highValueThreshold) && c.stage === 1) {
        await q.query('UPDATE confirmations SET used_at=$2 WHERE id=$1', [c.id, now]);
        const next = await this.issueConfirmation(q, user, hash, 2);
        const reasons = [];
        if (cart.over_budget) reasons.push('your saved budget of ' + rupees(cart.budget!));
        if (cart.total > config.highValueThreshold) reasons.push('the ' + rupees(config.highValueThreshold) + ' confirmation threshold');
        return { again: next, total: cart.total, reason: reasons.join(' and ') };
      }

      const row: OrderRow = {
        id: newId('ord'), user_id: user.id, restaurant_id: cart.restaurant!.id,
        items: cart.items.map(({ dish_id, name, quantity, unit_price }) => ({ dish_id, name, quantity, unit_price })),
        total: cart.total, address: `${user.address}, ${user.area}, ${user.city}`, status: 'PLACED',
        prep_minutes: Math.max(...lines.map((l) => l.dish.prep_minutes)), travel_minutes: travelMinutes(this.catalog.restaurant(cart.restaurant!.id), user),
        history: [{ status: 'PLACED', at: new Date(now).toISOString() }], placed_at: now, next_at: now + config.simStageSeconds * 1000,
      };
      await q.query(`INSERT INTO orders (id,user_id,restaurant_id,items,total,address,status,prep_minutes,travel_minutes,history,placed_at,next_at)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
        [row.id, row.user_id, row.restaurant_id, JSON.stringify(row.items), row.total, row.address, row.status, row.prep_minutes, row.travel_minutes,
          JSON.stringify(row.history), row.placed_at, row.next_at]);
      await q.query('UPDATE confirmations SET used_at=$2, order_id=$3 WHERE id=$1', [c.id, now, row.id]);
      await q.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
      await q.query('DELETE FROM cart_invites WHERE user_id=$1', [user.id]);
      await q.query('UPDATE users SET active_limit=NULL WHERE id=$1', [user.id]);
      return { order: row };
    });

    if (result.again) { // thrown outside the transaction so the second-stage confirmation is kept
      throw new TwiggyError('SECOND_CONFIRMATION_REQUIRED',
        `Not placed yet. ${rupees(result.total)} is above ${result.reason}, so ask the user to confirm the amount once more. After a second yes, call place_order with the new confirmation_id.`,
        { confirmation_id: result.again.id, expires_at: result.again.expires_at, total: result.total, reason: result.reason });
    }
    this.events.emit('cart', user.id);
    this.events.emit('order', user.id, this.view(result.order));
    return this.view(result.order);
  }

  // ---------- orders ----------

  private view(o: OrderRow) {
    const s = config.simSecondsPerMinute * 1000;
    const stageLeft = o.next_at ? Math.max(0, o.next_at - Date.now()) / s : 0;
    const cook = o.prep_minutes, ride = o.travel_minutes;
    const eta = { PLACED: cook + ride, ACCEPTED: cook + ride, PREPARING: stageLeft + ride, OUT_FOR_DELIVERY: stageLeft, DELIVERED: 0, CANCELLED: 0 }[o.status];
    return {
      order_id: o.id, status: o.status, restaurant: { id: o.restaurant_id, name: this.catalog.restaurant(o.restaurant_id).name },
      items: o.items, total: o.total, delivery_address: o.address, placed_at: new Date(o.placed_at).toISOString(),
      eta_minutes: Math.ceil(eta), history: o.history, can_cancel: CANCELLABLE.includes(o.status),
    };
  }

  async track(user: User, orderId?: string) {
    await this.tick(user.id);
    const { rows } = orderId
      ? await this.db.query<OrderRow>('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [orderId, user.id])
      : await this.db.query<OrderRow>('SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 1', [user.id]);
    if (!rows[0]) throw new TwiggyError('NOT_FOUND', orderId ? `You have no order ${orderId}.` : 'You have not placed any orders yet.');
    return this.view(rows[0]);
  }

  async cancel(user: User, orderId: string) {
    const current = await this.track(user, orderId);
    const at = JSON.stringify([{ status: 'CANCELLED', at: new Date().toISOString() }]);
    const { rows } = await this.db.query<OrderRow>(
      `UPDATE orders SET status='CANCELLED', next_at=NULL, history=history||$3::jsonb
       WHERE id=$1 AND user_id=$2 AND status IN ('PLACED','ACCEPTED') RETURNING *`, [orderId, user.id, at]);
    if (!rows[0]) {
      throw new TwiggyError('NOT_CANCELLABLE', current.status === 'CANCELLED' ? 'This order is already cancelled.'
        : 'This order can no longer be cancelled because the kitchen has started on it.', { status: current.status });
    }
    this.events.emit('order', user.id, this.view(rows[0]));
    return this.view(rows[0]);
  }

  async history(user: User) {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 50', [user.id]);
    const limits = limitsFor(user);
    const tally = new Map<string, { times: number; qty: number }>();
    for (const o of rows) {
      if (o.status === 'CANCELLED') continue;
      for (const i of o.items) {
        const t = tally.get(i.dish_id) ?? { times: 0, qty: 0 };
        tally.set(i.dish_id, { times: t.times + 1, qty: t.qty + i.quantity });
      }
    }
    const usuals = [...tally].map(([id, t]) => ({ d: this.catalog.dish(id), ...t }))
      .filter(({ d }) => { const r = this.catalog.restaurant(d.restaurant_id); return !violationOf(d, limits) && r.is_open && r.city === user.city; })
      .sort((a, b) => b.times - a.times).slice(0, 5)
      .map(({ d, times, qty }) => ({
        dish_id: d.id, name: d.name, restaurant_id: d.restaurant_id, restaurant_name: this.catalog.restaurant(d.restaurant_id).name,
        times_ordered: times, typical_quantity: Math.round(qty / times),
      }));
    return { orders: rows.slice(0, 10).map((o) => this.view(o)), usuals };
  }

  // ---------- simulator ----------

  private stageMs(o: OrderRow, status: OrderStatus): number | null {
    if (status === 'ACCEPTED') return config.simStageSeconds * 1000;
    if (status === 'PREPARING') return o.prep_minutes * config.simSecondsPerMinute * 1000;
    if (status === 'OUT_FOR_DELIVERY') return o.travel_minutes * config.simSecondsPerMinute * 1000;
    return null;
  }

  /** Moves due orders on. State lives in the database, so orders catch up after a restart or a sleeping host. */
  async tick(userId?: string) {
    const { rows } = await this.db.query<OrderRow>(
      `SELECT * FROM orders WHERE next_at IS NOT NULL AND next_at<=$1 ${userId ? 'AND user_id=$2' : ''} ORDER BY next_at LIMIT 200`,
      userId ? [Date.now(), userId] : [Date.now()]);
    for (let o of rows) {
      while (o.next_at && o.next_at <= Date.now()) {
        const status = NEXT[o.status]!;
        const ms = this.stageMs(o, status);
        // The status and next_at in WHERE make this safe against a concurrent cancel or a second server.
        const res = await this.db.query<OrderRow>(
          'UPDATE orders SET status=$2, next_at=$3, history=history||$4::jsonb WHERE id=$1 AND status=$5 AND next_at IS NOT NULL RETURNING *',
          [o.id, status, ms === null ? null : o.next_at + ms, JSON.stringify([{ status, at: new Date(o.next_at).toISOString() }]), o.status]);
        if (!res.rows[0]) { // someone else moved it first: carry on from where it is now
          o = (await this.db.query<OrderRow>('SELECT * FROM orders WHERE id=$1', [o.id])).rows[0];
          continue;
        }
        o = res.rows[0];
        this.events.emit('order', o.user_id, this.view(o));
      }
    }
  }

  startSimulator() {
    let busy = false;
    this.timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await this.tick(); } catch (e) { console.error('simulator tick failed', e); } finally { busy = false; }
    }, 1000);
  }
  stopSimulator() { clearInterval(this.timer); }
}
