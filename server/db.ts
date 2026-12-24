import { mkdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from './config.ts';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL, description TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, rating DOUBLE PRECISION NOT NULL,
  open_hours TEXT NOT NULL, is_open BOOLEAN NOT NULL, price_band INT NOT NULL);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL, jain_friendly BOOLEAN NOT NULL, spice_level INT NOT NULL, allergens JSONB NOT NULL,
  price INT NOT NULL, prep_minutes INT NOT NULL, rating DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password_hash TEXT,
  city TEXT NOT NULL, area TEXT NOT NULL, address TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  diet TEXT NOT NULL, allergens JSONB NOT NULL, budget INT, created_at DOUBLE PRECISION NOT NULL);
ALTER TABLE users ADD COLUMN IF NOT EXISTS allergy_hold BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS active_limit INT;
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
  created_at DOUBLE PRECISION NOT NULL, expires_at DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INT NOT NULL CHECK (quantity > 0), added_at DOUBLE PRECISION NOT NULL, PRIMARY KEY (user_id, dish_id));
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), cart_hash TEXT NOT NULL, stage INT NOT NULL,
  expires_at DOUBLE PRECISION NOT NULL, used_at DOUBLE PRECISION, order_id TEXT);
CREATE INDEX IF NOT EXISTS confirmations_pending ON confirmations(user_id) WHERE used_at IS NULL;
CREATE TABLE IF NOT EXISTS cart_invites (
  user_id TEXT PRIMARY KEY REFERENCES users(id), token_hash TEXT UNIQUE NOT NULL,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id), expires_at DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items JSONB NOT NULL, total INT NOT NULL, address TEXT NOT NULL, status TEXT NOT NULL,
  prep_minutes INT NOT NULL, travel_minutes INT NOT NULL, history JSONB NOT NULL,
  placed_at DOUBLE PRECISION NOT NULL, next_at DOUBLE PRECISION);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS orders_due ON orders(next_at) WHERE next_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), messages JSONB NOT NULL, state JSONB NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL);
`;

/** Postgres when DATABASE_URL is set, otherwise PGlite (Postgres compiled to WASM) so local runs need no setup. */
export async function openDb(opts: { memory?: boolean } = {}): Promise<Db> {
  let db: Db;
  if (config.databaseUrl && !opts.memory) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.poolMax });
    pool.on('error', (e) => console.error('idle database connection dropped', e.message)); // unhandled, this would end the process
    await pool.query(SCHEMA);
    db = {
      query: (sql, params) => pool.query(sql, params as any[]) as any,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn(client as any);
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    if (!opts.memory) mkdirSync(config.dataDir, { recursive: true });
    const lite = opts.memory ? new PGlite() : new PGlite(config.dataDir);
    await lite.exec(SCHEMA);
    db = {
      query: (sql, params) => lite.query(sql, params) as any,
      tx: (fn) => lite.transaction((t) => fn(t as any)) as any,
      close: () => lite.close(),
    };
  }
  await seed(db);
  return db;
}

const load = (file: string) => readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8');

async function seed(db: Db) {
  const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes');
  if (rows[0].n > 0) return;
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(id TEXT, name TEXT, city TEXT, cuisine TEXT,
        description TEXT, lat FLOAT8, lng FLOAT8, rating FLOAT8, open_hours TEXT, is_open BOOLEAN, price_band INT)
       ON CONFLICT (id) DO NOTHING`, [load('restaurants.json')]);
    await q.query(
      `INSERT INTO dishes SELECT * FROM jsonb_to_recordset($1::jsonb) AS d(id TEXT, restaurant_id TEXT, name TEXT, veg_type TEXT,
        jain_friendly BOOLEAN, spice_level INT, allergens JSONB, price INT, prep_minutes INT, rating FLOAT8)
       ON CONFLICT (id) DO NOTHING`, [load('dishes.json')]);
  });
}
