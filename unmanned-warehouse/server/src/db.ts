// SQLite 数据层：node:sqlite（Node 22 内置，零依赖）
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

const DB_PATH = config.dbPath;
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function initDb(): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT, phone TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS stores (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, address TEXT,
    door_qr_token TEXT NOT NULL UNIQUE, service_phone TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, tenant_id TEXT, store_id TEXT, username TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT
  );
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku_code TEXT NOT NULL, name TEXT NOT NULL,
    category TEXT, privacy_flag INTEGER NOT NULL DEFAULT 1, medical_flag INTEGER NOT NULL DEFAULT 0,
    price_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ON', created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pickup_slots (
    id TEXT PRIMARY KEY, store_id TEXT NOT NULL, code TEXT NOT NULL, zone TEXT,
    status TEXT NOT NULL DEFAULT 'FREE', bound_sku_id TEXT, bound_order_id TEXT, note TEXT,
    UNIQUE(store_id, code)
  );
  CREATE TABLE IF NOT EXISTS inventory (
    id TEXT PRIMARY KEY, store_id TEXT NOT NULL, sku_id TEXT NOT NULL,
    on_hand INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0,
    safety INTEGER NOT NULL DEFAULT 5, updated_at TEXT,
    UNIQUE(store_id, sku_id)
  );
  CREATE TABLE IF NOT EXISTS inventory_movements (
    id TEXT PRIMARY KEY, tenant_id TEXT, store_id TEXT, sku_id TEXT, type TEXT, qty INTEGER,
    order_id TEXT, note TEXT, operator TEXT, created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS platform_events (
    id TEXT PRIMARY KEY, platform TEXT NOT NULL, event_id TEXT NOT NULL, order_no TEXT, type TEXT,
    payload TEXT, status TEXT NOT NULL DEFAULT 'PROCESSED', received_at TEXT NOT NULL,
    UNIQUE(platform, event_id)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, store_id TEXT NOT NULL, platform TEXT NOT NULL,
    platform_order_no TEXT NOT NULL, delivery_order_no TEXT, status TEXT NOT NULL, buyer_phone_tail TEXT NOT NULL,
    buyer_phone TEXT, receiver_name TEXT, receiver_address TEXT, total_cents INTEGER NOT NULL DEFAULT 0,
    privacy_required INTEGER NOT NULL DEFAULT 1, reward_cents INTEGER NOT NULL DEFAULT 0,
    reward_status TEXT NOT NULL DEFAULT 'NONE', rider_phone TEXT,
    created_at TEXT NOT NULL, accepted_at TEXT, allocated_at TEXT, picking_at TEXT, packed_at TEXT,
    stored_at TEXT, entered_at TEXT, picked_up_at TEXT, completed_at TEXT, cancelled_at TEXT, cancel_reason TEXT,
    UNIQUE(platform, platform_order_no)
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL, sku_id TEXT NOT NULL, sku_name TEXT NOT NULL,
    qty INTEGER NOT NULL, price_cents INTEGER NOT NULL DEFAULT 0,
    slot_code TEXT, slot_id TEXT, picked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS order_events (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL, type TEXT NOT NULL, actor TEXT, note TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, tenant_id TEXT, store_id TEXT, type TEXT NOT NULL, name TEXT NOT NULL, sn TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ONLINE', door_state TEXT DEFAULT 'CLOSED', battery INTEGER DEFAULT 100,
    last_heartbeat TEXT, meta TEXT
  );
  CREATE TABLE IF NOT EXISTS unlock_records (
    id TEXT PRIMARY KEY, tenant_id TEXT, store_id TEXT, device_id TEXT, order_id TEXT, phone_tail TEXT,
    method TEXT NOT NULL, command_id TEXT NOT NULL, status TEXT NOT NULL,
    issued_at TEXT NOT NULL, expires_at TEXT, used_at TEXT, operator TEXT, reason_code TEXT, note TEXT
  );
  CREATE TABLE IF NOT EXISTS wallet_accounts (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL UNIQUE, balance_cents INTEGER NOT NULL DEFAULT 0,
    warn_threshold_cents INTEGER NOT NULL DEFAULT 5000, auto_recharge INTEGER NOT NULL DEFAULT 0, updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS wallet_ledger (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT, type TEXT NOT NULL,
    amount_cents INTEGER NOT NULL, balance_after INTEGER NOT NULL,
    ref_type TEXT, ref_id TEXT, note TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS recharge_orders (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, amount_cents INTEGER NOT NULL, channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING', out_trade_no TEXT NOT NULL, paid_at TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reward_rules (
    tenant_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, base_cents INTEGER NOT NULL DEFAULT 200,
    night_extra_cents INTEGER NOT NULL DEFAULT 0, night_start TEXT DEFAULT '22:00', night_end TEXT DEFAULT '06:00',
    weather_extra_cents INTEGER NOT NULL DEFAULT 0, max_per_order_cents INTEGER NOT NULL DEFAULT 500,
    daily_cap_cents INTEGER NOT NULL DEFAULT 5000, updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS reward_orders (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, store_id TEXT, order_id TEXT NOT NULL UNIQUE, rider_phone TEXT,
    amount_cents INTEGER NOT NULL, status TEXT NOT NULL, issued_at TEXT NOT NULL, expire_at TEXT NOT NULL,
    claim_method TEXT, claimed_at TEXT, refunded_at TEXT
  );
  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY, tenant_id TEXT, store_id TEXT, type TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'WARN',
    title TEXT NOT NULL, detail TEXT, status TEXT NOT NULL DEFAULT 'OPEN', created_at TEXT NOT NULL, resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON orders(tenant_id, status);
  CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status);
  CREATE INDEX IF NOT EXISTS idx_ledger_tenant_time ON wallet_ledger(tenant_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_unlock_store_time ON unlock_records(store_id, issued_at);
  `);
  migrateSessions();
  migrateOrders();
  migrateStores();
}

/** 兼容旧库：stores 补 service_phone（骑手页「电话联系客服」） */
function migrateStores(): void {
  const cols = db.prepare('PRAGMA table_info(stores)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'service_phone')) {
    db.exec('ALTER TABLE stores ADD COLUMN service_phone TEXT');
  }
}

/** 兼容旧库：orders 补 delivery_order_no（配送单号，用于骑手取货核验） */
function migrateOrders(): void {
  const cols = db.prepare('PRAGMA table_info(orders)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'delivery_order_no')) {
    db.exec('ALTER TABLE orders ADD COLUMN delivery_order_no TEXT');
  }
}

/** 兼容旧库：补 expires_at 列，并给已有会话按创建时间补有效期 */
function migrateSessions(): void {
  const cols = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (cols.some((c) => c.name === 'expires_at')) return;
  db.exec('ALTER TABLE sessions ADD COLUMN expires_at TEXT');
  const rows = db.prepare('SELECT token, created_at FROM sessions WHERE expires_at IS NULL').all() as { token: string; created_at: string }[];
  const upd = db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?');
  for (const r of rows) {
    const exp = new Date(new Date(r.created_at).getTime() + config.sessionTtlSeconds * 1000).toISOString();
    upd.run(exp, r.token);
  }
}

type Row = Record<string, any>;

export function get<T = Row>(sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

export function all<T = Row>(sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function run(sql: string, ...params: any[]): { changes: number; lastInsertRowid: number | bigint } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid as number | bigint };
}

let txDepth = 0;
/** 同步事务（支持嵌套） */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}
