// 库存账本：本地库存为事实源，预占 / 扣减 / 回补 / 补货均写流水
import { all, get, run } from '../db.js';
import { httpError, newId, now } from '../util.js';

function storeTenant(storeId: string): string {
  const s = get<{ tenant_id: string }>('SELECT tenant_id FROM stores WHERE id = ?', storeId);
  if (!s) throw httpError(404, '门店不存在');
  return s.tenant_id;
}

function move(storeId: string, skuId: string, type: string, qty: number, orderId: string | null, operator: string, note: string) {
  run(
    `INSERT INTO inventory_movements (id, tenant_id, store_id, sku_id, type, qty, order_id, note, operator, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    newId('mv'),
    storeTenant(storeId),
    storeId,
    skuId,
    type,
    qty,
    orderId,
    note,
    operator,
    now(),
  );
}

export function ensureInventory(storeId: string, skuId: string): void {
  const row = get('SELECT id FROM inventory WHERE store_id = ? AND sku_id = ?', storeId, skuId);
  if (!row) {
    run(
      `INSERT INTO inventory (id, store_id, sku_id, on_hand, reserved, safety, updated_at) VALUES (?,?,?,0,0,5,?)`,
      newId('inv'),
      storeId,
      skuId,
      now(),
    );
  }
}

export function getStock(storeId: string, skuId: string) {
  ensureInventory(storeId, skuId);
  return get<any>('SELECT * FROM inventory WHERE store_id = ? AND sku_id = ?', storeId, skuId)!;
}

export function available(storeId: string, skuId: string): number {
  const s = getStock(storeId, skuId);
  return s.on_hand - s.reserved;
}

export function reserve(storeId: string, skuId: string, qty: number, orderId: string, operator: string): void {
  const s = getStock(storeId, skuId);
  const avail = s.on_hand - s.reserved;
  if (avail < qty) throw httpError(409, `库存不足：可用 ${avail}，需要 ${qty}`);
  run('UPDATE inventory SET reserved = reserved + ?, updated_at = ? WHERE id = ?', qty, now(), s.id);
  move(storeId, skuId, 'RESERVE', qty, orderId, operator, '订单预占');
}

export function release(storeId: string, skuId: string, qty: number, orderId: string, operator: string, note = '取消回补') {
  const s = getStock(storeId, skuId);
  const q = Math.min(qty, s.reserved);
  run('UPDATE inventory SET reserved = reserved - ?, updated_at = ? WHERE id = ?', q, now(), s.id);
  if (q > 0) move(storeId, skuId, 'RELEASE', q, orderId, operator, note);
}

export function deduct(storeId: string, skuId: string, qty: number, orderId: string, operator: string): void {
  const s = getStock(storeId, skuId);
  const newOnHand = s.on_hand - qty;
  const newReserved = Math.max(0, s.reserved - qty);
  run('UPDATE inventory SET on_hand = ?, reserved = ?, updated_at = ? WHERE id = ?', newOnHand, newReserved, now(), s.id);
  move(storeId, skuId, 'DEDUCT', -qty, orderId, operator, '骑手取货扣减');
  if (newOnHand <= s.safety) {
    // 低于安全库存，延迟引入告警（由订单服务在事务外触发时避免循环依赖，这里直接写 alerts 表）
    const t = storeTenant(storeId);
    const dup = get(
      `SELECT id FROM alerts WHERE tenant_id = ? AND type = 'LOW_STOCK' AND status = 'OPEN' AND detail LIKE ?`,
      t,
      `%${skuId}%`,
    );
    if (!dup) {
      run(
        `INSERT INTO alerts (id, tenant_id, store_id, type, level, title, detail, status, created_at)
         VALUES (?,?,?,?,?,?,?, 'OPEN', ?)`,
        newId('al'),
        t,
        storeId,
        'LOW_STOCK',
        'WARN',
        '库存低于安全库存',
        `SKU ${skuId} 在库 ${newOnHand}，安全库存 ${s.safety}，请及时补货`,
        now(),
      );
    }
  }
}

export function inbound(storeId: string, skuId: string, qty: number, operator: string, note = '补货入库'): number {
  if (qty <= 0) throw httpError(400, '补货数量必须大于 0');
  const s = getStock(storeId, skuId);
  run('UPDATE inventory SET on_hand = on_hand + ?, updated_at = ? WHERE id = ?', qty, now(), s.id);
  move(storeId, skuId, 'INBOUND', qty, null, operator, note);
  return s.on_hand + qty;
}

export function listInventory(storeId: string) {
  return all(
    `SELECT i.*, p.name AS sku_name, p.sku_code, p.price_cents
       FROM inventory i JOIN products p ON p.id = i.sku_id
      WHERE i.store_id = ? ORDER BY p.sku_code`,
    storeId,
  );
}

export function listMovements(storeId: string, limit = 50) {
  return all(
    `SELECT m.*, p.name AS sku_name, p.sku_code
       FROM inventory_movements m LEFT JOIN products p ON p.id = m.sku_id
      WHERE m.store_id = ? ORDER BY m.created_at DESC LIMIT ?`,
    storeId,
    limit,
  );
}
