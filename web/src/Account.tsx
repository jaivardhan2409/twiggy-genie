import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, DIET_LABEL, words, type Meta, type Profile, type User } from './api.ts';
import { Mark } from './App.tsx';

const EMPTY: Profile = { name: '', city: 'Bengaluru', area: 'MG Road', address: '', diet: 'veg', allergens: [], budget: 500 };

function ProfileFields({ meta, value: p, onChange }: { meta: Meta; value: Profile; onChange: (p: Profile) => void }) {
  const set = (patch: Partial<Profile>) => onChange({ ...p, ...patch });
  return (
    <>
      <label>Name<input required maxLength={80} autoComplete="name" value={p.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <div className="pair">
        <label>City<select value={p.city} onChange={(e) => set({ city: e.target.value, area: meta.cities[e.target.value][0] })}>{Object.keys(meta.cities).map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Area<select value={p.area} onChange={(e) => set({ area: e.target.value })}>{meta.cities[p.city].map((a) => <option key={a}>{a}</option>)}</select></label>
      </div>
      <label>Flat, building and street<input required minLength={3} maxLength={200} autoComplete="street-address" value={p.address} onChange={(e) => set({ address: e.target.value })} /></label>
      <fieldset><legend>I eat</legend><div className="chips">
        {meta.diets.map((d) => <label key={d}><input type="radio" name="diet" checked={p.diet === d} onChange={() => set({ diet: d })} /><span>{DIET_LABEL[d]}</span></label>)}
      </div></fieldset>
      <fieldset><legend>Never give me anything with</legend><div className="chips">
        {meta.allergens.map((a) => <label key={a}><input type="checkbox" checked={p.allergens.includes(a)} onChange={(e) => set({ allergens: e.target.checked ? [...p.allergens, a] : p.allergens.filter((x) => x !== a) })} /><span>{words(a)}</span></label>)}
      </div></fieldset>
      <label>Usual budget per order, in rupees<input type="number" min={1} max={100000} inputMode="numeric" value={p.budget ?? ''} onChange={(e) => set({ budget: e.target.value ? Number(e.target.value) : null })} /></label>
    </>
  );
}

function useSubmit(run: () => Promise<void>) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault(); setBusy(true); setError('');
    try { await run(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return { submit, busy, error: error && <p className="error" role="alert">{error}</p> };
}

export function Auth({ meta, onUser }: { meta: Meta; onUser: (u: User) => void }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [profile, setProfile] = useState(EMPTY);
  const { submit, busy, error } = useSubmit(async () => {
    if (mode === 'signup' && step === 1) { setStep(2); return; }
    onUser((await api<{ user: User }>(`/auth/${mode}`, 'POST', mode === 'signup' ? { ...profile, email, password } : { email, password })).user);
  });
  const demo = useSubmit(async () => onUser((await api<{ user: User }>('/auth/demo', 'POST')).user));
  return (
    <main className="auth">
      <section className="pitch">
        <p className="brand"><Mark />Twiggy <span>Genie</span></p>
        <div className="feast">
          <svg viewBox="0 0 420 208" aria-hidden="true" fill="none">
            <ellipse cx="207" cy="181" rx="152" ry="14" fill="#092f2c"/>
            <path d="M207 48q-16-11 0-24t0-21M183 52q-15-10-2-21m51 17q-9-8 1-18" stroke="#a8d6bd" strokeWidth="5" strokeLinecap="round"/>
            <g transform="rotate(-12 210 110)">
              <rect x="111" y="72" width="188" height="104" rx="52" fill="#fcebd1"/>
              <rect x="120" y="80" width="170" height="87" rx="44" fill="#f89a44"/>
              <path d="M145 102q53-55 120 14t-110 25q-54-34 65-47t-6 52q-82 5-23-42" stroke="#ffc34d" strokeWidth="9" strokeLinecap="round"/>
              <g fill="#ffe8a7" stroke="#d97430" strokeWidth="2">
                <rect x="151" y="98" width="27" height="21" rx="4" transform="rotate(-20 151 98)"/>
                <rect x="190" y="130" width="26" height="22" rx="4" transform="rotate(17 190 130)"/>
                <rect x="235" y="94" width="28" height="23" rx="4" transform="rotate(24 235 94)"/>
                <rect x="252" y="125" width="22" height="21" rx="4"/>
              </g>
              <g fill="#267551"><path d="M213 118q-23-38-38-9 11 14 38 9Zm0 0q-11-34 13-29 6 16-13 29Z"/><circle cx="163" cy="136" r="6"/><circle cx="228" cy="141" r="5"/></g>
              <path d="M198 129q14-10 38-11-7 14-38 11Z" fill="#bb332b"/>
            </g>
            <g transform="translate(77 142)"><circle r="34" fill="#fcebd1"/><circle r="27" fill="#73b979"/><path d="M-14 8q-6-20 13-20t12 18q-8 12-16 1" stroke="#e1f3a3" strokeWidth="4" strokeLinecap="round"/></g>
            <g transform="translate(324 68) rotate(24)"><path d="M0 0q28 1 3 48t-3 45q-42-8 0-93Z" fill="#fcebd1"/><path d="M7 0q4-23 19-25" stroke="#84c781" strokeWidth="6" strokeLinecap="round"/><path d="M4-4q42 9-19 81 18-39 10-60Q-8 2 4-4Z" fill="#e8573d"/></g>
            <path d="M86 44h22M97 33v22m256 96h17m-8-9v18M48 83h10m-5-5v10" stroke="#ffc233" strokeWidth="4" strokeLinecap="round"/>
          </svg>
        </div>
        <h1>What are you <em>craving?</em></h1>
        <p className="quote">“Something spicy under ₹300 in 30 minutes. I’m vegetarian, no peanuts.”</p>
        <p>Genie checks the menu against your preferences. Review the cart and say yes when you’re ready.</p>
      </section>
      <form onSubmit={submit}>
        <p className="eyebrow">{location.hash.startsWith('#join=') ? 'Join a group order' : mode === 'signup' ? 'Get started  /  ' + step + ' of 2' : 'Welcome back'}</p>
        <h2>{mode === 'login' ? 'Log in' : step === 1 ? 'Create your account' : 'Your food preferences'}</h2>
        {step === 1 && <>
        <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" required minLength={mode === 'signup' ? 8 : 1} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
          {mode === 'signup' && <small>At least 8 characters</small>}</label>
        </>}
        {step === 2 && <ProfileFields meta={meta} value={profile} onChange={setProfile} />}
        {error}
        <button className="primary" disabled={busy || demo.busy}>{busy ? 'One moment…' : mode === 'login' ? 'Log in' : step === 1 ? 'Continue →' : 'Create account'}</button>
        {step === 2 ? <button type="button" className="quiet" onClick={() => setStep(1)}>Back to account details</button> :
          <>
            <button type="button" className="quiet" onClick={() => setMode(mode === 'signup' ? 'login' : 'signup')}>{mode === 'signup' ? 'Already have an account? Log in' : 'Create an account instead'}</button>
            {meta.demo && <div className="demo">
              <button type="button" className="secondary" disabled={busy || demo.busy} onClick={() => demo.submit()}>Try a demo order</button>
              <p className="hint">Bengaluru · Vegetarian · No peanuts · Simulated delivery</p>
              {demo.error}
            </div>}
          </>}
      </form>
    </main>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <div className="dialog-head"><h2>{title}</h2><button type="button" className="quiet" onClick={() => ref.current!.close()}>Close</button></div>
      {children}
    </dialog>
  );
}

export function ProfileDialog({ meta, user, onClose, onSaved }: { meta: Meta; user: User; onClose: () => void; onSaved: (u: User) => void }) {
  const [correct, setCorrect] = useState(false);
  const [hold, setHold] = useState(user.allergy_hold);
  useEffect(() => { api<{user: User}>('/profile').then(r => setHold(r.user.allergy_hold)).catch(() => {}); }, []);
  const [profile, setProfile] = useState<Profile>({ name: user.name, city: user.city, area: user.area, address: user.address, diet: user.diet, allergens: user.allergens, budget: user.budget });
  const { submit, busy, error } = useSubmit(async () => onSaved((await api<{ user: User }>('/profile', 'PUT', {...profile, correct_allergy: correct})).user));
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={submit}>
        {hold && <fieldset><legend>Ordering paused for an unverified allergy</legend>
          <p className="hint">Only correct this if the unverified allergy was a mistake. Menu labels cannot verify other allergens.</p>
          <div className="chips"><label><input type="checkbox" checked={correct} onChange={e => setCorrect(e.target.checked)} /><span>{correct ? '✓ ' : ''}I reported the unverified allergy by mistake</span></label></div>
        </fieldset>}
        <ProfileFields meta={meta} value={profile} onChange={setProfile} />{error}<button className="primary" disabled={busy}>Save profile</button></form>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState('');
  const { submit, busy, error } = useSubmit(async () => setToken((await api<{ token: string }>('/tokens/mcp', 'POST')).token));
  const url = `${location.origin}/mcp`;
  const configs = {
    Cursor: { mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } },
    'Claude Desktop': { mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${TWIGGY_AUTH}'], env: { TWIGGY_AUTH: `Bearer ${token}` } } } },
  };
  const copy = async (name: string, text: string) => { await navigator.clipboard.writeText(text); setCopied(name); };
  return (
    <Dialog title="Connect an assistant" onClose={onClose}>
      <p>Order from Claude, Cursor or any app that speaks MCP. It gets the same diet and allergy checks as Genie.</p>
      {!token ? (
        <><p className="hint">Creating a token stops any earlier one from working.</p>{error}<button className="primary" disabled={busy} onClick={() => submit()}>Create access token</button></>
      ) : (
        <>
          <p className="hint">Copy it now. For your safety it is not shown again. It works for 90 days.</p>
          {Object.entries(configs).map(([name, c]) => {
            const text = JSON.stringify(c, null, 2);
            return <div className="config" key={name}><div><b>{name}</b><button className="quiet" onClick={() => copy(name, text)}>{copied === name ? 'Copied' : 'Copy config'}</button></div><pre tabIndex={0}>{text}</pre></div>;
          })}
        </>
      )}
    </Dialog>
  );
}
