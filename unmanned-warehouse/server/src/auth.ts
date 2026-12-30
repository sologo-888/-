// 认证：账号密码登录 + Bearer 会话令牌（强哈希、令牌有效期、登录失败限流）
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { get, run } from './db.js';
import { httpError, now } from './util.js';

export type Role = 'OWNER' | 'PICKER' | 'OPS';

export interface AuthUser {
  id: string;
  tenant_id: string | null;
  store_id: string | null;
  username: string;
  name: string;
  role: Role;
}

const KEYLEN = 32;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 60_000;
const failures = new Map<string, { count: number; until: number }>();

/** 随机盐 scrypt；格式 scrypt$<salt>$<hash> */
export function hashPw(pw: string): string {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(pw, salt, KEYLEN).toString('hex')}`;
}

function legacyHash(pw: string): string {
  return createHash('sha256').update('uw:' + pw).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 兼容旧库的 sha256 固定盐哈希，并返回可写回的新哈希 */
export function verifyPw(pw: string, stored: string): { ok: boolean; upgrade?: string } {
  if (stored.startsWith('scrypt$')) {
    const [, salt, hash] = stored.split('$');
    if (!salt || !hash) return { ok: false };
    return safeEqual(scryptSync(pw, salt, KEYLEN).toString('hex'), hash) ? { ok: true } : { ok: false };
  }
  return safeEqual(legacyHash(pw), stored) ? { ok: true, upgrade: hashPw(pw) } : { ok: false };
}

export function createUser(u: { tenantId: string | null; storeId: string | null; username: string; password: string; name: string; role: Role }) {
  const id = `u_${randomBytes(5).toString('hex')}`;
  run(
    `INSERT INTO users (id, tenant_id, store_id, username, password, name, role, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    id, u.tenantId, u.storeId, u.username, hashPw(u.password), u.name, u.role, now(),
  );
  return id;
}

/** 清理过期会话 */
export function cleanupExpiredSessions(): number {
  return run('DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at <= ?', now()).changes;
}

function assertNotThrottled(key: string): void {
  const e = failures.get(key);
  if (e && e.until > Date.now() && e.count >= MAX_FAILS) {
    throw httpError(429, '尝试过于频繁，请 1 分钟后再试');
  }
}

function noteFailure(key: string): void {
  const e = failures.get(key);
  if (!e || e.until <= Date.now()) failures.set(key, { count: 1, until: Date.now() + FAIL_WINDOW_MS });
  else e.count += 1;
}

export function login(username: string, password: string) {
  const key = username.toLowerCase();
  assertNotThrottled(key);
  const u = get<any>('SELECT * FROM users WHERE username = ?', username);
  const v = u ? verifyPw(password, u.password) : { ok: false };
  if (!u || !v.ok) {
    noteFailure(key);
    throw httpError(401, '账号或密码错误');
  }
  failures.delete(key);
  if (v.upgrade) run('UPDATE users SET password = ? WHERE id = ?', v.upgrade, u.id);

  cleanupExpiredSessions();
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + config.sessionTtlSeconds * 1000).toISOString();
  run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)', token, u.id, now(), expiresAt);
  return { token, user: toAuthUser(u), expires_at: expiresAt };
}

export function logout(token: string) {
  run('DELETE FROM sessions WHERE token = ?', token);
}

export function toAuthUser(u: any): AuthUser {
  return { id: u.id, tenant_id: u.tenant_id, store_id: u.store_id, username: u.username, name: u.name, role: u.role };
}

export function userByToken(token: string | undefined | null): AuthUser | null {
  if (!token) return null;
  const row = get<any>(
    `SELECT u.*, s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    token,
  );
  if (!row) return null;
  if (row.session_expires_at && new Date(row.session_expires_at).getTime() <= Date.now()) {
    run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  return toAuthUser(row);
}

export function requireUser(headers: Record<string, any>): AuthUser {
  const h = headers['authorization'] || headers['Authorization'];
  const token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : '';
  const u = userByToken(token);
  if (!u) throw httpError(401, '请先登录或重新登录');
  return u;
}

export function requireRole(u: AuthUser, ...roles: Role[]): void {
  if (!roles.includes(u.role)) throw httpError(403, '当前账号无权执行该操作');
}
