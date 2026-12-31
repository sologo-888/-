// 全链路冒烟测试：登录 → 模拟推单 → 接单/备货/打包/上架 → 骑手核验开门取货 → 打赏 → 领取 → 对账
const BASE = process.env.BASE || 'http://127.0.0.1:3001';
const DEMO_PW = process.env.UW_DEMO_PASSWORD || '123456';
let failed = 0;
const ok = (cond, msg, extra) => {
  if (cond) console.log('  ✔', msg);
  else {
    failed++;
    console.log('  ✘', msg, extra !== undefined ? JSON.stringify(extra) : '');
  }
};
async function api(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const main = async () => {
  console.log('1) 登录');
  const owner = (await api('POST', '/api/auth/login', { username: 'owner', password: DEMO_PW })).data;
  const picker = (await api('POST', '/api/auth/login', { username: 'picker', password: DEMO_PW })).data;
  const ops = (await api('POST', '/api/auth/login', { username: 'ops', password: DEMO_PW })).data;
  ok(owner.token && owner.user.role === 'OWNER', '店主登录成功');
  ok(picker.token && picker.user.role === 'PICKER', '拣货员登录成功');
  ok(ops.token && ops.user.role === 'OPS', '运营登录成功');
  const bad = await api('POST', '/api/auth/login', { username: 'owner', password: 'wrong' });
  ok(bad.status === 401, '错误密码返回 401');
  const noAuth = await api('GET', '/api/orders');
  ok(noAuth.status === 401, '未登录访问订单返回 401');

  const T = owner.token;

  console.log('2) 商家工作台与初始数据');
  const dash = (await api('GET', '/api/dashboard', undefined, T)).data;
  ok(dash.store && dash.store.door_qr_token === 'DOOR-8F3K2A', '工作台返回门店与店门二维码 token');
  ok(dash.wallet.balance_cents > 0, '钱包余额 > 0：' + (dash.wallet.balance_cents / 100).toFixed(2) + ' 元');
  const orders0 = (await api('GET', '/api/orders', undefined, T)).data;
  ok(orders0.length >= 4, '种子订单 ≥ 4 个（实际 ' + orders0.length + '）');
  const storedSeed = orders0.find((o) => o.status === 'STORED');
  ok(!!storedSeed, '存在种子待取件订单');

  console.log('3) 模拟平台推单（幂等）');
  const sim = (await api('POST', '/api/orders/simulate', { platform: 'MEITUAN', items: [{ skuId: 'p1', qty: 1 }], phoneTail: '4321' }, T)).data;
  ok(sim.order && sim.order.status === 'PENDING_ACCEPT', '推单生成待接单订单');
  const orderId = sim.order.id;
  const dup = (await api('POST', '/api/orders/simulate', { platform: 'MEITUAN', platformOrderNo: sim.order.platform_order_no, items: [{ skuId: 'p1', qty: 1 }], phoneTail: '4321' }, T)).data;
  ok(dup.duplicated === true && dup.order.id === orderId, '同平台订单号重复推送被幂等拦截');

  console.log('4) 商家作业：接单 → 分配货位 → 拣货 → 打包 → 上架');
  let r = await api('POST', `/api/orders/${orderId}/accept`, {}, T);
  ok(r.data.status === 'ACCEPTED', '接单 → ACCEPTED');
  r = await api('POST', `/api/orders/${orderId}/pick`, {}, T);
  ok(r.status === 409, '未分配货位直接拣货被拒绝（409）');
  r = await api('POST', `/api/orders/${orderId}/allocate`, {}, T);
  ok(r.data.status === 'ALLOCATED', '分配货位 → ALLOCATED');
  r = await api('POST', `/api/orders/${orderId}/pick`, {}, T);
  ok(r.data.status === 'PICKING', '拣货 → PICKING');
  r = await api('POST', `/api/orders/${orderId}/pack`, {}, T);
  ok(r.data.status === 'PACKED', '隐私打包返图 → PACKED');
  r = await api('POST', `/api/orders/${orderId}/store`, {}, T);
  ok(r.data.status === 'STORED', '上架 → STORED');
  const detail = (await api('GET', `/api/orders/${orderId}`, undefined, T)).data;
  ok(detail.items[0].slot_code && /^[GHM]-\d+-\d+$/.test(detail.items[0].slot_code), '订单商品已分配三段式编号货位：' + detail.items[0].slot_code);
  const slotCode = detail.items[0].slot_code;

  console.log('5) 骑手：扫码 → 尾号核验 → 开门 → 按货位取货 → 关门 → 自动打赏');
  const info = (await api('GET', '/api/rider/store/DOOR-8F3K2A')).data;
  ok(info.storeName && info.waitingOrders >= 1, '骑手扫码识别门店，待取订单 ' + info.waitingOrders + ' 个');
  ok(info.servicePhone === '13800001234', '门店返回客服电话（电话联系客服）：' + info.servicePhone);
  const wrong = await api('POST', '/api/rider/verify', { storeToken: 'DOOR-8F3K2A', phoneTail: '0000' });
  ok(wrong.status === 404, '尾号不匹配返回 404');
  const ver = (await api('POST', '/api/rider/verify', { storeToken: 'DOOR-8F3K2A', phoneTail: '4321' })).data;
  ok(ver.orderId === orderId && ver.unlock && ver.unlock.commandId, '尾号核验通过并下发 30 秒开门指令');
  ok(ver.guide.length === 1 && ver.guide[0].slotCode === slotCode, '返回货位指引：' + slotCode + ' ×1（不含商品名）');
  ok(JSON.stringify(ver).indexOf('超薄') === -1, '货位指引不泄露商品名称');
  ok(/^(美团闪购|饿了么)—#\d+号单$/.test(ver.orderBadge || ''), '返回平台单号标识：' + ver.orderBadge);
  ok(ver.servicePhone === '13800001234', '核验结果携带客服电话');
  const pk = (await api('POST', '/api/rider/pickup', { orderId, slotCode })).data;
  ok(pk.done === true && pk.orderStatus === 'COMPLETED', '取货确认后订单 → COMPLETED');
  ok(pk.reward && pk.reward.amount_cents === 200 && pk.reward.status === 'ISSUED', '自动发放打赏 2 元（ISSUED）');
  const claim = (await api('POST', '/api/rider/reward/claim', { orderId, method: 'WECHAT' })).data;
  ok(claim.status === 'CLAIMED' && claim.claim_method === 'WECHAT', '骑手领取到微信零钱（模拟）');
  const claim2 = (await api('POST', '/api/rider/reward/claim', { orderId, method: 'ALIPAY' })).data;
  ok(claim2.status === 'CLAIMED' && claim2.claim_method === 'WECHAT', '重复领取幂等，不改领取方式');

  console.log('6) 钱包：余额、流水、充值（模拟支付回调）');
  const w1 = (await api('GET', '/api/wallet', undefined, T)).data;
  ok(w1.ledger.some((l) => l.type === 'REWARD' && l.amount_cents === -200), '钱包流水有 -2.00 打赏记录');
  ok(w1.rewards.some((x) => x.order_id === orderId && x.status === 'CLAIMED'), '打赏单状态 CLAIMED');
  const before = w1.account.balance_cents;
  const rc = (await api('POST', '/api/wallet/recharge', { amountCents: 10000, channel: 'WECHAT' }, T)).data;
  ok(rc.status === 'PENDING' && rc.amount_cents === 10000, '创建充值单 100 元（待支付）');
  const paid = (await api('POST', `/api/wallet/recharge/${rc.id}/pay`, {}, T)).data;
  ok(paid.status === 'PAID', '模拟支付回调 → 充值成功');
  const paid2 = (await api('POST', `/api/wallet/recharge/${rc.id}/pay`, {}, T)).data;
  ok(paid2.status === 'PAID', '重复回调幂等');
  const w2 = (await api('GET', '/api/wallet', undefined, T)).data;
  ok(w2.account.balance_cents === before + 10000, '余额增加 100 元：' + (w2.account.balance_cents / 100).toFixed(2));

  console.log('7) 打赏规则与 24 小时未领取退回');
  const rule = (await api('PUT', '/api/reward-rules', { base_cents: 200, night_extra_cents: 100, max_per_order_cents: 500, daily_cap_cents: 5000 }, T)).data;
  ok(rule.base_cents === 200 && rule.night_extra_cents === 100, '更新打赏规则成功');
  const badRule = await api('PUT', '/api/reward-rules', { base_cents: 9999 }, T);
  ok(badRule.status === 400, '基础打赏超过上限被拒绝（400）');
  const rewardsBefore = (await api('GET', '/api/ops/rewards', undefined, ops.token)).data;
  const issued = rewardsBefore.find((x) => x.status === 'ISSUED');
  ok(!!issued, '存在未领取的打赏单（种子订单）');
  // 把到期时间改到过去，模拟 24 小时已到，再触发退回
  const { DatabaseSync } = await import('node:sqlite');
  const { fileURLToPath } = await import('node:url');
  const db = new DatabaseSync(fileURLToPath(new URL('../data/uw.db', import.meta.url)));
  db.prepare(`UPDATE reward_orders SET expire_at = ? WHERE status = 'ISSUED'`).run(new Date(Date.now() - 60000).toISOString());
  db.close();
  const exp = (await api('POST', '/api/ops/rewards/run-expiry', {}, ops.token)).data;
  ok(exp.count >= 1 && exp.amount >= 200, `超时打赏自动退回：${exp.count} 笔 / ${(exp.amount / 100).toFixed(2)} 元`);
  const w3 = (await api('GET', '/api/wallet', undefined, T)).data;
  ok(w3.ledger.some((l) => l.type === 'REWARD_REFUND'), '钱包流水出现 REWARD_REFUND 退回记录');

  console.log('8) 运营端：总览、远程开门、巡检、对账、权限');
  const ov = (await api('GET', '/api/ops/overview', undefined, ops.token)).data;
  ok(ov.tenants >= 1 && ov.counts.COMPLETED >= 1, '运营总览返回租户数与订单状态统计');
  const denied = await api('GET', '/api/ops/overview', undefined, T);
  ok(denied.status === 403, '商家账号访问运营接口被拒绝（403）');
  const ru = (await api('POST', '/api/ops/remote-unlock', { storeId: 's_demo', reasonCode: 'RIDER_VERIFY_FAILED', note: '冒烟测试' }, ops.token)).data;
  ok(ru.ok && ru.commandId, '运营远程开门成功，指令 ' + ru.commandId);
  const checks = (await api('POST', '/api/ops/run-checks', {}, ops.token)).data;
  ok(checks && checks.checked, '超时巡检执行成功');
  const rec = (await api('GET', '/api/ops/reconciliation', undefined, ops.token)).data;
  ok(rec.rows.length >= 1 && rec.rows[0].orders_completed >= 1, '日终对账返回数据');
  const alerts = (await api('GET', '/api/ops/alerts', undefined, ops.token)).data;
  ok(alerts.length >= 1, '告警列表非空（' + alerts.length + ' 条）');

  console.log('9) 平台 Webhook（模拟美团推送）');
  const wh = await api('POST', '/api/platform/webhook/MEITUAN', {
    order_id: 'MT-WH-' + Date.now(), event_id: 'evt-' + Date.now(), store_id: 's_demo',
    buyer_phone: '13800007777', receiver_name: '测试', receiver_address: '测试地址',
    items: [{ sku_id: 'p2', qty: 1 }],
  });
  ok(wh.status === 200 && wh.data.ok && wh.data.duplicated === false, 'Webhook 推单成功');

  console.log(failed === 0 ? '\n全部通过 ✅' : `\n有 ${failed} 项失败 ❌`);
  process.exit(failed === 0 ? 0 : 1);
};
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
