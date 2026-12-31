// API 路由：认证 / 商家端 / 骑手端 / 平台运营端 / 模拟平台推送
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { all, get, run, tx } from '../db.js';
import { login, logout, requireRole, requireUser, type AuthUser } from '../auth.js';
import { httpError, localDay, newId, now } from '../util.js';
import {
  allocateOrder, acceptOrder, cancelOrder, createPlatformOrder, getOrder, getOrderDetail, listOrders,
  packOrder, startPicking, STATUS_LABEL, storeOrder,
} from '../services/orders.js';
import { inbound, listInventory, listMovements } from '../services/inventory.js';
import { createAlert, listAlerts, resolveAlert } from '../services/alerts.js';
import { heartbeat, listDevices, listUnlocks, lockOpen, recordUnlock } from '../services/devices.js';
import {
  confirmPickup, finishPickup, openExitDoor, recordPickupPhoto, riderClaimReward, riderStoreInfo,
  runTimeoutChecks, verifyRider,
} from '../services/rider.js';
import {
  createRecharge, expireRewards, getAccount, getRule, listLedger, listRecharges, listRewards, payRecharge, updateRule, walletSummary,
} from '../services/wallet.js';

function tenantOf(u: AuthUser): string {
  if (!u.tenant_id) throw httpError(403, '当前账号不属于任何商家');
  return u.tenant_id;
}

function dayRange(day = localDay()) {
  const start = new Date(`${day}T00:00:00`).toISOString();
  const end = new Date(new Date(`${day}T00:00:00`).getTime() + 86400000).toISOString();
  return { start, end };
}

function orderNo(platform: string) {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${platform === 'MEITUAN' ? 'MT' : 'EL'}${stamp}${Math.floor(Math.random() * 900 + 100)}`;
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // ======================= 认证 =======================
  app.post('/api/auth/login', async (req) => {
    const b = (req.body || {}) as any;
    return login(String(b.username || '').trim(), String(b.password || ''));
  });

  app.post('/api/auth/logout', async (req) => {
    const h = req.headers['authorization'];
    if (typeof h === 'string' && h.startsWith('Bearer ')) logout(h.slice(7));
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const u = requireUser(req.headers);
    const tenant = u.tenant_id ? get<any>('SELECT * FROM tenants WHERE id = ?', u.tenant_id) : null;
    const store = u.store_id ? get<any>('SELECT * FROM stores WHERE id = ?', u.store_id) : null;
    return { user: u, tenant, store };
  });

  // ======================= 商家端 =======================
  app.get('/api/dashboard', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    const store = u.store_id
      ? get<any>('SELECT * FROM stores WHERE id = ?', u.store_id)
      : get<any>('SELECT * FROM stores WHERE tenant_id = ? LIMIT 1', tenantId);
    const { start, end } = dayRange();
    const byStatus = all<any>('SELECT status, COUNT(*) AS c FROM orders WHERE tenant_id = ? GROUP BY status', tenantId);
    const counts: Record<string, number> = {};
    for (const r of byStatus) counts[r.status] = r.c;
    const todayOrders = get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM orders WHERE tenant_id = ? AND created_at >= ? AND created_at < ?', tenantId, start, end,
    )!.c;
    const todayDone = get<{ c: number; gmv: number }>(
      `SELECT COUNT(*) AS c, COALESCE(SUM(total_cents),0) AS gmv FROM orders
        WHERE tenant_id = ? AND status = 'COMPLETED' AND completed_at >= ? AND completed_at < ?`,
      tenantId, start, end,
    )!;
    const openAlerts = get<{ c: number }>(`SELECT COUNT(*) AS c FROM alerts WHERE tenant_id = ? AND status = 'OPEN'`, tenantId)!.c;
    return {
      tenant: get<any>('SELECT * FROM tenants WHERE id = ?', tenantId),
      store,
      counts,
      today: { orders: todayOrders, completed: todayDone.c, gmv_cents: todayDone.gmv },
      wallet: walletSummary(tenantId),
      alerts_open: openAlerts,
      devices: store ? listDevices(null, store.id) : [],
      recent: listOrders(tenantId, { limit: 6 }),
    };
  });

  app.get('/api/orders', async (req) => {
    const u = requireUser(req.headers);
    const q = (req.query || {}) as any;
    return listOrders(tenantOf(u), { status: q.status, storeId: u.store_id || undefined, limit: Number(q.limit) || 100 });
  });

  app.get('/api/orders/:id', async (req) => {
    const u = requireUser(req.headers);
    const { id } = req.params as any;
    const o = getOrderDetail(id);
    if (u.role !== 'OPS' && o.tenant_id !== u.tenant_id) throw httpError(403, '无权查看该订单');
    return o;
  });

  const orderAction = (action: (id: string, actor: string) => any) => async (req: FastifyRequest) => {
    const u = requireUser(req.headers);
    const { id } = req.params as any;
    const o = getOrder(id);
    if (o.tenant_id !== u.tenant_id) throw httpError(403, '无权操作该订单');
    return action(id, `${u.name}`);
  };

  app.post('/api/orders/:id/accept', orderAction((id, actor) => acceptOrder(id, actor)));
  app.post('/api/orders/:id/allocate', orderAction((id, actor) => allocateOrder(id, actor)));
  app.post('/api/orders/:id/pick', orderAction((id, actor) => startPicking(id, actor)));
  app.post('/api/orders/:id/pack', orderAction((id, actor) => packOrder(id, actor)));
  app.post('/api/orders/:id/store', orderAction((id, actor) => storeOrder(id, actor)));
  app.post('/api/orders/:id/cancel', async (req) => {
    const u = requireUser(req.headers);
    const { id } = req.params as any;
    const o = getOrder(id);
    if (o.tenant_id !== u.tenant_id) throw httpError(403, '无权操作该订单');
    const b = (req.body || {}) as any;
    return cancelOrder(id, u.name, b.reason || '商家取消');
  });

  /** 演示：模拟美团/饿了么推单（生产环境由平台 webhook 推送） */
  app.post('/api/orders/simulate', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    const store = u.store_id
      ? get<any>('SELECT * FROM stores WHERE id = ?', u.store_id)
      : get<any>('SELECT * FROM stores WHERE tenant_id = ? LIMIT 1', tenantId);
    const b = (req.body || {}) as any;
    const platform = b.platform === 'ELEME' ? 'ELEME' : 'MEITUAN';
    let items: { skuId: string; qty: number }[] = Array.isArray(b.items) ? b.items : [];
    if (items.length === 0) {
      // 随机选 1–2 个有库存的商品
      const stock = all<any>(
        `SELECT i.sku_id, (i.on_hand - i.reserved) AS avail FROM inventory i WHERE i.store_id = ? AND i.on_hand - i.reserved > 3`,
        store.id,
      );
      if (stock.length === 0) throw httpError(409, '没有可售库存');
      const pick = stock[Math.floor(Math.random() * stock.length)];
      items = [{ skuId: pick.sku_id, qty: 1 }];
      if (stock.length > 1 && Math.random() < 0.4) {
        const p2 = stock[Math.floor(Math.random() * stock.length)];
        if (p2.sku_id !== pick.sku_id) items.push({ skuId: p2.sku_id, qty: 1 });
      }
    }
    const tail = /^\d{4}$/.test(String(b.phoneTail || '')) ? String(b.phoneTail) : String(Math.floor(1000 + Math.random() * 9000));
    const names = ['王先生', '李女士', '张先生', '赵女士', '陈先生', '刘女士'];
    const deliveryOrderNo = b.deliveryOrderNo
      ? String(b.deliveryOrderNo)
      : 'DLV' + Date.now().toString().slice(-8) + String((Number(tail) + 7) % 10000).padStart(4, '0');
    const res = createPlatformOrder({
      platform,
      platformOrderNo: b.platformOrderNo || orderNo(platform),
      deliveryOrderNo,
      eventId: b.eventId || `evt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      storeId: store.id,
      buyerPhone: '1380000' + tail,
      receiverName: names[Math.floor(Math.random() * names.length)],
      receiverAddress: `示例小区 ${Math.floor(Math.random() * 20) + 1} 栋 ${Math.floor(Math.random() * 30) + 1}0${Math.floor(Math.random() * 9) + 1}`,
      riderPhone: '139' + String(Math.floor(10000000 + Math.random() * 89999999)),
      items,
      source: `${platform === 'MEITUAN' ? '美团闪购' : '饿了么'}推单（模拟）`,
    });
    return res;
  });

  app.get('/api/products', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantId)?.id;
    return all<any>(
      `SELECT p.*, i.on_hand, i.reserved, i.safety,
              (SELECT GROUP_CONCAT(code, ',') FROM pickup_slots s WHERE s.store_id = ? AND s.bound_sku_id = p.id) AS bound_slots
         FROM products p LEFT JOIN inventory i ON i.sku_id = p.id AND i.store_id = ?
        WHERE p.tenant_id = ? ORDER BY p.sku_code`,
      storeId, storeId, tenantId,
    );
  });

  /** 商家新增商品（OWNER）：支持录入真实 SKU、售价、初始库存与安全库存 */
  app.post('/api/products', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OWNER');
    const tenantId = tenantOf(u);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantId)?.id;
    const b = (req.body || {}) as any;
    const skuCode = String(b.skuCode || b.sku_code || '').trim();
    const name = String(b.name || '').trim();
    if (!skuCode || !name) throw httpError(400, 'SKU 编码与商品名称不能为空');
    if (skuCode.length > 40 || name.length > 80) throw httpError(400, 'SKU 编码或商品名称过长');
    if (get<any>('SELECT id FROM products WHERE tenant_id = ? AND sku_code = ?', tenantId, skuCode)) {
      throw httpError(409, `SKU ${skuCode} 已存在`);
    }
    const priceCents = b.priceCents !== undefined ? Math.round(Number(b.priceCents)) : Math.round(Number(b.priceYuan ?? 0) * 100);
    const onHand = Number(b.onHand ?? 0);
    const safety = Number(b.safety ?? 5);
    if (!Number.isInteger(priceCents) || priceCents < 0) throw httpError(400, '售价必须为非负金额');
    if (!Number.isInteger(onHand) || onHand < 0) throw httpError(400, '初始库存必须为非负整数');
    if (!Number.isInteger(safety) || safety < 0) throw httpError(400, '安全库存必须为非负整数');
    const medicalFlag = b.medicalFlag ? 1 : 0;
    const privacyFlag = b.privacyFlag === false ? 0 : 1;
    const id = newId('p');
    tx(() => {
      run(
        `INSERT INTO products (id, tenant_id, sku_code, name, category, privacy_flag, medical_flag, price_cents, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,'ON',?)`,
        id, tenantId, skuCode, name, String(b.category || '').trim() || null, privacyFlag, medicalFlag, priceCents, now(),
      );
      run(
        `INSERT INTO inventory (id, store_id, sku_id, on_hand, reserved, safety, updated_at) VALUES (?,?,?,?,0,?,?)`,
        newId('inv'), storeId, id, onHand, safety, now(),
      );
      if (onHand > 0) {
        run(
          `INSERT INTO inventory_movements (id, tenant_id, store_id, sku_id, type, qty, note, operator, created_at)
           VALUES (?,?,?,?,'INBOUND',?,'新建商品初始库存',?,?)`,
          newId('im'), tenantId, storeId, id, onHand, u.name, now(),
        );
      }
    });
    return get<any>('SELECT * FROM products WHERE id = ?', id);
  });

  /** 商家编辑商品（OWNER）：名称、分类、售价、上下架、医疗器械属性 */
  app.put('/api/products/:id', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OWNER');
    const { id } = req.params as any;
    const p = get<any>('SELECT * FROM products WHERE id = ? AND tenant_id = ?', id, tenantOf(u));
    if (!p) throw httpError(404, '商品不存在');
    const b = (req.body || {}) as any;
    const name = b.name !== undefined ? String(b.name).trim() : p.name;
    if (!name) throw httpError(400, '商品名称不能为空');
    const priceCents = b.priceCents !== undefined ? Math.round(Number(b.priceCents))
      : b.priceYuan !== undefined ? Math.round(Number(b.priceYuan) * 100) : p.price_cents;
    if (!Number.isInteger(priceCents) || priceCents < 0) throw httpError(400, '售价必须为非负金额');
    const status = b.status === 'ON' || b.status === 'OFF' ? b.status : p.status;
    const category = b.category !== undefined ? (String(b.category).trim() || null) : p.category;
    const medicalFlag = b.medicalFlag !== undefined ? (b.medicalFlag ? 1 : 0) : p.medical_flag;
    run(
      `UPDATE products SET name=?, category=?, price_cents=?, status=?, medical_flag=? WHERE id=?`,
      name, category, priceCents, status, medicalFlag, id,
    );
    return get<any>('SELECT * FROM products WHERE id = ?', id);
  });

  /** 商家新增编号货位（OWNER）：便于按门店实际货架编号实测 */
  app.post('/api/slots', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OWNER');
    const tenantId = tenantOf(u);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantId)?.id;
    const b = (req.body || {}) as any;
    const code = String(b.code || '').trim().toUpperCase();
    if (!code || code.length > 20) throw httpError(400, '货位编号不能为空且不超过 20 字符');
    if (get<any>('SELECT id FROM pickup_slots WHERE store_id = ? AND code = ?', storeId, code)) {
      throw httpError(409, `货位 ${code} 已存在`);
    }
    const id = 'slot_' + code.replace(/[^A-Z0-9]/g, '').toLowerCase() + '_' + Date.now().toString(36).slice(-3);
    run(
      `INSERT INTO pickup_slots (id, store_id, code, zone, status, note) VALUES (?,?,?,?,'FREE',?)`,
      id, storeId, code, String(b.zone || '').trim() || null, String(b.note || '').trim() || null,
    );
    return get<any>('SELECT * FROM pickup_slots WHERE id = ?', id);
  });

  app.get('/api/slots', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantId)?.id;
    return all<any>(
      `SELECT s.*, p.name AS sku_name, p.sku_code, o.platform_order_no AS order_no, o.status AS order_status
         FROM pickup_slots s
         LEFT JOIN products p ON p.id = s.bound_sku_id
         LEFT JOIN orders o ON o.id = s.bound_order_id
        WHERE s.store_id = ? ORDER BY s.code`,
      storeId,
    );
  });

  app.post('/api/slots/:id/bind', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    const { id } = req.params as any;
    const b = (req.body || {}) as any;
    const slot = get<any>('SELECT s.*, st.tenant_id FROM pickup_slots s JOIN stores st ON st.id = s.store_id WHERE s.id = ?', id);
    if (!slot || slot.tenant_id !== tenantId) throw httpError(404, '货位不存在');
    if (slot.status === 'BOUND') throw httpError(409, '货位已绑定待取订单，不能修改');
    let skuId: string | null = b.skuId || null;
    if (skuId) {
      const p = get<any>('SELECT * FROM products WHERE id = ? AND tenant_id = ?', skuId, tenantId);
      if (!p) throw httpError(404, '商品不存在');
    }
    run('UPDATE pickup_slots SET bound_sku_id = ? WHERE id = ?', skuId, id);
    return get<any>('SELECT * FROM pickup_slots WHERE id = ?', id);
  });

  app.get('/api/inventory', async (req) => {
    const u = requireUser(req.headers);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantOf(u))?.id;
    return { list: listInventory(storeId), movements: listMovements(storeId, 30) };
  });

  app.post('/api/inventory/:skuId/inbound', async (req) => {
    const u = requireUser(req.headers);
    const storeId = u.store_id || get<any>('SELECT id FROM stores WHERE tenant_id = ? LIMIT 1', tenantOf(u))?.id;
    const { skuId } = req.params as any;
    const b = (req.body || {}) as any;
    const p = get<any>('SELECT * FROM products WHERE id = ? AND tenant_id = ?', skuId, tenantOf(u));
    if (!p) throw httpError(404, '商品不存在');
    const onHand = inbound(storeId, skuId, Number(b.qty), u.name, b.note || '商家补货入库');
    return { skuId, on_hand: onHand };
  });

  app.get('/api/wallet', async (req) => {
    const u = requireUser(req.headers);
    const tenantId = tenantOf(u);
    return {
      account: getAccount(tenantId),
      summary: walletSummary(tenantId),
      ledger: listLedger(tenantId, 100),
      recharges: listRecharges(tenantId, 20),
      rule: getRule(tenantId),
      rewards: listRewards(tenantId, 50),
    };
  });

  app.post('/api/wallet/recharge', async (req) => {
    const u = requireUser(req.headers);
    const b = (req.body || {}) as any;
    return createRecharge(tenantOf(u), Math.round(Number(b.amountCents)), String(b.channel || 'WECHAT'));
  });

  /** 模拟支付机构支付成功回调（生产环境由持牌机构异步通知并验签） */
  app.post('/api/wallet/recharge/:id/pay', async (req) => {
    const u = requireUser(req.headers);
    const { id } = req.params as any;
    return payRecharge(id, tenantOf(u));
  });

  app.put('/api/reward-rules', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OWNER');
    const b = (req.body || {}) as any;
    return updateRule(tenantOf(u), b);
  });

  app.get('/api/alerts', async (req) => {
    const u = requireUser(req.headers);
    return listAlerts(tenantOf(u));
  });

  app.post('/api/alerts/:id/resolve', async (req) => {
    const u = requireUser(req.headers);
    const { id } = req.params as any;
    resolveAlert(id, tenantOf(u));
    return { ok: true };
  });

  app.get('/api/unlocks', async (req) => {
    const u = requireUser(req.headers);
    return listUnlocks(tenantOf(u), 50);
  });

  app.get('/api/devices', async (req) => {
    const u = requireUser(req.headers);
    return listDevices(tenantOf(u), u.store_id || undefined);
  });

  // ======================= 骑手端（公开，凭店门二维码 token） =======================
  app.get('/api/rider/store/:token', async (req) => {
    const { token } = req.params as any;
    return riderStoreInfo(token);
  });

  app.post('/api/rider/verify', async (req) => {
    const b = (req.body || {}) as any;
    return verifyRider({
      storeToken: String(b.storeToken || ''),
      phoneTail: String(b.phoneTail || ''),
      orderSuffix: b.orderSuffix,
      verifyType: b.verifyType,
    });
  });

  app.post('/api/rider/pickup', async (req) => {
    const b = (req.body || {}) as any;
    if (!b.orderId || !b.slotCode) throw httpError(400, '缺少订单或货位编号');
    return confirmPickup(String(b.orderId), String(b.slotCode));
  });

  app.post('/api/rider/pickup-all', async (req) => {
    const b = (req.body || {}) as any;
    if (!b.orderId) throw httpError(400, '缺少订单');
    return finishPickup(String(b.orderId));
  });

  app.post('/api/rider/exit', async (req) => {
    const b = (req.body || {}) as any;
    if (!b.orderId) throw httpError(400, '缺少订单');
    return openExitDoor(String(b.orderId));
  });

  app.post('/api/rider/photo', async (req) => {
    const b = (req.body || {}) as any;
    if (!b.orderId) throw httpError(400, '缺少订单');
    return recordPickupPhoto(String(b.orderId), String(b.fileName || ''), Number(b.sizeBytes) || 0);
  });

  app.post('/api/rider/reward/claim', async (req) => {
    const b = (req.body || {}) as any;
    if (!b.orderId) throw httpError(400, '缺少订单');
    return riderClaimReward(String(b.orderId), String(b.method || 'WECHAT'));
  });

  app.get('/api/rider/order/:orderId', async (req) => {
    const { orderId } = req.params as any;
    const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
    if (!o) throw httpError(404, '订单不存在');
    const items = all<any>('SELECT slot_code, qty, picked_at FROM order_items WHERE order_id = ? ORDER BY slot_code', orderId);
    const rw = get<any>('SELECT * FROM reward_orders WHERE order_id = ?', orderId);
    return {
      orderId,
      status: o.status,
      statusLabel: STATUS_LABEL[o.status],
      guide: items.map((i) => ({ slotCode: i.slot_code, qty: i.qty, picked: !!i.picked_at })),
      reward: rw ? { amount_cents: rw.amount_cents, status: rw.status, expire_at: rw.expire_at } : null,
    };
  });

  // ======================= 平台运营端（共享客服 / 平台管理员） =======================
  app.get('/api/ops/overview', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const { start, end } = dayRange();
    const byStatus = all<any>('SELECT status, COUNT(*) AS c FROM orders GROUP BY status');
    const counts: Record<string, number> = {};
    for (const r of byStatus) counts[r.status] = r.c;
    const today = get<any>(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END),0) AS completed,
              COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN total_cents ELSE 0 END),0) AS gmv
         FROM orders WHERE created_at >= ? AND created_at < ?`,
      start, end,
    );
    const walletTotal = get<{ s: number }>('SELECT COALESCE(SUM(balance_cents),0) AS s FROM wallet_accounts')!.s;
    const rewardToday = get<any>(
      `SELECT COALESCE(SUM(CASE WHEN type='REWARD' THEN -amount_cents ELSE 0 END),0) AS issued,
              COALESCE(SUM(CASE WHEN type='REWARD_REFUND' THEN amount_cents ELSE 0 END),0) AS refunded,
              COALESCE(SUM(CASE WHEN type='RECHARGE' THEN amount_cents ELSE 0 END),0) AS recharged
         FROM wallet_ledger WHERE created_at >= ? AND created_at < ?`,
      start, end,
    );
    return {
      tenants: get<{ c: number }>('SELECT COUNT(*) AS c FROM tenants')!.c,
      stores: get<{ c: number }>('SELECT COUNT(*) AS c FROM stores')!.c,
      counts,
      today: { orders: today.orders, completed: today.completed, gmv_cents: today.gmv },
      wallet_total_cents: walletTotal,
      reward_today: { issued_cents: rewardToday.issued, refunded_cents: rewardToday.refunded, recharged_cents: rewardToday.recharged },
      alerts_open: get<{ c: number }>(`SELECT COUNT(*) AS c FROM alerts WHERE status = 'OPEN'`)!.c,
      devices_offline: get<{ c: number }>(`SELECT COUNT(*) AS c FROM devices WHERE status != 'ONLINE'`)!.c,
    };
  });

  app.get('/api/ops/tenants', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const { start, end } = dayRange();
    return all<any>(
      `SELECT t.*, s.id AS store_id, s.name AS store_name, s.address AS store_address, s.door_qr_token,
              (SELECT balance_cents FROM wallet_accounts w WHERE w.tenant_id = t.id) AS balance_cents,
              (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = t.id AND o.created_at >= ? AND o.created_at < ?) AS today_orders,
              (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = t.id AND o.status = 'STORED') AS stored_orders
         FROM tenants t LEFT JOIN stores s ON s.tenant_id = t.id ORDER BY t.created_at`,
      start, end,
    );
  });

  app.get('/api/ops/orders', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const q = (req.query || {}) as any;
    return listOrders(null, { status: q.status, limit: Number(q.limit) || 100 });
  });

  app.get('/api/ops/rewards', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return listRewards(null, 100);
  });

  app.post('/api/ops/rewards/run-expiry', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return expireRewards();
  });

  app.post('/api/ops/remote-unlock', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const b = (req.body || {}) as any;
    const store = get<any>('SELECT * FROM stores WHERE id = ?', String(b.storeId || ''));
    if (!store) throw httpError(404, '门店不存在');
    const reason = String(b.reasonCode || 'RIDER_VERIFY_FAILED');
    const rec = recordUnlock({
      tenantId: store.tenant_id,
      storeId: store.id,
      method: 'REMOTE',
      operator: u.name,
      reasonCode: reason,
      note: b.note || '运营远程开门（骑手核验失败/扫码失败/门卡住）',
      ttlSeconds: 30,
    });
    lockOpen(store.id);
    run(`UPDATE unlock_records SET status = 'SUCCESS', used_at = ? WHERE id = ?`, now(), rec.id);
    createAlert({
      tenantId: store.tenant_id,
      storeId: store.id,
      type: 'REMOTE_UNLOCK',
      level: 'INFO',
      title: '运营远程开门',
      detail: `${u.name} 远程开门，原因码 ${reason}，指令 ${rec.commandId}`,
    });
    return { ok: true, commandId: rec.commandId, expiresAt: rec.expiresAt };
  });

  app.get('/api/ops/alerts', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return listAlerts(null);
  });

  app.post('/api/ops/alerts/:id/resolve', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const { id } = req.params as any;
    resolveAlert(id, null);
    return { ok: true };
  });

  app.get('/api/ops/devices', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return all<any>(
      `SELECT d.*, s.name AS store_name, t.name AS tenant_name FROM devices d
         LEFT JOIN stores s ON s.id = d.store_id LEFT JOIN tenants t ON t.id = d.tenant_id ORDER BY d.store_id, d.type DESC`,
    );
  });

  app.post('/api/ops/devices/:id/heartbeat', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const { id } = req.params as any;
    const b = (req.body || {}) as any;
    heartbeat(id, b.status === 'OFFLINE' ? 'OFFLINE' : 'ONLINE', b.battery);
    return get<any>('SELECT * FROM devices WHERE id = ?', id);
  });

  app.get('/api/ops/unlocks', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return listUnlocks(null, 100);
  });

  app.post('/api/ops/run-checks', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    return runTimeoutChecks();
  });

  /** 日终对账（按本地日）：充值、打赏、退回、订单、余额 */
  app.get('/api/ops/reconciliation', async (req) => {
    const u = requireUser(req.headers);
    requireRole(u, 'OPS');
    const q = (req.query || {}) as any;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(q.day || '')) ? String(q.day) : localDay();
    const { start, end } = dayRange(day);
    const tenants = all<any>('SELECT id, name FROM tenants');
    const rows = tenants.map((t) => {
      const l = get<any>(
        `SELECT COALESCE(SUM(CASE WHEN type='RECHARGE' THEN amount_cents ELSE 0 END),0) AS recharge,
                COALESCE(SUM(CASE WHEN type='REWARD' THEN -amount_cents ELSE 0 END),0) AS reward,
                COALESCE(SUM(CASE WHEN type='REWARD_REFUND' THEN amount_cents ELSE 0 END),0) AS refund
           FROM wallet_ledger WHERE tenant_id = ? AND created_at >= ? AND created_at < ?`,
        t.id, start, end,
      );
      const o = get<any>(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END),0) AS completed,
                COALESCE(SUM(CASE WHEN status='COMPLETED' THEN total_cents ELSE 0 END),0) AS gmv,
                COALESCE(SUM(CASE WHEN status='CANCELLED' THEN 1 ELSE 0 END),0) AS cancelled
           FROM orders WHERE tenant_id = ? AND created_at >= ? AND created_at < ?`,
        t.id, start, end,
      );
      const r = get<any>(
        `SELECT COALESCE(SUM(CASE WHEN status='CLAIMED' THEN 1 ELSE 0 END),0) AS claimed_cnt,
                COALESCE(SUM(CASE WHEN status='ISSUED' THEN 1 ELSE 0 END),0) AS pending_cnt,
                COALESCE(SUM(CASE WHEN status='REFUNDED' THEN 1 ELSE 0 END),0) AS refunded_cnt,
                COALESCE(SUM(CASE WHEN status IN ('CLAIMED','ISSUED') THEN amount_cents ELSE 0 END),0) AS out_cents
           FROM reward_orders WHERE tenant_id = ? AND issued_at >= ? AND issued_at < ?`,
        t.id, start, end,
      );
      const acc = get<any>('SELECT balance_cents FROM wallet_accounts WHERE tenant_id = ?', t.id);
      return {
        tenant_id: t.id,
        tenant_name: t.name,
        orders_total: o.total,
        orders_completed: o.completed,
        orders_cancelled: o.cancelled,
        gmv_cents: o.gmv,
        recharge_cents: l.recharge,
        reward_cents: l.reward,
        reward_refund_cents: l.refund,
        reward_claimed_cnt: r.claimed_cnt,
        reward_pending_cnt: r.pending_cnt,
        reward_refunded_cnt: r.refunded_cnt,
        reward_out_cents: r.out_cents,
        balance_cents: acc?.balance_cents ?? 0,
      };
    });
    return { day, rows };
  });

  // ======================= 模拟平台 Webhook（生产环境需按平台规则验签） =======================
  app.post('/api/platform/webhook/:platform', async (req) => {
    const { platform } = req.params as any;
    const b = (req.body || {}) as any;
    const p = String(platform).toUpperCase() === 'ELEME' ? 'ELEME' : 'MEITUAN';
    const res = createPlatformOrder({
      platform: p,
      platformOrderNo: String(b.order_id || b.orderId || ''),
      deliveryOrderNo: b.delivery_order_no || b.deliveryOrderNo,
      eventId: b.event_id || b.eventId,
      storeId: String(b.store_id || b.storeId || ''),
      buyerPhone: String(b.buyer_phone || b.buyerPhone || ''),
      buyerPhoneTail: b.buyer_phone_tail,
      receiverName: b.receiver_name,
      receiverAddress: b.receiver_address,
      riderPhone: b.rider_phone,
      items: (b.items || []).map((i: any) => ({ skuId: i.sku_id || i.skuId, qty: i.qty })),
      source: `${p === 'MEITUAN' ? '美团闪购' : '饿了么'}平台推送`,
    });
    return { ok: true, orderId: res.order.id, duplicated: res.duplicated };
  });
}
