// 骑手取货：扫店门码 → 买家手机尾号核验 → 30 秒单次开门 → 按编号货位取货确认 → 关门 → 自动打赏
import { all, get, run, tx } from '../db.js';
import { addMinutes, httpError, last4, localDay, now } from '../util.js';
import { createAlert } from './alerts.js';
import { listDevices, lockClose, lockOpen, markUnlockUsed, recordUnlock } from './devices.js';
import { confirmSlotPickup, recordOrderEvent, STATUS_LABEL } from './orders.js';
import { claimReward, computeReward, rewardByOrder } from './wallet.js';

export function storeByToken(token: string) {
  const s = get<any>('SELECT * FROM stores WHERE door_qr_token = ? AND status = ?', token, 'ACTIVE');
  if (!s) throw httpError(404, '门店二维码无效或门店已停用');
  return s;
}

function maskOrderNo(no: string): string {
  if (!no) return '';
  if (no.length <= 6) return no.slice(0, 2) + '****';
  return no.slice(0, 4) + '****' + no.slice(-2);
}

/** 平台单号标识，如「美团闪购—#9号单」：按门店当日订单顺序编号，便于骑手与平台核对 */
function orderBadgeOf(o: any): string {
  const platformName = o.platform === 'MEITUAN' ? '美团闪购' : '饿了么';
  const start = new Date(`${localDay(new Date(o.created_at))}T00:00:00`).toISOString();
  const seq = get<{ c: number }>(
    `SELECT COUNT(*) AS c FROM orders WHERE store_id = ? AND created_at >= ? AND created_at <= ?`,
    o.store_id, start, o.created_at,
  )!.c;
  return `${platformName}—#${Math.max(1, seq)}号单`;
}

export function riderStoreInfo(token: string) {
  const s = storeByToken(token);
  const waiting = get<{ c: number }>(`SELECT COUNT(*) AS c FROM orders WHERE store_id = ? AND status = 'STORED'`, s.id)!.c;
  const devices = listDevices(null, s.id).map((d: any) => ({
    type: d.type,
    name: d.name,
    status: d.status,
    door_state: d.door_state,
    battery: d.battery,
  }));
  return {
    storeId: s.id,
    storeName: s.name,
    address: s.address,
    servicePhone: s.service_phone || null,
    waitingOrders: waiting,
    devices,
  };
}

function guideOf(orderId: string) {
  const items = all<any>('SELECT slot_code, qty, picked_at FROM order_items WHERE order_id = ? ORDER BY slot_code', orderId);
  return items.map((i) => ({ slotCode: i.slot_code, qty: i.qty, picked: !!i.picked_at }));
}

function rewardInfo(orderId: string) {
  const rw = rewardByOrder(orderId);
  if (!rw) return null;
  return {
    id: rw.id,
    amount_cents: rw.amount_cents,
    status: rw.status,
    expire_at: rw.expire_at,
    claim_method: rw.claim_method,
    claimed_at: rw.claimed_at,
  };
}

/** 取货前预告：与取货完成后 computeReward 的实际发放口径一致（基础＋夜间加价、单笔上限、日封顶） */
export function expectedRewardOf(tenantId: string) {
  const { amount, parts } = computeReward(tenantId);
  return { amount_cents: amount, parts };
}

/** 四种可核验的后四位：收货人手机号 / 平台订单号 / 配送单号 / 骑手手机号 */
export const VERIFY_LABELS = {
  BUYER_PHONE: '收货人手机号后四位',
  PLATFORM_ORDER: '平台订单号后四位',
  DELIVERY_ORDER: '配送单号后四位',
  RIDER_PHONE: '骑手手机号后四位',
} as const;
export type VerifyType = keyof typeof VERIFY_LABELS;

function matchesOf(o: any, code: string): VerifyType[] {
  const hits: VerifyType[] = [];
  if (last4(o.buyer_phone_tail || o.buyer_phone || '') === code) hits.push('BUYER_PHONE');
  if (last4(o.platform_order_no || '') === code) hits.push('PLATFORM_ORDER');
  if (o.delivery_order_no && last4(o.delivery_order_no) === code) hits.push('DELIVERY_ORDER');
  if (o.rider_phone && last4(o.rider_phone) === code) hits.push('RIDER_PHONE');
  return hits;
}

/** 骑手在取货页提交 4 位核验码（四种任一匹配；多单命中时需补充另一种后四位） */
export function verifyRider(input: { storeToken: string; phoneTail: string; orderSuffix?: string; verifyType?: VerifyType | 'ANY' }) {
  const store = storeByToken(input.storeToken);
  const code = String(input.phoneTail || '').trim();
  if (!/^\d{4}$/.test(code)) throw httpError(400, '请输入 4 位数字（手机尾号或订单号后四位）');
  const want = input.verifyType && input.verifyType !== 'ANY' ? input.verifyType : null;
  if (want && !(want in VERIFY_LABELS)) throw httpError(400, '不支持的核验方式');
  return tx(() => {
    let candidates = all<any>(
      `SELECT * FROM orders WHERE store_id = ? AND status = 'STORED' ORDER BY stored_at`,
      store.id,
    ).filter((o) => {
      const hits = matchesOf(o, code);
      return want ? hits.includes(want) : hits.length > 0;
    });
    if (candidates.length === 0) {
      throw httpError(404, '没有找到匹配的待取订单：可输入收货人手机号后四位 / 平台订单后四位 / 配送单号后四位 / 骑手手机号后四位，或确认商品已上架');
    }
    const suffix = String(input.orderSuffix || '').trim();
    if (candidates.length > 1) {
      if (!suffix) return { needSuffix: true as const, count: candidates.length, hint: '同一核验码匹配多个待取订单，请再输入该订单的另一种后四位以区分' };
      if (!/^\d{4}$/.test(suffix)) throw httpError(400, '补充核验码应为 4 位数字');
      candidates = candidates.filter((o) => matchesOf(o, suffix).length > 0);
      if (candidates.length === 0) throw httpError(404, '补充的后四位与上述待取订单均不匹配，请联系商家');
      if (candidates.length > 1) return { needSuffix: true as const, count: candidates.length, hint: '仍无法唯一确定订单，请换一种后四位再试' };
    }
    const o = candidates[0];
    const hitTypes = matchesOf(o, code);
    const matchType: VerifyType = want || hitTypes[0];
    const matchLabel = VERIFY_LABELS[matchType];
    // 30 秒内单次有效的开门指令
    const rec = recordUnlock({
      tenantId: o.tenant_id,
      storeId: store.id,
      orderId: o.id,
      phoneTail: code,
      method: 'QR_TAIL',
      note: `核验方式：${matchLabel}（命中 ${hitTypes.map((t) => VERIFY_LABELS[t]).join('、')}）`,
      ttlSeconds: 30,
    });
    lockOpen(store.id);
    markUnlockUsed(rec.id, 'SUCCESS');
    const enteredAt = now();
    run(`UPDATE orders SET entered_at = ? WHERE id = ?`, enteredAt, o.id);
    recordOrderEvent(o.id, 'ENTERED', '骑手', `扫店门码＋${matchLabel} ${code} 核验通过，店门已开（指令 ${rec.commandId}，30 秒内单次有效）`);
    return {
      needSuffix: false as const,
      orderId: o.id,
      storeName: store.name,
      servicePhone: store.service_phone || null,
      orderBadge: orderBadgeOf(o),
      maskedOrderNo: maskOrderNo(o.platform_order_no),
      platform: o.platform,
      matchType,
      matchLabel,
      guide: guideOf(o.id),
      reward: rewardInfo(o.id),
      expectedReward: expectedRewardOf(o.tenant_id),
      reward_cents: o.reward_cents,
      reward_status: o.reward_status,
      unlock: { commandId: rec.commandId, issuedAt: rec.issuedAt, expiresAt: rec.expiresAt, ttlSeconds: 30 },
      enteredAt,
      inStoreDeadline: addMinutes(enteredAt, 3),
    };
  });
}

/** 骑手在店内按货位逐位确认取货 */
export function confirmPickup(orderId: string, slotCode: string) {
  return tx(() => {
    const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
    if (!o) throw httpError(404, '订单不存在');
    const res = confirmSlotPickup(orderId, slotCode, '骑手');
    if (res.done) {
      lockClose(o.store_id);
      recordOrderEvent(orderId, 'DOOR_CLOSED', '设备', '店门已关闭并自动上锁');
    }
    return {
      done: res.done,
      remaining: res.remaining,
      guide: guideOf(orderId),
      orderStatus: res.order.status,
      statusLabel: STATUS_LABEL[res.order.status],
      reward: rewardInfo(orderId),
    };
  });
}

/** 一键取货完成：批量确认全部货位（逐位 confirmPickup 仍保留为严格模式） */
export function finishPickup(orderId: string) {
  return tx(() => {
    const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
    if (!o) throw httpError(404, '订单不存在');
    if (o.status === 'STORED') {
      const pending = all<any>(
        'SELECT slot_code FROM order_items WHERE order_id = ? AND picked_at IS NULL ORDER BY slot_code',
        orderId,
      );
      for (const it of pending) confirmSlotPickup(orderId, it.slot_code, '骑手');
      recordOrderEvent(orderId, 'PICKUP_CONFIRMED_ALL', '骑手', `一键确认全部 ${pending.length} 个货位取货完成`);
      lockClose(o.store_id);
      recordOrderEvent(orderId, 'DOOR_CLOSED', '设备', '取货完成，店门已关闭并自动上锁');
    }
    const cur = get<any>('SELECT * FROM orders WHERE id = ?', orderId)!;
    return {
      done: cur.status === 'COMPLETED',
      remaining: [],
      guide: guideOf(orderId),
      orderStatus: cur.status,
      statusLabel: STATUS_LABEL[cur.status],
      reward: rewardInfo(orderId),
    };
  });
}

/** 开门离店：取货完成后再下发一次 30 秒单次有效的离店开门指令 */
export function openExitDoor(orderId: string) {
  const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
  if (!o) throw httpError(404, '订单不存在');
  if (!['COMPLETED', 'PICKED_UP'].includes(o.status)) {
    throw httpError(409, '订单尚未完成取货，不能开门离店');
  }
  const rec = recordUnlock({
    tenantId: o.tenant_id,
    storeId: o.store_id,
    orderId: o.id,
    method: 'EXIT',
    note: '骑手取货完成后申请开门离店（30 秒单次有效，出门后自动落锁）',
    ttlSeconds: 30,
  });
  lockOpen(o.store_id);
  markUnlockUsed(rec.id, 'SUCCESS');
  recordOrderEvent(orderId, 'EXIT_DOOR', '骑手', `开门离店指令 ${rec.commandId} 已下发（30 秒内单次有效）`);
  return { commandId: rec.commandId, issuedAt: rec.issuedAt, expiresAt: rec.expiresAt, ttlSeconds: 30 };
}

/** 取货照片核险凭证（演示版只登记文件名与大小，不落图片二进制；正式版接对象存储） */
export function recordPickupPhoto(orderId: string, fileName: string, sizeBytes?: number) {
  const o = get<any>('SELECT * FROM orders WHERE id = ?', orderId);
  if (!o) throw httpError(404, '订单不存在');
  const name = String(fileName || '').replace(/[\r\n]/g, '').slice(0, 120);
  if (!name) throw httpError(400, '缺少照片文件名');
  const size = Number(sizeBytes) > 0 ? `（${Math.round(Number(sizeBytes) / 1024)} KB）` : '';
  const note = `取货照片（核险凭证，选填）：${name}${size}；演示版仅登记凭证信息，影像由商家自部署摄像头留存`;
  recordOrderEvent(orderId, 'PICKUP_PHOTO', '骑手', note);
  return { ok: true, fileName: name, note };
}

export function riderClaimReward(orderId: string, method: string) {
  const rw = claimReward(orderId, method);
  recordOrderEvent(orderId, 'REWARD_CLAIMED', '骑手', `打赏 ${(rw.amount_cents / 100).toFixed(2)} 元已领取至${method === 'WECHAT' ? '微信零钱' : '支付宝'}`);
  return rw;
}

/** 定时巡检：骑手在店超时、离店未关门、上架后长时间未取 */
export function runTimeoutChecks() {
  const t = Date.now();
  let created = 0;
  const entered = all<any>(
    `SELECT o.*, s.name AS store_name FROM orders o LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.status = 'STORED' AND o.entered_at IS NOT NULL`,
  );
  for (const o of entered) {
    if (t - new Date(o.entered_at).getTime() > 3 * 60000) {
      createAlert({
        tenantId: o.tenant_id,
        storeId: o.store_id,
        type: 'RIDER_OVERSTAY',
        level: 'WARN',
        title: '骑手进店超时（>3 分钟）',
        detail: `订单 ${o.platform_order_no} 骑手于 ${o.entered_at} 进店，尚未完成取货，请尽快联系骑手或到店查看`,
      });
      created++;
    }
  }
  // 店门长时间未关：最近一次成功开门超过 60 秒且锁仍为 OPEN
  const locks = all<any>(`SELECT * FROM devices WHERE type = 'LOCK' AND door_state = 'OPEN'`);
  for (const lock of locks) {
    const last = get<any>(
      `SELECT * FROM unlock_records WHERE store_id = ? AND status = 'SUCCESS' ORDER BY used_at DESC LIMIT 1`,
      lock.store_id,
    );
    if (last && t - new Date(last.used_at).getTime() > 60000) {
      createAlert({
        tenantId: lock.tenant_id,
        storeId: lock.store_id,
        type: 'DOOR_OPEN_TOO_LONG',
        level: 'CRITICAL',
        title: '店门超过 60 秒未关闭',
        detail: `智能锁 ${lock.sn} 仍处于开门状态，请立即联系骑手/商家确认关门`,
      });
      created++;
    }
  }
  // 上架后长时间未取
  const stored = all<any>(`SELECT * FROM orders WHERE status = 'STORED' AND stored_at IS NOT NULL`);
  for (const o of stored) {
    const mins = (t - new Date(o.stored_at).getTime()) / 60000;
    if (mins > 60) {
      createAlert({
        tenantId: o.tenant_id,
        storeId: o.store_id,
        type: 'PICKUP_WAIT_60',
        level: 'CRITICAL',
        title: '订单上架超过 60 分钟未被取走',
        detail: `订单 ${o.platform_order_no} 已上架 ${Math.round(mins)} 分钟，请联系平台/骑手确认`,
      });
      created++;
    } else if (mins > 30) {
      createAlert({
        tenantId: o.tenant_id,
        storeId: o.store_id,
        type: 'PICKUP_WAIT_30',
        level: 'WARN',
        title: '订单上架超过 30 分钟未被取走',
        detail: `订单 ${o.platform_order_no} 已上架 ${Math.round(mins)} 分钟，请关注骑手取货进度`,
      });
      created++;
    }
  }
  // 离店开门指令到期后自动落锁（模拟门磁自动闭锁，不计入告警数）
  const exits = all<any>(`SELECT * FROM unlock_records WHERE method = 'EXIT' AND status = 'SUCCESS'`);
  for (const e of exits) {
    if (e.expires_at && t > new Date(e.expires_at).getTime()) {
      const lock = get<any>(`SELECT * FROM devices WHERE type = 'LOCK' AND store_id = ? AND door_state = 'OPEN'`, e.store_id);
      if (lock) lockClose(e.store_id);
    }
  }
  return { checked: { entered: entered.length, locks: locks.length, stored: stored.length }, created };
}
