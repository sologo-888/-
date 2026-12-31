// 设备服务：仅管理店门智能锁（模拟；真实环境替换为锁厂商云 API / 设备网关）。摄像头由商家自行部署，不接入系统。
import { all, get, run } from '../db.js';
import { newId, now } from '../util.js';

export function listDevices(tenantId: string | null, storeId?: string) {
  const where: string[] = [];
  const params: any[] = [];
  if (tenantId) {
    where.push('tenant_id = ?');
    params.push(tenantId);
  }
  if (storeId) {
    where.push('store_id = ?');
    params.push(storeId);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  return all(`SELECT * FROM devices ${w} ORDER BY type DESC, name`, ...params);
}

export function getLock(storeId: string) {
  const lock = get<any>(`SELECT * FROM devices WHERE store_id = ? AND type = 'LOCK' LIMIT 1`, storeId);
  if (!lock) throw new Error('门店未绑定智能锁');
  return lock;
}

/** 下发开门指令（模拟设备即时执行成功） */
export function lockOpen(storeId: string): { deviceId: string; doorState: string } {
  const lock = getLock(storeId);
  run(`UPDATE devices SET door_state = 'OPEN', last_heartbeat = ? WHERE id = ?`, now(), lock.id);
  return { deviceId: lock.id, doorState: 'OPEN' };
}

export function lockClose(storeId: string): { deviceId: string; doorState: string } {
  const lock = getLock(storeId);
  run(`UPDATE devices SET door_state = 'CLOSED', last_heartbeat = ? WHERE id = ?`, now(), lock.id);
  return { deviceId: lock.id, doorState: 'CLOSED' };
}

/** 心跳：刷新在线状态（演示用，可模拟离线） */
export function heartbeat(deviceId: string, status: 'ONLINE' | 'OFFLINE' = 'ONLINE', battery?: number) {
  const d = get<any>('SELECT * FROM devices WHERE id = ?', deviceId);
  if (!d) return;
  run(
    `UPDATE devices SET status = ?, last_heartbeat = ?, battery = COALESCE(?, battery) WHERE id = ?`,
    status,
    now(),
    battery ?? null,
    deviceId,
  );
}

/** 记录一次开门指令（返回 command_id） */
export function recordUnlock(p: {
  tenantId: string;
  storeId: string;
  orderId?: string | null;
  phoneTail?: string | null;
  method: 'QR_TAIL' | 'REMOTE' | 'OFFLINE' | 'EXIT';
  operator?: string | null;
  reasonCode?: string | null;
  note?: string | null;
  ttlSeconds?: number;
}) {
  const lock = getLock(p.storeId);
  const id = newId('ul');
  const commandId = newId('cmd');
  const issuedAt = now();
  const expiresAt = new Date(Date.now() + (p.ttlSeconds ?? 30) * 1000).toISOString();
  run(
    `INSERT INTO unlock_records (id, tenant_id, store_id, device_id, order_id, phone_tail, method, command_id,
       status, issued_at, expires_at, operator, reason_code, note)
     VALUES (?,?,?,?,?,?,?,?, 'ISSUED', ?,?,?,?,?)`,
    id,
    p.tenantId,
    p.storeId,
    lock.id,
    p.orderId ?? null,
    p.phoneTail ?? null,
    p.method,
    commandId,
    issuedAt,
    expiresAt,
    p.operator ?? null,
    p.reasonCode ?? null,
    p.note ?? null,
  );
  return { id, commandId, issuedAt, expiresAt, deviceId: lock.id };
}

export function markUnlockUsed(id: string, status: 'SUCCESS' | 'FAILED' | 'EXPIRED' = 'SUCCESS') {
  run(`UPDATE unlock_records SET status = ?, used_at = ? WHERE id = ?`, status, now(), id);
}

export function listUnlocks(tenantId: string | null, limit = 50) {
  const w = tenantId ? 'WHERE u.tenant_id = ?' : '';
  const params: any[] = tenantId ? [tenantId, limit] : [limit];
  return all(
    `SELECT u.*, s.name AS store_name, o.platform_order_no
       FROM unlock_records u
       LEFT JOIN stores s ON s.id = u.store_id
       LEFT JOIN orders o ON o.id = u.order_id
       ${w} ORDER BY u.issued_at DESC LIMIT ?`,
    ...params,
  );
}
