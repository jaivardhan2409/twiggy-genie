import { useCallback, useEffect, useState } from 'react';
import { api, DIET_LABEL, words, type Cart, type Meta, type Order, type User } from './api.ts';
import { Auth, ConnectDialog, ProfileDialog } from './Account.tsx';
import { CartPanel, OrderTracker } from './Cart.tsx';
import { GroupMenu } from './Group.tsx';
import { Chat } from './Chat.tsx';

export function Mark() {
  return <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 28V13m0 6c-6 0-9-4-9-10 6 0 9 4 9 10Zm0-5c0-5 3-9 9-9 0 6-3 9-9 9Z" /></svg>;
}

export function App() {
  const [meta, setMeta] = useState<Meta>();
  const [user, setUser] = useState<User | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<Meta>('/meta').then(setMeta).catch(() => setFailed(true));
    api<{ user: User }>('/profile').then((r) => setUser(r.user)).catch(() => setUser(null));
  }, []);
  if (failed) return <p className="boot">Twiggy is not reachable right now. Reload the page to try again.</p>;
  if (!meta || user === undefined) return <p className="boot" role="status">Opening Twiggy…</p>;
  if (!user) return <Auth meta={meta} onUser={setUser} />;
  const join = new URLSearchParams(location.hash.slice(1)).get('join');
  if (join) return <GroupMenu token={join} />;
  return <Home key={user.id} meta={meta} user={user} onUser={setUser} />;
}

function Home({ meta, user, onUser }: { meta: Meta; user: User; onUser: (u: User | null) => void }) {
  const [cart, setCart] = useState<Cart>();
  const [order, setOrder] = useState<Order>();
  const [dialog, setDialog] = useState<'profile' | 'connect'>();
  const [cartOpen, setCartOpen] = useState(false);
  const [request, setRequest] = useState<{ text: string; n: number }>();
  const ask = useCallback((text: string) => { setCartOpen(false); setRequest((r) => ({ text, n: (r?.n ?? 0) + 1 })); }, []);

  useEffect(() => {
    api<{ orders: Order[] }>('/orders').then(({ orders }) => {
      if (orders[0] && !['DELIVERED', 'CANCELLED'].includes(orders[0].status)) setOrder((o) => o ?? orders[0]);
    }).catch(() => {});
    const live = new EventSource('/api/events');
    live.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'cart') setCart(e.cart);
      if (e.type === 'order') setOrder(e.order);
    };
    return () => live.close();
  }, []);

  const logout = async () => { await api('/auth/logout', 'POST').catch(() => {}); onUser(null); };

  return (
    <div className="shell">
      <header className="top">
        <a className="brand" href="/"><Mark />Twiggy <span>Genie</span></a>
        <button className="where" onClick={() => setDialog('profile')}>
          <b>{user.area}, {user.city}</b>
          <span>{DIET_LABEL[user.diet]}{user.allergens.length ? `, no ${user.allergens.map(words).join(', ')}` : ''}</span>
        </button>
        <nav>
          <button className="quiet" onClick={() => setDialog('connect')}>Connect<span className="wide"> assistant</span></button>
          <button className="quiet" onClick={logout}>Log out</button>
        </nav>
      </header>
      <Chat user={user} meta={meta} order={order} request={request} />
      <aside className={cartOpen ? 'side open' : 'side'} aria-label="Cart and order">
        <button className="peek" onClick={() => setCartOpen(!cartOpen)} aria-expanded={cartOpen}>
          {cartOpen ? 'Back to chat' : cart?.item_count ? `Cart: ${cart.item_count} ${cart.item_count === 1 ? 'item' : 'items'}, ₹${cart.total}` : order ? `Order ${words(order.status.toLowerCase())}` : 'Cart is empty'}
        </button>
        <div className="side-body">
          {order && <OrderTracker order={order} onDismiss={() => setOrder(undefined)} onCancel={() => ask('Cancel my order')} />}
          <CartPanel cart={cart} onCart={setCart} onReview={() => ask('Show me the order preview')} />
        </div>
      </aside>
      {dialog === 'profile' && <ProfileDialog meta={meta} user={user} onClose={() => setDialog(undefined)} onSaved={(u) => { onUser(u); setDialog(undefined); api<Cart>('/cart').then(setCart).catch(() => {}); }} />}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(undefined)} />}
    </div>
  );
}
