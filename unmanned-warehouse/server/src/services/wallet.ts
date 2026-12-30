// 钱包与打赏：商家余额（充值）、打赏规则、自动发放、骑手领取、24 小时未领取退回
import { all, get, run, tx } from '../db.js';
import { addHours, httpError, localDay, localHm, newId, now, yuan } from '../util.js';
import { createAlert } from './alerts.js';

const CHANNELS = ['WECHAT', 'ALIPAY', 'BANK'];

export function getAccount(tenantId: string) {
  let acc = get<any>('SELECT * FROM wallet_accounts WHERE tenant_id = ?', tenantId);
  if (!acc) {
    const id = newId('wa');
    run(
      `INSERT INTO wallet_accounts (id, tenant_id, balance_cents, warn_threshold_cents, auto_recharge, updated_at)
       VALUES (?,?,0,5000,0,?)`,
      id,
      tenantId,
      now(),
    );
    acc = get<any>('SELECT * FROM wallet_accounts WHERE id = ?', id);
  }
  return acc;
}

function applyLedger(tenantId: string, type: string, amountCents: number, refType: string, refId: string | null, note: string) {
  const acc = getAccount(tenantId);
  const after = acc.balance_cents + amountCents;
  run('UPDATE wallet_accounts SET balance_cents = ?, updated_at = ? WHERE id = ?', after, now(), acc.id);
  run(
    `INSERT INTO wallet_ledger (id, tenant_id, account_id, type, amount_cents, balance_after, ref_type, ref_id, note, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    newId('wl'),
    tenantId,
    acc.id,
    type,
    amountCents,
    after,
    refType,
    refId,
    note,
    now(),
  );
  if (after < acc.warn_threshold_cents) {
    createAlert({
      tenantId,
      type: 'LOW_BALANCE',
      level: 'WARN',
      title: '钱包余额不足',
      detail: `当前余额 ${yuan(after)} 元，低于预警阈值 ${yuan(acc.warn_threshold_cents)} 元，请及时充值`,
    });
  }
  return after;
}

export function listLedger(tenantId: string, limit = 100) {
  return all('SELECT * FROM wallet_ledger WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?', tenantId, limit);
}

// ---------------- 充值 ----------------
export function createRecharge(tenantId: string, amountCents: number, channel: string) {
  if (!Number.isInteger(amountCents) || amountCents < 100) throw httpError(400, '充值金额至少 1 元');
  if (amountCents > 5000000) throw httpError(400, '单笔充值不超过 50,000 元');
  if (!CHANNELS.includes(channel)) throw httpError(400, '不支持的充值渠道');
  const id = newId('rc');
  const outTradeNo = 'R' + Date.now() + Math.floor(Math.random() * 900 + 100);
  run(
    `INSERT INTO recharge_orders (id, tenant_id, amount_cents, channel, status, out_trade_no, created_at)
     VALUES (?,?,?,?,'PENDING',?,?)`,
    id,
    tenantId,
    amountCents,
    channel,
    outTradeNo,
    now(),
  );
  return get<any>('SELECT * FROM recharge_orders WHERE id = ?', id);
}

/** 模拟持牌支付机构支付成功回调：入账并记流水（幂等） */
export function payRecharge(rechargeId: string, tenantId: string | null) {
  return tx(() => {
    const rc = get<any>('SELECT * FROM recharge_orders WHERE id = ?', rechargeId);
    if (!rc) throw httpError(404, '充值单不存在');
    if (tenantId && rc.tenant_id !== tenantId) throw httpError(403, '无权操作该充值单');
    if (rc.status === 'PAID') return rc; // 幂等
    run(`UPDATE recharge_orders SET status = 'PAID', paid_at = ? WHERE id = ?`, now(), rc.id);
    const channelName: Record<string, string> = { WECHAT: '微信支付', ALIPAY: '支付宝', BANK: '对公转账' };
    applyLedger(rc.tenant_id, 'RECHARGE', rc.amount_cents, 'recharge', rc.id, `${channelName[rc.channel] || rc.channel}充值（模拟支付机构回调）`);
    return get<any>('SELECT * FROM recharge_orders WHERE id = ?', rc.id);
  });
}

export function listRecharges(tenantId: string, limit = 50) {
  return all('SELECT * FROM recharge_orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?', tenantId, limit);
}

// ---------------- 打赏规则 ----------------
export interface RewardRule {
  tenant_id: string;
  enabled: number;
  base_cents: number;
  night_extra_cents: number;
  night_start: string;
  night_end: string;
  weather_extra_cents: number;
  max_per_order_cents: number;
  daily_cap_cents: number;
  updated_at: string;
}

export function getRule(tenantId: string): RewardRule {
  let r = get<RewardRule>('SELECT * FROM reward_rules WHERE tenant_id = ?', tenantId);
  if (!r) {
    run(
      `INSERT INTO reward_rules (tenant_id, enabled, base_cents, night_extra_cents, night_start, night_end,
        weather_extra_cents, max_per_order_cents, daily_cap_cents, updated_at)
       VALUES (?,1,200,0,'22:00','06:00',0,500,5000,?)`,
      tenantId,
      now(),
    );
    r = get<RewardRule>('SELECT * FROM reward_rules WHERE tenant_id = ?', tenantId)!;
  }
  return r;
}

export function updateRule(tenantId: string, patch: Partial<RewardRule>) {
  const cur = getRule(tenantId);
  const next = { ...cur, ...patch, tenant_id: tenantId, updated_at: now() };
  const num = (v: any, name: string, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw httpError(400, `${name} 取值应在 ${min}–${max} 之间`);
    return Math.round(n);
  };
  next.enabled = patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0;
  next.base_cents = num(next.base_cents, '基础打赏', 0, 5000);
  next.night_extra_cents = num(next.night_extra_cents, '夜间加价', 0, 2000);
  next.weather_extra_cents = num(next.weather_extra_cents, '恶劣天气加价', 0, 2000);
  next.max_per_order_cents = num(next.max_per_order_cents, '单笔上限', 0, 10000);
  next.daily_cap_cents = num(next.daily_cap_cents, '日封顶', 0, 500000);
  const hm = (s: any, name: string) => {
    if (!/^\d{2}:\d{2}$/.test(String(s))) throw httpError(400, `${name} 格式应为 HH:mm`);
    return String(s);
  };
  next.night_start = hm(next.night_start, '夜间开始');
  next.night_end = hm(next.night_end, '夜间结束');
  if (next.max_per_order_cents > 0 && next.base_cents > next.max_per_order_cents) {
    throw httpError(400, '基础打赏不能高于单笔上限');
  }
  run(
    `UPDATE reward_rules SET enabled=?, base_cents=?, night_extra_cents=?, night_start=?, night_end=?,
       weather_extra_cents=?, max_per_order_cents=?, daily_cap_cents=?, updated_at=? WHERE tenant_id=?`,
    next.enabled,
    next.base_cents,
    next.night_extra_cents,
    next.night_start,
    next.night_end,
    next.weather_extra_cents,
    next.max_per_order_cents,
    next.daily_cap_cents,
    next.updated_at,
    tenantId,
  );
  return getRule(tenantId);
}

function inNightWindow(hm: string, start: string, end: string): boolean {
  if (start <= end) return hm >= start && hm < end;
  return hm >= start || hm < end; // 跨天，如 22:00–06:00
}

/** 计算本单打赏（基础 + 夜间加价，受单笔上限与日封顶约束） */
export function computeReward(tenantId: string, at: Date = new Date()): { amount: number; parts: string[] } {
  const rule = getRule(tenantId);
  if (!rule.enabled) return { amount: 0, parts: ['打赏已关闭'] };
  let amount = rule.base_cents;
  const parts = [`基础 ${yuan(rule.base_cents)} 元`];
  if (rule.night_extra_cents > 0 && inNightWindow(localHm(at), rule.night_start, rule.night_end)) {
    amount += rule.night_extra_cents;
    parts.push(`夜间 ${rule.night_start}–${rule.night_end} 加价 ${yuan(rule.night_extra_cents)} 元`);
  }
  if (rule.max_per_order_cents > 0 && amount > rule.max_per_order_cents) {
    amount = rule.max_per_order_cents;
    parts.push(`受单笔上限 ${yuan(rule.max_per_order_cents)} 元约束`);
  }
  const today = localDay(at);
  // issued_at 存 ISO(UTC)，按本地日统计时用范围比较
  const dayStart = new Date(`${today}T00:00:00`).toISOString();
  const dayEnd = new Date(new Date(`${today}T00:00:00`).getTime() + 86400000).toISOString();
  const usedLocal = get<{ s: number }>(
    `SELECT COALESCE(SUM(amount_cents),0) AS s FROM reward_orders
      WHERE tenant_id = ? AND status IN ('ISSUED','CLAIMED') AND issued_at >= ? AND issued_at < ?`,
    tenantId,
    dayStart,
    dayEnd,
  )!.s;
  const remain = rule.daily_cap_cents - usedLocal;
  if (remain <= 0) return { amount: 0, parts: ['已达当日打赏封顶，本单不再发放'] };
  if (amount > remain) {
    amount = remain;
    parts.push(`受日封顶剩余额度 ${yuan(remain)} 元约束`);
  }
  return { amount, parts };
}

/** 取货确认后自动发放打赏（从商家余额扣减，24 小时内未领取自动退回） */
export function issueReward(order: { id: string; tenant_id: string; store_id: string; rider_phone?: string | null }) {
  return tx(() => {
    const exist = get<any>('SELECT * FROM reward_orders WHERE order_id = ?', order.id);
    if (exist) return exist;
    const { amount, parts } = computeReward(order.tenant_id);
    if (amount <= 0) {
      run(`UPDATE orders SET reward_cents = 0, reward_status = 'NONE' WHERE id = ?`, order.id);
      return null;
    }
    const acc = getAccount(order.tenant_id);
    if (acc.balance_cents < amount) {
      run(`UPDATE orders SET reward_cents = ?, reward_status = 'FAILED' WHERE id = ?`, amount, order.id);
      createAlert({
        tenantId: order.tenant_id,
        storeId: order.store_id,
        type: 'REWARD_INSUFFICIENT',
        level: 'CRITICAL',
        title: '余额不足，打赏发放失败',
        detail: `订单 ${order.id} 应发 ${yuan(amount)} 元，余额 ${yuan(acc.balance_cents)} 元，请充值后由运营补发`,
      });
      return null;
    }
    const issuedAt = now();
    const expireAt = addHours(issuedAt, 24);
    const id = newId('rw');
    run(
      `INSERT INTO reward_orders (id, tenant_id, store_id, order_id, rider_phone, amount_cents, status, issued_at, expire_at)
       VALUES (?,?,?,?,?,?, 'ISSUED', ?, ?)`,
      id,
      order.tenant_id,
      order.store_id,
      order.id,
      order.rider_phone ?? null,
      amount,
      issuedAt,
      expireAt,
    );
    applyLedger(order.tenant_id, 'REWARD', -amount, 'reward', id, `订单 ${order.id} 自动打赏（${parts.join('＋')}）`);
    run(`UPDATE orders SET reward_cents = ?, reward_status = 'ISSUED' WHERE id = ?`, amount, order.id);
    return get<any>('SELECT * FROM reward_orders WHERE id = ?', id);
  });
}

/** 骑手领取（微信零钱 / 支付宝） */
export function claimReward(orderId: string, method: string) {
  if (!['WECHAT', 'ALIPAY'].includes(method)) throw httpError(400, '请选择微信零钱或支付宝领取');
  return tx(() => {
    const rw = get<any>('SELECT * FROM reward_orders WHERE order_id = ?', orderId);
    if (!rw) throw httpError(404, '该订单没有打赏');
    if (rw.status === 'CLAIMED') return rw;
    if (rw.status === 'REFUNDED') throw httpError(409, '打赏已超时退回商家余额');
    if (new Date(rw.expire_at).getTime() < Date.now()) throw httpError(409, '打赏已超过 24 小时领取时限');
    const t = now();
    run(`UPDATE reward_orders SET status = 'CLAIMED', claim_method = ?, claimed_at = ? WHERE id = ?`, method, t, rw.id);
    run(`UPDATE orders SET reward_status = 'CLAIMED' WHERE id = ?`, orderId);
    return get<any>('SELECT * FROM reward_orders WHERE id = ?', rw.id);
  });
}

/** 扫描超时未领取的打赏，自动退回商家余额 */
export function expireRewards(): { count: number; amount: number } {
  return tx(() => {
    const due = all<any>(`SELECT * FROM reward_orders WHERE status = 'ISSUED' AND expire_at < ?`, now());
    let amount = 0;
    for (const rw of due) {
      const t = now();
      run(`UPDATE reward_orders SET status = 'REFUNDED', refunded_at = ? WHERE id = ?`, t, rw.id);
      run(`UPDATE orders SET reward_status = 'REFUNDED' WHERE id = ?`, rw.order_id);
      applyLedger(rw.tenant_id, 'REWARD_REFUND', rw.amount_cents, 'reward', rw.id, `打赏超过 24 小时未领取，自动退回（订单 ${rw.order_id}）`);
      amount += rw.amount_cents;
    }
    return { count: due.length, amount };
  });
}

export function rewardByOrder(orderId: string) {
  return get<any>('SELECT * FROM reward_orders WHERE order_id = ?', orderId) ?? null;
}

export function listRewards(tenantId: string | null, limit = 100) {
  const w = tenantId ? 'WHERE r.tenant_id = ?' : '';
  const params: any[] = tenantId ? [tenantId, limit] : [limit];
  return all(
    `SELECT r.*, o.platform_order_no, t.name AS tenant_name
       FROM reward_orders r
       LEFT JOIN orders o ON o.id = r.order_id
       LEFT JOIN tenants t ON t.id = r.tenant_id
       ${w} ORDER BY r.issued_at DESC LIMIT ?`,
    ...params,
  );
}

/** 钱包汇总（当日/累计） */
export function walletSummary(tenantId: string) {
  const acc = getAccount(tenantId);
  const today = localDay();
  const dayStart = new Date(`${today}T00:00:00`).toISOString();
  const dayEnd = new Date(new Date(`${today}T00:00:00`).getTime() + 86400000).toISOString();
  const sum = (sql: string, ...p: any[]) => (get<{ s: number }>(sql, ...p)?.s ?? 0) as number;
  const todayRecharge = sum(
    `SELECT COALESCE(SUM(amount_cents),0) AS s FROM wallet_ledger WHERE tenant_id = ? AND type = 'RECHARGE' AND created_at >= ? AND created_at < ?`,
    tenantId,
    dayStart,
    dayEnd,
  );
  const todayReward = sum(
    `SELECT COALESCE(SUM(-amount_cents),0) AS s FROM wallet_ledger WHERE tenant_id = ? AND type = 'REWARD' AND created_at >= ? AND created_at < ?`,
    tenantId,
    dayStart,
    dayEnd,
  );
  const todayRefund = sum(
    `SELECT COALESCE(SUM(amount_cents),0) AS s FROM wallet_ledger WHERE tenant_id = ? AND type = 'REWARD_REFUND' AND created_at >= ? AND created_at < ?`,
    tenantId,
    dayStart,
    dayEnd,
  );
  const counts = get<any>(
    `SELECT
       SUM(CASE WHEN status = 'ISSUED' THEN 1 ELSE 0 END) AS issued_cnt,
       SUM(CASE WHEN status = 'CLAIMED' THEN 1 ELSE 0 END) AS claimed_cnt,
       SUM(CASE WHEN status = 'REFUNDED' THEN 1 ELSE 0 END) AS refunded_cnt,
       COALESCE(SUM(CASE WHEN status IN ('ISSUED','CLAIMED') THEN amount_cents ELSE 0 END),0) AS total_out
     FROM reward_orders WHERE tenant_id = ?`,
    tenantId,
  );
  return {
    balance_cents: acc.balance_cents,
    warn_threshold_cents: acc.warn_threshold_cents,
    today_recharge_cents: todayRecharge,
    today_reward_cents: todayReward,
    today_refund_cents: todayRefund,
    reward_issued_pending_cnt: Number(counts.issued_cnt ?? 0),
    reward_claimed_cnt: Number(counts.claimed_cnt ?? 0),
    reward_refunded_cnt: Number(counts.refunded_cnt ?? 0),
    reward_total_out_cents: Number(counts.total_out ?? 0),
  };
}
