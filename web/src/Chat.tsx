import { useEffect, useRef, useState } from 'react';
import { rupees, streamChat, words, type ChatEvent, type Meta, type Order, type Preview, type User } from './api.ts';
import { VegMark } from './Cart.tsx';

interface Tool { id: string; name: string; args: Record<string, unknown>; ok?: boolean; ms?: number; summary?: string }
type Item =
  | { kind: 'user'; text: string }
  | { kind: 'genie'; text: string; tools: Tool[]; preview?: Preview; error?: string; live: boolean }
  | { kind: 'status'; text: string };

const DOING: Record<string, string> = {
  search_restaurants: 'Searching dishes', get_menu: 'Reading the menu', add_to_cart: 'Adding to cart', update_cart_item: 'Updating the cart', view_cart: 'Checking the cart',
  preview_order: 'Preparing the preview', place_order: 'Placing the order', track_order: 'Checking the order', cancel_order: 'Cancelling the order',
  get_order_history: 'Looking at past orders', get_profile: 'Reading your profile',
};
const NEWS: Record<string, string> = {
  ACCEPTED: 'accepted your order.', PREPARING: 'started cooking.', OUT_FOR_DELIVERY: 'has sent your order out for delivery.', DELIVERED: 'order has been delivered. Enjoy!', CANCELLED: 'order is cancelled.',
};

function ideas() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit' }).format(new Date()));
  if (h < 11) return ['A light South Indian breakfast', 'Idli sambar under ₹350', 'My usual, please'];
  if (h < 16) return ['Spicy lunch under ₹300 in 30 minutes', 'A light South Indian lunch', 'My usual, please'];
  if (h < 19) return ['Something spicy under ₹250', 'Pani puri for two', 'My usual, please'];
  return ['Dosa for two', 'A mild dinner under ₹350', 'My usual, please'];
}

function Rich({ text }: { text: string }) {
  return <>{text.trim().split(/\n{2,}/).map((p, i) => <p key={i}>{p.split(/\*\*(.+?)\*\*/g).map((s, j) => (j % 2 ? <b key={j}>{s}</b> : s))}</p>)}</>;
}

function Trace({ tools }: { tools: Tool[] }) {
  if (!tools.length) return null;
  return (
    <ul className="trace" aria-label="What Genie did">
      {tools.map((t) => (
        <li key={t.id} className={t.ok === undefined ? 'running' : t.ok ? 'ok' : 'refused'}>
          <details>
            <summary><b>{DOING[t.name] ?? t.name}</b><span>{t.summary ?? '…'}</span></summary>
            <code>{t.name}({Object.keys(t.args).length ? JSON.stringify(t.args) : ''}){t.ms !== undefined && ` in ${t.ms} ms`}</code>
          </details>
        </li>
      ))}
    </ul>
  );
}

function PreviewCard({ p }: { p: Preview }) {
  return (
    <section className="preview" aria-label="Order preview">
      <h3>{p.restaurant!.name}</h3>
      <ul>{p.items.map((i) => <li key={i.dish_id}><VegMark type={i.veg_type} /><span>{i.quantity} × {i.name}</span><b>{rupees(i.line_total)}</b></li>)}</ul>
      <dl>
        <div><dt>Total</dt><dd>{rupees(p.total)}</dd></div>
        <div><dt>Arrives in</dt><dd>{p.eta_minutes} min</dd></div>
        <div><dt>Deliver to</dt><dd>{p.delivery_address}</dd></div>
      </dl>
      {p.over_budget && <p className="hint">Above your usual {rupees(p.budget!)}.</p>}
      {p.needs_second_confirmation && <p className="hint">This total needs a second approval before checkout.</p>}
    </section>
  );
}

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function Chat({ user, meta, order, request }: { user: User; meta: Meta; order?: Order; request?: { text: string; n: number } }) {
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const [listening, setListening] = useState(false);
  const conversation = useRef<string>(undefined);
  const seen = useRef(new Set<string>());
  const end = useRef<HTMLDivElement>(null);
  const recogniser = useRef<any>(null);

  const patch = (fn: (g: Extract<Item, { kind: 'genie' }>) => Partial<Extract<Item, { kind: 'genie' }>>) =>
    setItems((all) => {
      const at = all.findLastIndex((i) => i.kind === 'genie');
      return all.map((i, n) => (n === at && i.kind === 'genie' ? { ...i, ...fn(i) } : i));
    });

  const send = async (raw: string, spoken = false) => {
    const text = raw.trim();
    if (!text || busy) return;
    setBusy(true); setAwaiting(false); setDraft('');
    setItems((all) => [...all, { kind: 'user', text }, { kind: 'genie', text: '', tools: [], live: true }]);
    let reply = '';
    const on = (e: ChatEvent) => {
      if (e.type === 'conversation') conversation.current = e.id;
      if (e.type === 'text') { reply += e.delta; patch((g) => ({ text: g.text + e.delta })); }
      if (e.type === 'tool_start') patch((g) => ({ tools: [...g.tools, { id: e.id, name: e.name, args: e.args }] }));
      if (e.type === 'tool_end') patch((g) => ({ tools: g.tools.map((t) => (t.id === e.id ? { ...t, ...e } : t)) }));
      if (e.type === 'preview') patch(() => ({ preview: e.preview }));
      if (e.type === 'done') setAwaiting(e.awaiting_yes);
      if (e.type === 'error') patch(() => ({ error: e.message }));
    };
    try { await streamChat(text, conversation.current, on); } catch (e) { patch(() => ({ error: (e as Error).message })); }
    patch(() => ({ live: false }));
    setBusy(false);
    if (spoken && reply && 'speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(reply.replace(/₹\s*([\d,]+)/g, '$1 rupees').replaceAll('*', ''));
      u.lang = 'en-IN';
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    }
  };

  const sent = useRef(0);
  useEffect(() => {
    if (request && !busy && request.n !== sent.current) {
      sent.current = request.n;
      send(request.text);
    }
  }, [request?.n, busy]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [items]);
  useEffect(() => {
    if (!order || !NEWS[order.status]) return;
    const key = order.order_id + order.status;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    setItems((all) => [...all, { kind: 'status', text: `${order.restaurant.name} ${NEWS[order.status]}` }]);
  }, [order]);

  const listen = () => {
    if (listening) { recogniser.current?.stop(); return; }
    const r = new Recognition();
    recogniser.current = r;
    r.lang = 'en-IN'; r.interimResults = true;
    let heard = '';
    r.onresult = (e: any) => { heard = [...e.results].map((x: any) => x[0].transcript).join(''); setDraft(heard); };
    r.onend = () => { setListening(false); if (heard) send(heard, true); };
    r.onerror = () => setListening(false);
    r.start(); setListening(true);
  };

  return (
    <main className="chat">
      <div className="scroll">
        {items.every((i) => i.kind === 'status') && (
          <div className="hello">
            <p className="eyebrow">{user.city} · {user.budget ? rupees(user.budget) + ' usual budget' : 'Delivery included'}</p>
            <h1>{user.name === 'Guest' ? 'What are you hungry for?' : 'Hi ' + user.name.split(' ')[0] + ', what are you hungry for?'}</h1>
            <p>Name a dish, a mood, a budget or a deadline. English and Hinglish both work.</p>
            <button className="try-me" onClick={() => send('Something spicy under ₹300 in 30 minutes, no peanuts')}>
              <span>Something spicy under ₹300 in 30 minutes, no peanuts</span><b aria-hidden="true"><svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 16 16 4M5 4h11v11"/></svg></b>
            </button>
            <div className="ideas">{ideas().map((i) => <button key={i} onClick={() => send(i)}>{i}</button>)}</div>
            <p className="hint">{meta.llm ? 'Dish assistant · ' + meta.model : 'Offline mode · Try a simple request, then edit your cart in chat.'}</p>
          </div>
        )}
        <div role="log" aria-live="polite">
          {items.map((i, n) => i.kind === 'user' ? <div key={n} className="msg me">{i.text}</div>
            : i.kind === 'status' ? <p key={n} className="news">{i.text}</p>
              : (
                <div key={n} className="msg genie">
                  <Trace tools={i.tools} />
                  {i.preview && <PreviewCard p={i.preview} />}
                  {i.text ? <Rich text={i.text} /> : i.live && !i.tools.length && <p className="thinking" role="status">Thinking…</p>}
                  {i.error && <p className="error" role="alert">{i.error}</p>}
                </div>
              ))}
        </div>
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
        {awaiting && !busy && (
          <div className="ideas"><button type="button" className="yes" onClick={() => send('Yes, place the order')}>Yes, place the order</button><button type="button" onClick={() => send('No')}>Not yet</button></div>
        )}
        <div className="field">
          <input aria-label="Message Genie" placeholder={listening ? 'Listening…' : 'Ask Genie for food…'} maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} />
          {Recognition && <button type="button" className={listening ? 'mic on' : 'mic'} onClick={listen} disabled={busy} aria-pressed={listening} aria-label="Speak your order">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg></button>}
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </div>
      </form>
    </main>
  );
}
