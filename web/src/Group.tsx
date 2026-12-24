import { useEffect, useState } from 'react';
import { api, rupees, words, type CartItem } from './api.ts';
import { VegMark } from './Cart.tsx';
import { Mark } from './App.tsx';

export function GroupLink() {
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: 'new' | 'copy' | 'stop') {
    setBusy(true);
    setNote('');
    try {
      if (action === 'new') {
        const { token } = await api<{ token: string }>('/groups', 'POST');
        setLink(location.origin + '/#join=' + token);
      } else if (action === 'copy') {
        await navigator.clipboard.writeText(link);
        setNote('Link copied.');
      } else {
        await api('/groups', 'DELETE');
        setLink('');
        setNote('Sharing stopped.');
      }
    } catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="share">
    <summary>Invite friends to this order</summary>
    <p className="hint">Signed-in friends can add food from this restaurant for 30 minutes. Only you can check out. A new link replaces the previous one.</p>
    {link && <input readOnly aria-label="Group link" value={link} onFocus={e => e.target.select()} />}
    <button className="quiet" disabled={busy} onClick={() => run(link ? 'copy' : 'new')}>{link ? 'Copy link' : 'Create link'}</button>
    <button className="quiet" disabled={busy} onClick={() => run('stop')}>Stop sharing</button>
    <p role="status">{note}</p>
  </details>;
}

interface Menu {
  name: string; city: string;
  dishes: {id: string; name: string; price: number; veg_type: CartItem['veg_type']; allergens: string[]}[];
}

export function GroupMenu({ token }: { token: string }) {
  const [menu, setMenu] = useState<Menu>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [added, setAdded] = useState<Record<string,number>>({});
  async function load(dish?: Menu['dishes'][number]) {
    setBusy(true);
    try {
      setMenu(await api<Menu>('/groups/menu', 'POST', { token, dish_id: dish?.id }));
      if (dish) {
        setAdded(count => ({ ...count, [dish.id]: (count[dish.id] ?? 0) + 1 }));
        setNote('Added ' + dish.name + ' to the shared cart.');
      }
    } catch (e) { setNote((e as Error).message); setMenu(undefined); }
    finally { setBusy(false); }
  }
  useEffect(() => { load(); }, [token]);
  return <main className="group">
    <a className="brand" href="/"><Mark />Twiggy <span>Genie</span></a>
    <p className="eyebrow">Group order</p>
    <h1>{menu?.name ?? 'Join a group order'}</h1>
    {menu && <p>Delivery in {menu.city}. These dishes fit both saved profiles. Your host reviews the cart and places the order.</p>}
    <p className="group-status" role="status">{busy ? 'Updating…' : note || (menu && !menu.dishes.length ? 'No dishes fit both profiles.' : '')}</p>
    {menu?.dishes.map(d => <div className="group-line" key={d.id}>
      <VegMark type={d.veg_type} />
      <div>{d.name}<p className="hint">{d.allergens.length ? 'Contains ' + d.allergens.map(words).join(', ') : 'No listed allergens'}</p></div>
      <b>{rupees(d.price)}</b>
      <button disabled={busy} className="primary" onClick={() => load(d)}>Add{added[d.id] ? ' (' + added[d.id] + ')' : ''}</button>
    </div>)}
    <a href="/">Back to my cart</a>
  </main>;
}
