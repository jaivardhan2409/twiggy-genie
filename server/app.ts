import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { Genie, type AgentEvent } from './agent/genie.ts';
import { Catalog } from './catalog.ts';
import { Commerce } from './commerce.ts';
import { config, llmConfigured } from './config.ts';
import { openDb, type Db } from './db.ts';
import { ALLERGENS, CITIES, CUISINES, DIETS, type User } from './domain.ts';
import { TwiggyError } from './errors.ts';
import { buildMcpServer } from './mcp/tools.ts';
import * as S from './schemas.ts';
import { publicUser, Users } from './users.ts';

export interface Services { db: Db; catalog: Catalog; users: Users; commerce: Commerce }
type AuthedRequest = Request & { user: User; token: string };

const COOKIE = 'twiggy_session';
const cookieToken = (req: Request) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

function sse(res: Response) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const beat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
  res.on('close', () => clearInterval(beat));
  return (data: unknown) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`); };
}

export async function createApp(opts: { memory?: boolean } = {}) {
  const db = await openDb(opts);
  const catalog = await Catalog.load(db);
  const users = new Users(db);
  const commerce = new Commerce(db, catalog);
  const services: Services = { db, catalog, users, commerce };
  let localPort = config.port;
  const genie = new Genie(services, () => `http://127.0.0.1:${localPort}/mcp`);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use((_req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  const limit = (perMinute: number, byUser = false) => rateLimit({
    windowMs: 60_000, limit: perMinute, standardHeaders: true, legacyHeaders: false, skip: () => !config.rateLimits,
    ...(byUser && { keyGenerator: (req: Request) => (req as AuthedRequest).user.id }),
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute and try again.' } },
  });

  const auth = (read: (req: Request) => string | undefined) => async (req: Request, res: Response, next: NextFunction) => {
    const token = read(req);
    const user = await users.fromToken(token);
    if (!user) {
      res.status(401).set('www-authenticate', 'Bearer realm="twiggy"').json({ error: { code: 'UNAUTHORIZED', message: 'Missing, invalid or expired token.' } });
      return;
    }
    Object.assign(req, { user, token });
    next();
  };
  const webAuth = auth((req) => bearer(req) ?? cookieToken(req));

  // ---------- MCP ----------

  app.use('/mcp', (req, res, next) => {
    // Any origin may call: auth is a bearer header and cookies are never read here, so there is no ambient authority to abuse.
    res.set({
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id',
      'access-control-expose-headers': 'mcp-session-id, www-authenticate',
    });
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  }, auth(bearer));
  app.post('/mcp', limit(600, true), async (req, res) => {
    // Stateless: a fresh server per request, bound to the token's user. Any instance can serve any call.
    const server = buildMcpServer(services, (req as AuthedRequest).user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport as any);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => {
    res.status(405).set('allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. This server is stateless: use POST.' }, id: null });
  });

  // ---------- accounts ----------

  const api = express.Router();
  const setSession = async (res: Response, user: User) => {
    const token = await users.issueToken(user.id, 'web');
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: 30 * 86_400_000, path: '/' });
    res.json({ user: publicUser(user) });
  };
  const me = (req: Request) => (req as AuthedRequest).user;

  api.get('/health', (_req, res) => { res.json({ ok: true }); });
  api.get('/meta', (_req, res) => {
    res.json({ cities: Object.fromEntries(Object.entries(CITIES).map(([c, a]) => [c, Object.keys(a)])), diets: DIETS, allergens: ALLERGENS, cuisines: CUISINES,
      demo: config.evalTokens, model: genie.model, llm: llmConfigured() });
  });
  api.post('/auth/demo', limit(20), async (_req, res) => {
    if (!config.evalTokens) throw new TwiggyError('NOT_FOUND', 'Demo access is turned off.');
    const demo = await users.createEvalUser({ city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 });
    const profile = await users.updateProfile(demo, { ...demo, name: 'Guest', address: '12 Sample Road' });
    await setSession(res, profile);
  });
  api.post('/auth/signup', limit(20), async (req, res) => setSession(res, await users.signup(S.signupInput.parse(req.body))));
  api.post('/auth/login', limit(20), async (req, res) => {
    const { email, password } = S.loginInput.parse(req.body);
    await setSession(res, await users.login(email, password));
  });
  api.post('/auth/logout', webAuth, async (req, res) => {
    await users.revokeToken((req as AuthedRequest).token);
    res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
  });
  api.get('/profile', webAuth, (req, res) => { res.json({ user: publicUser(me(req)) }); });
  const sessionOnly = auth(cookieToken);
  api.put('/profile', sessionOnly, async (req, res) => { res.json({ user: publicUser(await users.updateProfile(me(req), S.profileInput.parse(req.body), req.body.correct_allergy === true)) }); });
  api.post('/tokens/mcp', sessionOnly, limit(20), async (req, res) => {
    await users.revokeMcpTokens(me(req).id); // one live assistant token per user: making a new one retires the old
    res.json({ token: await users.issueToken(me(req).id, 'mcp') });
  });
  api.post('/eval/token', limit(300), async (req, res) => {
    if (!config.evalTokens) throw new TwiggyError('NOT_FOUND', 'Eval tokens are turned off.');
    const user = await users.createEvalUser(S.evalInput.parse(req.body ?? {}));
    res.json({ token: await users.issueToken(user.id, 'eval') });
  });

  // ---------- commerce ----------

  const int = z.coerce.number().int(), num = z.coerce.number(), bool = z.enum(['true', 'false']).transform((v) => v === 'true');
  const searchQuery = z.object({
    ...S.searchInput, veg_only: bool.optional(), include_closed: bool.optional(), min_spice: int.optional(), max_spice: int.optional(),
    max_price: num.optional(), min_rating: num.optional(), max_eta_minutes: num.optional(), limit: int.min(1).max(20).optional(),
    exclude_allergens: z.string().transform((s) => s.split(',')).pipe(z.array(z.enum(ALLERGENS))).optional(),
  });
  api.get('/restaurants', webAuth, (req, res) => { res.json(catalog.search(me(req), searchQuery.parse(req.query))); });
  api.get('/restaurants/:id/menu', webAuth, (req, res) => { res.json(catalog.menu(me(req), String(req.params.id))); });
  api.get('/cart', webAuth, async (req, res) => { res.json(await commerce.cart(me(req))); });
  api.post('/cart/items', webAuth, async (req, res) => { res.json(await commerce.add(me(req), z.object(S.addInput).parse(req.body))); });
  api.put('/cart/items/:dishId', webAuth, async (req, res) => {
    const { quantity, ...limits } = z.object(S.updateInput).omit({ dish_id: true }).parse(req.body);
    res.json(await commerce.setQuantity(me(req), String(req.params.dishId), quantity, limits));
  });
  api.post('/orders/preview', webAuth, async (req, res) => { res.json(await commerce.preview(me(req), z.object(S.previewInput).parse(req.body ?? {}))); });
  api.post('/orders', webAuth, async (req, res) => { res.status(201).json(await commerce.place(me(req), z.object(S.placeInput).parse(req.body).confirmation_id)); });
  api.get('/orders', webAuth, async (req, res) => { res.json(await commerce.history(me(req))); });
  api.get('/orders/:id', webAuth, async (req, res) => { res.json(await commerce.track(me(req), String(req.params.id))); });
  api.post('/orders/:id/cancel', webAuth, async (req, res) => { res.json(await commerce.cancel(me(req), String(req.params.id))); });

  // Keep invite secrets out of server access logs and query strings.
  api.post('/groups', webAuth, limit(10, true), async (req, res) => res.json(await commerce.invite(me(req))));
  api.delete('/groups', webAuth, async (req, res) => {
    await commerce.stopSharing(me(req));
    res.sendStatus(204);
  });
  api.post('/groups/menu', webAuth, limit(40, true), async (req, res) => {
    const { token, dish_id } = z.object({ token: z.string().max(80), dish_id: z.string().min(1).max(20).optional() }).parse(req.body);
    res.json(await commerce.group(me(req), token, dish_id));
  });

  // ---------- live updates and chat ----------

  api.get('/events', webAuth, async (req, res) => {
    const user = me(req);
    const send = sse(res);
    const pushCart = async () => {
      const fresh = await users.fromToken((req as AuthedRequest).token); // pick up budget or address edits
      if (fresh) send({ type: 'cart', cart: await commerce.cart(fresh) });
      else res.end();
    };
    const onCart = (id: string) => { if (id === user.id) pushCart().catch((e) => console.error(e)); };
    const onOrder = (id: string, order: unknown) => {
      if (id !== user.id) return;
      users.fromToken((req as AuthedRequest).token).then(fresh => {
        if (fresh) send({ type: 'order', order });
        else res.end();
      }).catch(() => res.end());
    };
    commerce.events.on('cart', onCart).on('order', onOrder);
    res.on('close', () => commerce.events.off('cart', onCart).off('order', onOrder));
    await pushCart();
  });

  api.post('/chat', webAuth, limit(40, true), async (req, res) => {
    const { message, conversation_id } = S.chatInput.parse(req.body);
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const send = sse(res) as (e: AgentEvent) => void;
    try {
      await genie.run({ user: me(req), token: (req as AuthedRequest).token, message, conversationId: conversation_id, emit: send, signal: abort.signal });
    } catch (e) {
      if (!abort.signal.aborted) {
        if (!(e instanceof TwiggyError)) console.error('chat failed', e);
        send({ type: 'error', message: e instanceof TwiggyError ? e.message : 'Genie could not reach its language model. Your cart is safe. Try again in a moment.' });
      }
    } finally {
      res.end();
    }
  });

  api.use((_req, _res, next) => next(new TwiggyError('NOT_FOUND', 'No such endpoint.')));
  app.use('/api', api);

  // ---------- web app ----------

  const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get('/{*path}', (_req, res) => { res.sendFile('index.html', { root: dist }); });
  }

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof TwiggyError) return void res.status(err.status).json(err);
    if (err instanceof z.ZodError) {
      const message = err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join(' ');
      return void res.status(400).json({ error: { code: 'BAD_REQUEST', message } });
    }
    if (err?.status >= 400 && err.status < 500) return void res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: 'The request body could not be read.' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } });
  });

  return {
    app, services, genie,
    async listen(port = config.port) {
      const server = app.listen(port, process.env.HOST || '127.0.0.1');
      // Keep the loopback MCP connection alive across slow model turns.
      server.keepAliveTimeout = 65_000;
      await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
      localPort = (server.address() as AddressInfo).port;
      commerce.startSimulator();
      return {
        url: `http://127.0.0.1:${localPort}`,
        async close() {
          commerce.stopSimulator();
          server.closeAllConnections();
          await new Promise((r) => server.close(r));
          await db.close();
        },
      };
    },
  };
}
