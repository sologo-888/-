// 演示种子数据：一个租户（商家）、一家门店、三类账号、8 个隐私商品、12 个编号货位、设备与钱包
import { config } from './config.js';
import { all, get, run, tx } from './db.js';
import { createUser } from './auth.js';
import { newId, now } from './util.js';
import { allocateOrder, acceptOrder, confirmSlotPickup, createPlatformOrder, packOrder, startPicking, storeOrder } from './services/orders.js';
import { createRecharge, claimReward, getRule, payRecharge, updateRule } from './services/wallet.js';

export const DEMO = {
  tenantId: 't_demo',
  storeId: 's_demo',
  doorToken: 'DOOR-8F3K2A',
  owner: { username: 'owner', password: config.demoPassword },
  picker: { username: 'picker', password: config.demoPassword },
  ops: { username: 'ops', password: config.demoPassword },
};

function advanceToStored(orderId: string, actor: string) {
  acceptOrder(orderId, actor);
  allocateOrder(orderId, actor);
  startPicking(orderId, actor);
  packOrder(orderId, actor);
  storeOrder(orderId, actor);
}

export function seedIfEmpty(): void {
  const count = get<{ c: number }>('SELECT COUNT(*) AS c FROM tenants')!.c;
  if (count > 0) return;

  tx(() => {
    run(`INSERT INTO tenants (id, name, contact, phone, status, created_at) VALUES (?,?,?,?, 'ACTIVE', ?)`,
      DEMO.tenantId, '小贺成人用品店（演示）', '小贺哥', '13800001234', now());
    run(`INSERT INTO stores (id, tenant_id, name, address, door_qr_token, service_phone, status, created_at) VALUES (?,?,?,?,?,?, 'ACTIVE', ?)`,
      DEMO.storeId, DEMO.tenantId, '万达广场店', '示例市朝阳区示例路 88 号 1 层 A-12', DEMO.doorToken, '13800001234', now());
  });

  createUser({ tenantId: DEMO.tenantId, storeId: DEMO.storeId, username: 'owner', password: config.demoPassword, name: '小贺哥（店主）', role: 'OWNER' });
  createUser({ tenantId: DEMO.tenantId, storeId: DEMO.storeId, username: 'picker', password: config.demoPassword, name: '小周（拣货员）', role: 'PICKER' });
  createUser({ tenantId: null, storeId: null, username: 'ops', password: config.demoPassword, name: '平台运营（共享客服）', role: 'OPS' });

  const products: [string, string, string, string, number][] = [
    ['p1', 'SKU-001', '超薄避孕套 12 只装', '避孕套', 3990],
    ['p2', 'SKU-002', '玻尿酸润滑液 50ml', '润滑液', 2990],
    ['p3', 'SKU-003', '震动棒 入门款', '情趣玩具', 8900],
    ['p4', 'SKU-004', '延时喷剂 男士', '男用延时', 5900],
    ['p5', 'SKU-005', '情趣内衣 均码', '情趣内衣', 6900],
    ['p6', 'SKU-006', '飞机杯 经典款', '男用器具', 7900],
    ['p7', 'SKU-007', '验孕棒 2 支装', '检测试纸', 2590],
    ['p8', 'SKU-008', '私处湿巾 80 抽', '清洁护理', 1990],
  ];
  for (const [id, code, name, cat, price] of products) {
    run(
      `INSERT INTO products (id, tenant_id, sku_code, name, category, privacy_flag, medical_flag, price_cents, status, created_at)
       VALUES (?,?,?,?,?,1,?,?,'ON',?)`,
      id, DEMO.tenantId, code, name, cat, id === 'p7' ? 1 : 0, price, now(),
    );
  }

  // 12 个真实风格的三段式编号货位（区-架-位）：一个编号只放一个商品，与美团/饿了么商品货号一一对应
  const bind: Record<string, string> = {
    'G-4-1': 'p1', 'G-4-3': 'p2', 'H-4-12': 'p3', 'H-4-13': 'p4',
    'M-6-12': 'p5', 'G-4-2': 'p6', 'G-4-4': 'p7', 'M-6-11': 'p8',
  };
  const zoneOf: Record<string, string> = { G: 'G 区（靠门）', H: 'H 区（中岛）', M: 'M 区（靠里）' };
  const codes = ['G-4-1', 'G-4-2', 'G-4-3', 'G-4-4', 'H-4-11', 'H-4-12', 'H-4-13', 'H-4-14',
    'M-6-11', 'M-6-12', 'M-6-13', 'M-6-14'];
  for (const c of codes) {
    run(
      `INSERT INTO pickup_slots (id, store_id, code, zone, status, bound_sku_id) VALUES (?,?,?,?, 'FREE', ?)`,
      'slot_' + c.replace(/[^A-Z0-9]/g, '').toLowerCase(), DEMO.storeId, c, zoneOf[c[0]], bind[c] ?? null,
    );
  }

  const stock: Record<string, number> = { p1: 40, p2: 35, p3: 18, p4: 22, p5: 15, p6: 12, p7: 30, p8: 50 };
  for (const [sku, qty] of Object.entries(stock)) {
    run(
      `INSERT INTO inventory (id, store_id, sku_id, on_hand, reserved, safety, updated_at) VALUES (?,?,?,?,0,5,?)`,
      newId('inv'), DEMO.storeId, sku, qty, now(),
    );
  }

  // 设备：1 把店门智能锁
  run(
    `INSERT INTO devices (id, tenant_id, store_id, type, name, sn, status, door_state, battery, last_heartbeat, meta)
     VALUES (?,?,?,?,?,?, 'ONLINE', 'CLOSED', 96, ?, ?)`,
    'dev_lock', DEMO.tenantId, DEMO.storeId, 'LOCK', '店门智能锁', 'LOCK-8F3K2A', now(),
    JSON.stringify({ brand: '演示厂商', model: 'SL-100', protocol: 'MQTT/HTTPS' }),
  );
  // 注：摄像头由商家自行部署，不接入本系统；系统只管理店门智能锁

  // 钱包：期初充值 500 元 + 打赏规则（默认 2 元/单，夜间 22:00–06:00 加 1 元）
  const rc = createRecharge(DEMO.tenantId, 50000, 'BANK');
  payRecharge(rc.id, DEMO.tenantId);
  getRule(DEMO.tenantId);
  updateRule(DEMO.tenantId, { base_cents: 200, night_extra_cents: 100, night_start: '22:00', night_end: '06:00', max_per_order_cents: 500, daily_cap_cents: 5000 });

  // 演示订单
  const o1 = createPlatformOrder({
    platform: 'MEITUAN', platformOrderNo: 'MT20261230001', deliveryOrderNo: 'DLV8842', storeId: DEMO.storeId,
    buyerPhone: '13800003721', receiverName: '王先生', receiverAddress: '示例小区 3 栋 502',
    riderPhone: '13900001111', items: [{ skuId: 'p1', qty: 1 }, { skuId: 'p2', qty: 1 }], source: '美团闪购推单（演示）',
  }).order;
  advanceToStored(o1.id, '小贺哥（店主）');

  createPlatformOrder({
    platform: 'ELEME', platformOrderNo: 'EL20261230002', deliveryOrderNo: 'DLV9903', storeId: DEMO.storeId,
    buyerPhone: '13800005566', receiverName: '李女士', receiverAddress: '示例公寓 2 栋 1103',
    riderPhone: '13900002222', items: [{ skuId: 'p3', qty: 1 }], source: '饿了么推单（演示）',
  });

  // 已完成并已领取打赏的订单
  const o3 = createPlatformOrder({
    platform: 'MEITUAN', platformOrderNo: 'MT20261230003', deliveryOrderNo: 'DLV7714', storeId: DEMO.storeId,
    buyerPhone: '13800008899', receiverName: '张先生', receiverAddress: '示例花园 6 栋 201',
    riderPhone: '13900003333', items: [{ skuId: 'p4', qty: 1 }], source: '美团闪购推单（演示）',
  }).order;
  advanceToStored(o3.id, '小贺哥（店主）');
  const items3 = all<any>('SELECT * FROM order_items WHERE order_id = ?', o3.id);
  confirmSlotPickup(o3.id, items3[0].slot_code, '骑手');
  claimReward(o3.id, 'WECHAT');

  // 已完成、打赏已发放但骑手尚未领取的订单（可用于演示“领取”或“24 小时未领取退回”）
  const o4 = createPlatformOrder({
    platform: 'ELEME', platformOrderNo: 'EL20261230004', deliveryOrderNo: 'DLV6625', storeId: DEMO.storeId,
    buyerPhone: '13800001207', receiverName: '赵女士', receiverAddress: '示例里 9 栋 606',
    riderPhone: '13900004444', items: [{ skuId: 'p5', qty: 1 }], source: '饿了么推单（演示）',
  }).order;
  advanceToStored(o4.id, '小贺哥（店主）');
  const items4 = all<any>('SELECT * FROM order_items WHERE order_id = ?', o4.id);
  confirmSlotPickup(o4.id, items4[0].slot_code, '骑手');
}
