// 订单领域服务：平台推单（幂等）→ 接单 → 分配货位与预占库存 → 拣货 → 隐私打包 → 上架 → 骑手取货 → 完成 / 取消
import { all, get, run, tx } from '../db.js';
import { httpError, newId, now } from '../util.js';
import { deduct, release, reserve } from './inventory.js';
import { issueReward } from './wallet.js';

export type OrderStatus =
  | 'PENDING_ACCEPT'
  | 'ACCEPTED'
  | 'ALLOCATED'
  | 'PICKING'
  | 'PACKED'
  | 'STORED'
  | 'PICKED_UP'
  | 'COMPLETED'
  | 'CANCELLED';

export const STATUS_LABEL: Record<string, string> = {
  PENDING_ACCEPT: '待接单',
  ACCEPTED: '已接单',
  ALLOCATED: '已分配货位',
  PICKING: '备货中',
  PACKED: '已打包',
  STORED: '待取件',
  PICKED_UP: '已取货',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

export const PLATFORM_LABEL: Record<string, string> = {
  MEITUAN: '美团闪购',
  ELEME: '饿了么',
};

const CANCELABLE: OrderStatus[] = ['PENDING_ACCEPT', 'ACCEPTED', 'ALLOCATED', 'PICKING', 'PACKED', 'STORED'];

function addEvent(orderId: string, type: string, actor: string, note = '') {
  run(
    `INSERT INTO order_events (id, order_id, type, actor, note, created_at) VALUES (?,?,?,?,?,?)`,
    newId('ev'),
    orderId,
    type,
    actor,
    note,
    now(),
  );
}

export function recordOrderEvent(orderId: string, type: string, actor: string, note = '') {
  addEvent(orderId, type, actor, note);
}

export function getOrder(orderId: string) {
  const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
  if (!o) throw httpError(404, '订单不存在');
  return o;
}

/** 平台推单 / 拉单补偿：以 (platform, platform_order_no) 与 (platform, event_id) 双唯一约束保证幂等 */
export function createPlatformOrder(input: {
  platform: 'MEITUAN' | 'ELEME';
  platformOrderNo: string;
  deliveryOrderNo?: string;
  eventId?: string;
  storeId: string;
  buyerPhone: string;
  buyerPhoneTail?: string;
  receiverName?: string;
  receiverAddress?: string;
  riderPhone?: string;
  items: { skuId: string; qty: number }[];
  source?: string;
}) {
  if (!['MEITUAN', 'ELEME'].includes(input.platform)) throw httpError(400, '不支持的平台');
  if (!input.platformOrderNo) throw httpError(400, '缺少平台订单号');
  if (!Array.isArray(input.items) || input.items.length === 0) throw httpError(400, '订单商品不能为空');
  const store = get<any>('SELECT * FROM stores WHERE id = ?', input.storeId);
  if (!store) throw httpError(404, '门店不存在');
  const phoneTail = (input.buyerPhoneTail || (input.buyerPhone || '').replace(/\D/g, '').slice(-4)).slice(-4);
  if (!/^\d{4}$/.test(phoneTail)) throw httpError(400, '买家手机号尾号应为 4 位数字');

  return tx(() => {
    const exist = get<any>(
      'SELECT * FROM orders WHERE platform = ? AND platform_order_no = ?',
      input.platform,
      input.platformOrderNo,
    );
    if (exist) return { order: exist, duplicated: true };

    const eventId = input.eventId || `${input.platform}:${input.platformOrderNo}:CREATE`;
    const dupEvent = get<any>('SELECT id FROM platform_events WHERE platform = ? AND event_id = ?', input.platform, eventId);
    if (dupEvent) {
      const o = get<any>('SELECT * FROM orders WHERE platform = ? AND platform_order_no = ?', input.platform, input.platformOrderNo);
      return { order: o, duplicated: true };
    }
    run(
      `INSERT INTO platform_events (id, platform, event_id, order_no, type, payload, status, received_at)
       VALUES (?,?,?,?, 'ORDER_CREATE', ?, 'PROCESSED', ?)`,
      newId('pe'),
      input.platform,
      eventId,
      input.platformOrderNo,
      JSON.stringify(input),
      now(),
    );

    const id = newId('od');
    let total = 0;
    const items: { skuId: string; name: string; qty: number; price: number }[] = [];
    for (const it of input.items) {
      const p = get<any>('SELECT * FROM products WHERE id = ? AND tenant_id = ?', it.skuId, store.tenant_id);
      if (!p) throw httpError(400, `商品不存在或不属于该租户：${it.skuId}`);
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty <= 0) throw httpError(400, '商品数量必须为正整数');
      total += p.price_cents * qty;
      items.push({ skuId: p.id, name: p.name, qty, price: p.price_cents });
    }
    run(
      `INSERT INTO orders (id, tenant_id, store_id, platform, platform_order_no, delivery_order_no, status, buyer_phone_tail, buyer_phone,
         receiver_name, receiver_address, total_cents, privacy_required, reward_cents, reward_status, rider_phone, created_at)
       VALUES (?,?,?,?,?,?, 'PENDING_ACCEPT', ?,?,?,?,?,1,0,'NONE',?,?)`,
      id,
      store.tenant_id,
      store.id,
      input.platform,
      input.platformOrderNo,
      input.deliveryOrderNo || null,
      phoneTail,
      input.buyerPhone || null,
      input.receiverName || null,
      input.receiverAddress || null,
      total,
      input.riderPhone || null,
      now(),
    );
    for (const it of items) {
      run(
        `INSERT INTO order_items (id, order_id, sku_id, sku_name, qty, price_cents) VALUES (?,?,?,?,?,?)`,
        newId('oi'),
        id,
        it.skuId,
        it.name,
        it.qty,
        it.price,
      );
    }
    addEvent(id, 'CREATED', input.source || `${input.platform} 推单`, `平台订单 ${input.platformOrderNo}，共 ${items.reduce((s, i) => s + i.qty, 0)} 件`);
    return { order: getOrder(id), duplicated: false };
  });
}

function assertStatus(o: any, expected: OrderStatus | OrderStatus[], action: string) {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(o.status)) {
    throw httpError(409, `订单当前状态为「${STATUS_LABEL[o.status] || o.status}」，不能执行「${action}」`);
  }
}

export function acceptOrder(orderId: string, actor: string) {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'PENDING_ACCEPT', '接单');
    run(`UPDATE orders SET status = 'ACCEPTED', accepted_at = ? WHERE id = ?`, now(), orderId);
    addEvent(orderId, 'ACCEPTED', actor, '商家已接单并确认库存');
    return getOrder(orderId);
  });
}

function freeSlotFor(storeId: string, skuId: string, orderId: string) {
  // 1) 优先该商品固定绑定的空闲货位；2) 其次任意未绑定商品的空闲货位
  let s = get<any>(
    `SELECT * FROM pickup_slots WHERE store_id = ? AND bound_sku_id = ? AND status = 'FREE' ORDER BY code LIMIT 1`,
    storeId,
    skuId,
  );
  if (!s) {
    s = get<any>(
      `SELECT * FROM pickup_slots WHERE store_id = ? AND bound_sku_id IS NULL AND status = 'FREE' ORDER BY code LIMIT 1`,
      storeId,
    );
  }
  if (!s) throw httpError(409, `取货区没有空闲货位，无法为订单 ${orderId} 分配货位`);
  return s;
}

export function allocateOrder(orderId: string, actor: string) {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'ACCEPTED', '分配货位与预占库存');
    const items = all<any>('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId);
    // 先校验全部库存，再统一预占，避免部分成功
    for (const it of items) {
      const inv = get<any>('SELECT * FROM inventory WHERE store_id = ? AND sku_id = ?', o.store_id, it.sku_id);
      const avail = (inv?.on_hand ?? 0) - (inv?.reserved ?? 0);
      if (avail < it.qty) throw httpError(409, `库存不足：${it.sku_name} 可用 ${avail}，需要 ${it.qty}`);
    }
    for (const it of items) {
      const slot = freeSlotFor(o.store_id, it.sku_id, orderId);
      run(`UPDATE pickup_slots SET status = 'BOUND', bound_order_id = ? WHERE id = ?`, orderId, slot.id);
      run(`UPDATE order_items SET slot_code = ?, slot_id = ? WHERE id = ?`, slot.code, slot.id, it.id);
      reserve(o.store_id, it.sku_id, it.qty, orderId, actor);
    }
    run(`UPDATE orders SET status = 'ALLOCATED', allocated_at = ? WHERE id = ?`, now(), orderId);
    const guide = items
      .map((it) => {
        const s = get<any>('SELECT code FROM pickup_slots WHERE id = (SELECT slot_id FROM order_items WHERE id = ?)', it.id);
        return `${s?.code}×${it.qty}`;
      })
      .join('、');
    addEvent(orderId, 'ALLOCATED', actor, `已预占库存并分配货位：${guide}`);
    return getOrder(orderId);
  });
}

export function startPicking(orderId: string, actor: string) {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'ALLOCATED', '开始备货');
    run(`UPDATE orders SET status = 'PICKING', picking_at = ? WHERE id = ?`, now(), orderId);
    addEvent(orderId, 'PICKING', actor, '开始拣货');
    return getOrder(orderId);
  });
}

export function packOrder(orderId: string, actor: string, note = '隐私包装完成，已返图') {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'PICKING', '打包完成');
    run(`UPDATE orders SET status = 'PACKED', packed_at = ? WHERE id = ?`, now(), orderId);
    addEvent(orderId, 'PACKED', actor, note);
    return getOrder(orderId);
  });
}

export function storeOrder(orderId: string, actor: string) {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'PACKED', '上架到货位');
    run(`UPDATE orders SET status = 'STORED', stored_at = ? WHERE id = ?`, now(), orderId);
    addEvent(orderId, 'STORED', actor, '包裹已上架到编号货位，货位指引已发布，等待骑手扫码进店');
    return getOrder(orderId);
  });
}

/** 骑手逐位取货确认：全部货位确认后完成取货、扣减库存、释放货位、自动发放打赏 */
export function confirmSlotPickup(orderId: string, slotCode: string, actor: string) {
  return tx(() => {
    const o = getOrder(orderId);
    assertStatus(o, 'STORED', '取货确认');
    const items = all<any>('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId);
    const item = items.find((i) => i.slot_code === slotCode);
    if (!item) throw httpError(400, `订单没有货位 ${slotCode}`);
    if (item.picked_at) throw httpError(409, `货位 ${slotCode} 已确认取货`);
    run(`UPDATE order_items SET picked_at = ? WHERE id = ?`, now(), item.id);
    const remain = items.filter((i) => !i.picked_at && i.id !== item.id);
    if (remain.length > 0) {
      return { done: false, remaining: remain.map((i) => i.slot_code), order: getOrder(orderId) };
    }
    // 全部确认：订单转 PICKED_UP → 自动 COMPLETED
    const t = now();
    for (const it of items) deduct(o.store_id, it.sku_id, it.qty, orderId, actor);
    for (const it of items) {
      if (it.slot_id) {
        run(`UPDATE pickup_slots SET status = 'FREE', bound_order_id = NULL WHERE id = ?`, it.slot_id);
      }
    }
    run(`UPDATE orders SET status = 'COMPLETED', picked_up_at = ?, completed_at = ? WHERE id = ?`, t, t, orderId);
    addEvent(orderId, 'PICKED_UP', actor, `骑手已按货位取货：${items.map((i) => i.slot_code).join('、')}；关门离店`);
    addEvent(orderId, 'COMPLETED', 'SYSTEM', '订单完成，同步平台配送状态，扣减在库');
    const reward = issueReward(o);
    return { done: true, remaining: [], order: getOrder(orderId), reward };
  });
}

export function cancelOrder(orderId: string, actor: string, reason = '商家取消') {
  return tx(() => {
    const o = getOrder(orderId);
    if (!CANCELABLE.includes(o.status)) {
      throw httpError(409, `订单当前状态为「${STATUS_LABEL[o.status] || o.status}」，不能取消`);
    }
    const items = all<any>('SELECT * FROM order_items WHERE order_id = ?', orderId);
    if (o.status !== 'PENDING_ACCEPT' && o.status !== 'ACCEPTED') {
      for (const it of items) {
        release(o.store_id, it.sku_id, it.qty, orderId, actor, '订单取消，释放预占');
        if (it.slot_id) run(`UPDATE pickup_slots SET status = 'FREE', bound_order_id = NULL WHERE id = ?`, it.slot_id);
      }
    }
    run(
      `UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, cancel_reason = ? WHERE id = ?`,
      now(),
      reason,
      orderId,
    );
    addEvent(orderId, 'CANCELLED', actor, `取消原因：${reason}；已释放预占库存与货位`);
    return getOrder(orderId);
  });
}

export function listOrders(tenantId: string | null, q: { status?: string; storeId?: string; limit?: number } = {}) {
  const where: string[] = [];
  const params: any[] = [];
  if (tenantId) {
    where.push('o.tenant_id = ?');
    params.push(tenantId);
  }
  if (q.status) {
    const st = q.status.split(',').filter(Boolean);
    where.push(`o.status IN (${st.map(() => '?').join(',')})`);
    params.push(...st);
  }
  if (q.storeId) {
    where.push('o.store_id = ?');
    params.push(q.storeId);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const rows = all<any>(
    `SELECT o.*, s.name AS store_name, t.name AS tenant_name,
            (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_kinds,
            (SELECT COALESCE(SUM(i.qty),0) FROM order_items i WHERE i.order_id = o.id) AS item_qty,
            (SELECT GROUP_CONCAT(i.slot_code, ',') FROM order_items i WHERE i.order_id = o.id) AS slot_codes
       FROM orders o
       LEFT JOIN stores s ON s.id = o.store_id
       LEFT JOIN tenants t ON t.id = o.tenant_id
       ${w}
      ORDER BY o.created_at DESC LIMIT ?`,
    ...params,
    q.limit ?? 100,
  );
  return rows;
}

export function getOrderDetail(orderId: string) {
  const o = getOrder(orderId);
  const store = get<any>('SELECT * FROM stores WHERE id = ?', o.store_id);
  const tenant = get<any>('SELECT * FROM tenants WHERE id = ?', o.tenant_id);
  const items = all<any>('SELECT * FROM order_items WHERE order_id = ? ORDER BY slot_code', orderId);
  const events = all<any>('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, id', orderId);
  const reward = get<any>('SELECT * FROM reward_orders WHERE order_id = ?', orderId) ?? null;
  const unlocks = all<any>('SELECT * FROM unlock_records WHERE order_id = ? ORDER BY issued_at DESC', orderId);
  return {
    ...o,
    status_label: STATUS_LABEL[o.status] || o.status,
    platform_label: PLATFORM_LABEL[o.platform] || o.platform,
    store_name: store?.name,
    store_address: store?.address,
    door_qr_token: store?.door_qr_token,
    tenant_name: tenant?.name,
    items,
    events,
    reward,
    unlocks,
  };
}
