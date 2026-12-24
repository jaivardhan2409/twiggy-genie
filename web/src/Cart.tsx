import { GroupLink } from './Group.tsx';
import { useState } from 'react';
import { api, rupees, words, type Cart, type CartItem, type Order } from './api.ts';

const VEG_LABEL = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };
/** The mark printed on every food pack in India. */
export function VegMark({ type }: { type: CartItem['veg_type'] }) {
  return (
    <svg className={`veg ${type}`} viewBox="0 0 16 16" role="img" aria-label={VEG_LABEL[type]}>
      <rect x="1" y="1" width="14" height="14" rx="2" />{type === 'nonveg' ? <path d="M8 4l4 7H4z" /> : <circle cx="8" cy="8" r="3.6" />}
    </svg>
  );
}

export function CartPanel({ cart, onCart, onReview }: { cart?: Cart; onCart: (c: Cart) => void; onReview: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = async (i: CartItem, quantity: number) => {
    setBusy(true); setError('');
    try { onCart(await api<Cart>(`/cart/items/${i.dish_id}`, 'PUT', { quantity })); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="bill" aria-live="polite">
      <h2>Your cart</h2>
      {!cart?.items.length ? <p className="hint">Nothing here yet. Dishes that Genie adds show up as you chat.</p> : (
        <>
          <p className="from">{cart.restaurant!.name}<span>{cart.restaurant!.cuisine}</span></p>
          <ul>
            {cart.items.map((i) => (
              <li key={i.dish_id}>
                <VegMark type={i.veg_type} />
                <span className="dish">{i.name}</span>
                <b>{rupees(i.line_total)}</b>
                <span className="qty">
                  <button disabled={busy} onClick={() => set(i, i.quantity - 1)} aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One less ${i.name}`}>−</button>
                  <span>{i.quantity}</span>
                  <button disabled={busy || i.quantity >= 50} onClick={() => set(i, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
                </span>
              </li>
            ))}
          </ul>
          <p className="total"><span>Total, delivery included</span><b>{rupees(cart.total)}</b></p>
          <p className="hint">Arrives about {cart.eta_minutes} minutes after you order.{cart.over_budget && ` This is above your usual ${rupees(cart.budget!)}.`}</p>
          <button className="primary" onClick={onReview}>Review order</button>
          <GroupLink key={cart.restaurant!.id} />
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

const STOPS = [['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Cooking'], ['OUT_FOR_DELIVERY', 'On the way'], ['DELIVERED', 'Delivered']];
export function OrderTracker({ order, onDismiss, onCancel }: { order: Order; onDismiss: () => void; onCancel: () => void }) {
  const at = STOPS.findIndex(([s]) => s === order.status);
  const over = order.status === 'DELIVERED' || order.status === 'CANCELLED';
  return (
    <section className="track" aria-live="polite">
      <h2>{order.status === 'CANCELLED' ? 'Order cancelled' : order.status === 'DELIVERED' ? 'Enjoy your meal' : `About ${order.eta_minutes} min to go`}</h2>
      <p>{order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')} from {order.restaurant.name}</p>
      {order.status !== 'CANCELLED' && (
        <ol>{STOPS.map(([s, label], i) => <li key={s} className={i < at || order.status === 'DELIVERED' ? 'past' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>{label}</li>)}</ol>
      )}
      {over ? <button className="quiet" onClick={onDismiss}>Hide</button> : order.can_cancel && <button className="quiet" onClick={onCancel}>Cancel order</button>}
      <span className="sr">{words(order.status.toLowerCase())}</span>
    </section>
  );
}
