import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { z } from 'zod';
import type { Db } from './db.ts';
import { CITIES, type User } from './domain.ts';
import { TwiggyError } from './errors.ts';
import type { evalInput, profileInput, signupInput } from './schemas.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const newId = (prefix: string, bytes = 9) => `${prefix}_${randomBytes(bytes).toString('base64url')}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;
const TTL = { web: 30 * DAY, mcp: 90 * DAY, eval: DAY };
export type TokenKind = keyof typeof TTL;

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
async function checkPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const DUMMY = await hashPassword(randomBytes(16).toString('hex'));

function locate(city: string, area?: string) {
  const areas = CITIES[city];
  const name = area && Object.hasOwn(areas, area) ? area : Object.keys(areas)[0];
  return { area: name, lat: areas[name][0], lng: areas[name][1] };
}

export class Users {
  db: Db;
  constructor(db: Db) { this.db = db; }

  private async insert(p: z.output<typeof profileInput>, email: string, passwordHash: string | null) {
    const at = locate(p.city, p.area);
    const { rows } = await this.db.query<User>(
      `INSERT INTO users (id,email,name,password_hash,city,area,address,lat,lng,diet,allergens,budget,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) ON CONFLICT (email) DO NOTHING RETURNING *`,
      [newId('usr'), email, p.name, passwordHash, p.city, at.area, p.address, at.lat, at.lng, p.diet, JSON.stringify(p.allergens), p.budget, Date.now()]);
    if (!rows[0]) throw new TwiggyError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.');
    return rows[0];
  }

  async signup(p: z.output<typeof signupInput>) {
    return this.insert(p, p.email, await hashPassword(p.password));
  }

  async login(email: string, password: string) {
    const { rows } = await this.db.query<User & { password_hash: string | null }>('SELECT * FROM users WHERE email=$1', [email]);
    const ok = await checkPassword(password, rows[0]?.password_hash ?? DUMMY); // same work whether or not the user exists
    if (!ok || !rows[0]?.password_hash) throw new TwiggyError('UNAUTHORIZED', 'Email or password is incorrect.');
    return rows[0] as User;
  }

  createEvalUser(p: z.output<typeof evalInput>) {
    return this.insert({ ...p, name: 'Eval user', address: `12 Test Street, ${p.city}` }, `${newId('eval')}@eval.invalid`, null);
  }

  // Persist safety changes before handing a message to any model. Invalidate older previews atomically.
  async setChatLimits(user: User, hold: boolean, limit?: number) {
    if (!hold && limit === undefined) return user;
    return this.db.tx(async q => {
      const { rows } = await q.query<User>(`UPDATE users SET allergy_hold=allergy_hold OR $2,
        active_limit=COALESCE($3::int, active_limit) WHERE id=$1 RETURNING *`, [user.id, hold, limit ?? null]);
      await q.query('UPDATE confirmations SET expires_at=0 WHERE user_id=$1 AND used_at IS NULL', [user.id]);
      return rows[0];
    });
  }

  async updateProfile(user: User, p: z.output<typeof profileInput>, correctAllergy = false) {
    const at = locate(p.city, p.area);
    const { rows } = await this.db.query<User>(
      `UPDATE users SET name=$2,city=$3,area=$4,address=$5,lat=$6,lng=$7,diet=$8,allergens=$9::jsonb,budget=$10,allergy_hold=allergy_hold AND NOT $11 WHERE id=$1 RETURNING *`,
      [user.id, p.name, p.city, at.area, p.address, at.lat, at.lng, p.diet, JSON.stringify(p.allergens), p.budget, correctAllergy]);
    return rows[0];
  }

  /** Only a hash is stored, so a leaked table does not leak usable tokens. */
  async issueToken(userId: string, kind: TokenKind) {
    const token = `twg_${kind}_${randomBytes(32).toString('base64url')}`;
    const now = Date.now();
    await this.db.query('INSERT INTO tokens (hash,id,user_id,kind,created_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [sha(token), newId('tok'), userId, kind, now, now + TTL[kind]]);
    return token;
  }
  async fromToken(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const { rows } = await this.db.query<User>(
      'SELECT u.* FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=$1 AND t.expires_at>$2', [sha(token), Date.now()]);
    return rows[0] ?? null;
  }
  async revokeToken(token: string) { await this.db.query('DELETE FROM tokens WHERE hash=$1', [sha(token)]); }
  async revokeMcpTokens(userId: string) { await this.db.query(`DELETE FROM tokens WHERE user_id=$1 AND kind='mcp'`, [userId]); }
}

export const publicUser = (u: User) => ({
  id: u.id, email: u.email, name: u.name, city: u.city, area: u.area, address: u.address, diet: u.diet, allergens: u.allergens, budget: u.budget, allergy_hold: u.allergy_hold, active_limit: u.active_limit,
});
