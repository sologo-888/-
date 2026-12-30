<template>
  <div class="layout" style="display:block">
    <header class="topbar">
      <div class="row">
        <div class="logo" style="width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#4c8bf5,#7bd3ff);display:grid;place-items:center;font-weight:800;color:#0b2545">仓</div>
        <b style="font-size:15px">无人仓 · 平台运营端</b>
        <span class="badge gray">共享值班 / 平台管理员</span>
      </div>
      <div class="who">
        <span>{{ session.user?.name }}</span>
        <button class="btn sm" @click="logout">退出</button>
      </div>
    </header>

    <main class="content" style="margin:0 auto">
      <div class="tabs">
        <span v-for="t in tabs" :key="t.key" class="tab" :class="{ active: tab === t.key }" @click="tab = t.key">{{ t.label }}</span>
        <span style="flex:1"></span>
        <button class="btn sm" @click="loadAll">刷新数据</button>
      </div>

      <!-- ============ 总览 ============ -->
      <template v-if="tab === 'overview'">
        <div class="kpis">
          <div class="kpi"><div class="label">租户 / 门店</div><div class="value">{{ ov.tenants || 0 }}<small>户</small> · {{ ov.stores || 0 }}<small>店</small></div><div class="sub">多租户行级隔离</div></div>
          <div class="kpi"><div class="label">今日订单</div><div class="value">{{ ov.today?.orders || 0 }}<small>单</small></div><div class="sub">完成 {{ ov.today?.completed || 0 }} 单 · GMV ¥{{ yuan(ov.today?.gmv_cents) }}</div></div>
          <div class="kpi"><div class="label">待接单 / 待取件</div><div class="value">{{ ov.counts?.PENDING_ACCEPT || 0 }} / {{ ov.counts?.STORED || 0 }}</div><div class="sub">跨租户实时监控</div></div>
          <div class="kpi ok"><div class="label">商家钱包总余额</div><div class="value">¥{{ yuan(ov.wallet_total_cents) }}</div><div class="sub">存管于持牌支付机构（演示）</div></div>
          <div class="kpi"><div class="label">今日打赏发放</div><div class="value">¥{{ yuan(ov.reward_today?.issued_cents) }}</div><div class="sub">退回 ¥{{ yuan(ov.reward_today?.refunded_cents) }} · 充值 ¥{{ yuan(ov.reward_today?.recharged_cents) }}</div></div>
          <div class="kpi" :class="{ danger: (ov.alerts_open || 0) > 0 }"><div class="label">未处理告警</div><div class="value">{{ ov.alerts_open || 0 }}<small>条</small></div><div class="sub">离线设备 {{ ov.devices_offline || 0 }} 台</div></div>
        </div>

        <div class="grid cols-2 mt16">
          <div class="card">
            <h3>订单状态分布</h3>
            <div class="row">
              <span v-for="(v, k) in ov.counts || {}" :key="k" class="badge" :class="badgeOf(k)">{{ STATUS_TEXT[k] || k }} {{ v }}</span>
            </div>
          </div>
          <div class="card">
            <h3>快捷运维</h3>
            <div class="row">
              <button class="btn" :disabled="busy" @click="runChecks">立即执行超时巡检</button>
              <button class="btn" :disabled="busy" @click="runExpiry">执行打赏到期退回</button>
              <button class="btn" @click="tab = 'devices'">去远程开门</button>
            </div>
            <div class="small muted mt8">巡检项：骑手进店超时（>3 分钟）、店门超 60 秒未关、上架后 30/60 分钟未取；到期退回：打赏发放超 24 小时未领取自动退回商家余额。</div>
          </div>
        </div>
      </template>

      <!-- ============ 订单 ============ -->
      <template v-else-if="tab === 'orders'">
        <div class="card">
          <h3>全部订单 <small>点击行查看订单详情与时间线</small></h3>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>订单号</th><th>租户</th><th>平台</th><th>件数</th><th>货位</th><th class="num">金额</th><th>状态</th><th>打赏</th><th>下单时间</th></tr></thead>
              <tbody>
                <tr v-for="o in orders" :key="o.id" class="click" @click="openOrder(o.id)">
                  <td class="mono">{{ o.platform_order_no }}</td>
                  <td>{{ o.tenant_name }}</td>
                  <td>{{ PLATFORM_TEXT[o.platform] }}</td>
                  <td>{{ o.item_qty }}</td>
                  <td class="mono">{{ o.slot_codes || '—' }}</td>
                  <td class="num">¥{{ yuan(o.total_cents) }}</td>
                  <td><span class="badge" :class="badgeOf(o.status)">{{ STATUS_TEXT[o.status] }}</span></td>
                  <td><span v-if="o.reward_status !== 'NONE'" class="badge" :class="o.reward_status === 'CLAIMED' ? 'ok' : (o.reward_status === 'ISSUED' ? 'warn' : 'gray')">{{ REWARD_STATUS[o.reward_status] }}</span><span v-else class="muted">—</span></td>
                  <td class="muted">{{ fmtTime(o.created_at) }}</td>
                </tr>
                <tr v-if="orders.length === 0"><td colspan="9" class="empty">暂无订单</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <!-- ============ 打赏与对账 ============ -->
      <template v-else-if="tab === 'finance'">
        <div class="card">
          <h3>打赏单 <small>全部租户</small></h3>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>发放时间</th><th>租户</th><th>订单</th><th class="num">金额</th><th>状态</th><th>领取方式</th><th>领取截止</th></tr></thead>
              <tbody>
                <tr v-for="r in rewards" :key="r.id">
                  <td class="muted">{{ fmtTime(r.issued_at) }}</td>
                  <td>{{ r.tenant_name }}</td>
                  <td class="mono">{{ r.platform_order_no || r.order_id }}</td>
                  <td class="num">¥{{ yuan(r.amount_cents) }}</td>
                  <td><span class="badge" :class="{ ISSUED: 'warn', CLAIMED: 'ok', REFUNDED: 'gray', FAILED: 'danger' }[r.status] || 'gray'">{{ REWARD_STATUS[r.status] }}</span></td>
                  <td>{{ r.claim_method ? (r.claim_method === 'WECHAT' ? '微信零钱' : '支付宝') : '—' }}</td>
                  <td class="muted">{{ fmtTime(r.expire_at) }}</td>
                </tr>
                <tr v-if="rewards.length === 0"><td colspan="7" class="empty">暂无打赏单</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3>日终对账 <small>按本地自然日：订单、充值、打赏、退回、余额</small></h3>
          <div class="row mb12">
            <input class="input" style="width:160px" type="date" v-model="recDay" />
            <button class="btn primary" @click="loadRec">查询</button>
            <button class="btn" :disabled="busy" @click="runExpiry">执行打赏到期退回</button>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr><th>租户</th><th class="num">订单</th><th class="num">完成</th><th class="num">取消</th><th class="num">GMV</th><th class="num">充值</th><th class="num">打赏支出</th><th class="num">打赏退回</th><th class="num">已领取</th><th class="num">待领取</th><th class="num">钱包余额</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in rec.rows || []" :key="r.tenant_id">
                  <td>{{ r.tenant_name }}</td>
                  <td class="num">{{ r.orders_total }}</td>
                  <td class="num">{{ r.orders_completed }}</td>
                  <td class="num">{{ r.orders_cancelled }}</td>
                  <td class="num">¥{{ yuan(r.gmv_cents) }}</td>
                  <td class="num">¥{{ yuan(r.recharge_cents) }}</td>
                  <td class="num">¥{{ yuan(r.reward_cents) }}</td>
                  <td class="num">¥{{ yuan(r.reward_refund_cents) }}</td>
                  <td class="num">{{ r.reward_claimed_cnt }}</td>
                  <td class="num">{{ r.reward_pending_cnt }}</td>
                  <td class="num">¥{{ yuan(r.balance_cents) }}</td>
                </tr>
                <tr v-if="!(rec.rows || []).length"><td colspan="11" class="empty">暂无数据</td></tr>
              </tbody>
            </table>
          </div>
          <div class="small muted mt8">对账口径：充值以支付机构回调入账为准；打赏以发放/领取/退回流水为准；差异单列人工处理。</div>
        </div>
      </template>

      <!-- ============ 告警 ============ -->
      <template v-else-if="tab === 'alerts'">
        <div class="card">
          <h3>告警列表 <small>未处理优先</small></h3>
          <div v-for="a in alerts" :key="a.id" class="alert-line">
            <span class="badge" :class="{ INFO: '', WARN: 'warn', CRITICAL: 'danger' }[a.level] || 'gray'">{{ { INFO: '提示', WARN: '警告', CRITICAL: '严重' }[a.level] || a.level }}</span>
            <div style="flex:1">
              <div><b>{{ a.title }}</b> <span class="muted small">· {{ a.tenant_name || '' }} {{ a.store_name || '' }} · {{ fmtTime(a.created_at) }}</span></div>
              <div class="small muted">{{ a.detail }}</div>
            </div>
            <button v-if="a.status === 'OPEN'" class="btn sm" :disabled="busy" @click="resolveAlert(a.id, true)">标记已处理</button>
            <span v-else class="badge ok">已处理</span>
          </div>
          <div v-if="alerts.length === 0" class="empty">暂无告警</div>
        </div>
      </template>

      <!-- ============ 设备与开门 ============ -->
      <template v-else-if="tab === 'devices'">
        <div class="card">
          <h3>远程开门 <small>仅用于骑手核验失败、扫码失败、锁离线或门卡住；需记录原因码与复核人</small></h3>
          <div class="form-grid">
            <div class="field">
              <label>门店</label>
              <select class="select" v-model="unlockForm.storeId">
                <option v-for="t in tenants" :key="t.store_id" :value="t.store_id">{{ t.store_name }}（{{ t.name }}）</option>
              </select>
            </div>
            <div class="field">
              <label>原因码</label>
              <select class="select" v-model="unlockForm.reasonCode">
                <option value="RIDER_VERIFY_FAILED">骑手尾号核验失败</option>
                <option value="RIDER_SCAN_FAILED">骑手扫码失败</option>
                <option value="LOCK_OFFLINE">智能锁离线/卡住</option>
                <option value="OTHER">其他（需说明）</option>
              </select>
            </div>
            <div class="field">
              <label>说明（复核留痕）</label>
              <input class="input" v-model="unlockForm.note" placeholder="如：已电话确认骑手身份与订单" />
            </div>
            <button class="btn accent" :disabled="busy" @click="remoteUnlock">下发远程开门指令</button>
          </div>
        </div>

        <div class="card">
          <h3>设备清单 <small>系统只接入店门智能锁；摄像头由商家自行部署，不接入系统</small></h3>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>租户</th><th>门店</th><th>设备</th><th>类型</th><th>SN</th><th>状态</th><th>门状态</th><th class="num">电量</th><th>最后心跳</th><th>操作</th></tr></thead>
              <tbody>
                <tr v-for="d in devices" :key="d.id">
                  <td>{{ d.tenant_name }}</td>
                  <td>{{ d.store_name }}</td>
                  <td>{{ d.name }}</td>
                  <td><span class="badge" :class="d.type === 'LOCK' ? 'purple' : 'gray'">{{ d.type === 'LOCK' ? '智能锁' : '摄像头' }}</span></td>
                  <td class="mono">{{ d.sn }}</td>
                  <td><span class="dot" :class="{ off: d.status !== 'ONLINE' }"></span> {{ d.status === 'ONLINE' ? '在线' : '离线' }}</td>
                  <td>
                    <span v-if="d.type === 'LOCK'" class="badge" :class="d.door_state === 'OPEN' ? 'warn' : 'ok'">{{ d.door_state === 'OPEN' ? '门已开' : '已上锁' }}</span>
                    <span v-else class="muted">—</span>
                  </td>
                  <td class="num">{{ d.battery }}%</td>
                  <td class="muted">{{ fmtTime(d.last_heartbeat) }}</td>
                  <td>
                    <button class="btn sm" :disabled="busy" @click="toggleHeartbeat(d)">{{ d.status === 'ONLINE' ? '模拟离线' : '恢复在线' }}</button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3>开门记录 <small>全部租户</small></h3>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>时间</th><th>门店</th><th>方式</th><th>核验 / 操作人</th><th>订单</th><th>状态</th><th>指令号</th><th>原因码</th></tr></thead>
              <tbody>
                <tr v-for="u in unlocks" :key="u.id">
                  <td class="muted">{{ fmtTime(u.issued_at) }}</td>
                  <td>{{ u.store_name }}</td>
                  <td>{{ { QR_TAIL: '扫码＋尾号', REMOTE: '远程开门', OFFLINE: '离线码' }[u.method] || u.method }}</td>
                  <td>{{ u.phone_tail ? '买家尾号 ' + u.phone_tail : (u.operator || '—') }}</td>
                  <td class="mono">{{ u.platform_order_no || '—' }}</td>
                  <td><span class="badge" :class="u.status === 'SUCCESS' ? 'ok' : 'gray'">{{ u.status }}</span></td>
                  <td class="mono">{{ u.command_id }}</td>
                  <td class="muted">{{ u.reason_code || '—' }}</td>
                </tr>
                <tr v-if="unlocks.length === 0"><td colspan="8" class="empty">暂无开门记录</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </main>

    <!-- 订单详情弹层 -->
    <div v-if="detail" class="modal-mask" @click.self="detail = null" style="position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:flex-start;justify-content:center;padding:40px 14px;z-index:60;overflow:auto">
      <div class="card" style="max-width:760px;width:100%">
        <div class="between mb12">
          <div class="row">
            <h3 style="margin:0" class="mono">{{ detail.platform_order_no }}</h3>
            <span class="badge" :class="badgeOf(detail.status)">{{ detail.status_label }}</span>
            <span class="badge gray">{{ detail.tenant_name }} · {{ detail.store_name }}</span>
          </div>
          <button class="btn sm" @click="detail = null">关闭</button>
        </div>
        <dl class="kv">
          <dt>平台</dt><dd>{{ detail.platform_label }} · 尾号 {{ detail.buyer_phone_tail }}</dd>
          <dt>金额</dt><dd>¥{{ yuan(detail.total_cents) }} · 打赏 {{ REWARD_STATUS[detail.reward_status] }}</dd>
          <dt>货位</dt><dd class="mono">{{ detail.items.map((i) => i.slot_code || '待分配').join(' / ') }}</dd>
          <dt>下单时间</dt><dd>{{ fmtTime(detail.created_at) }}</dd>
        </dl>
        <div class="mt12">
          <div class="small muted mb8">时间线</div>
          <ul class="timeline">
            <li v-for="ev in detail.events" :key="ev.id">
              <div class="t">{{ fmtTime(ev.created_at) }} · {{ ev.actor }}</div>
              <div class="n"><b>{{ EVENT_TEXT[ev.type] || ev.type }}</b>：{{ ev.note }}</div>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { EVENT_TEXT, fmtTime, get, post, REWARD_STATUS, session, setSession, STATUS_TEXT, PLATFORM_TEXT, yuan } from '../api.js';

const router = useRouter();
const tabs = [
  { key: 'overview', label: '总览' },
  { key: 'orders', label: '订单' },
  { key: 'finance', label: '打赏与对账' },
  { key: 'alerts', label: '告警' },
  { key: 'devices', label: '设备与远程开门' },
];
const tab = ref('overview');
const ov = ref({ counts: {}, today: {}, reward_today: {} });
const orders = ref([]);
const rewards = ref([]);
const alerts = ref([]);
const devices = ref([]);
const unlocks = ref([]);
const tenants = ref([]);
const rec = ref({ rows: [] });
const recDay = ref(new Date().toISOString().slice(0, 10));
const detail = ref(null);
const busy = ref(false);
const toast = ref('');
const toastErr = ref(false);
const unlockForm = reactive({ storeId: '', reasonCode: 'RIDER_VERIFY_FAILED', note: '' });

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}
function badgeOf(s) {
  return { PENDING_ACCEPT: 'warn', ACCEPTED: 'purple', ALLOCATED: 'purple', PICKING: 'purple', PACKED: 'purple', STORED: '', COMPLETED: 'ok', CANCELLED: 'gray' }[s] || 'gray';
}

async function loadAll() {
  try {
    const [o, or, rw, al, dv, ul, tn] = await Promise.all([
      get('/api/ops/overview'), get('/api/ops/orders?limit=100'), get('/api/ops/rewards'),
      get('/api/ops/alerts'), get('/api/ops/devices'), get('/api/ops/unlocks'), get('/api/ops/tenants'),
    ]);
    ov.value = o; orders.value = or; rewards.value = rw; alerts.value = al; devices.value = dv; unlocks.value = ul; tenants.value = tn;
    if (!unlockForm.storeId && tn.length) unlockForm.storeId = tn[0].store_id;
    await loadRec();
  } catch (e) {
    tip(e.message, true);
  }
}
async function loadRec() {
  try {
    rec.value = await get('/api/ops/reconciliation?day=' + recDay.value);
  } catch (e) {
    tip(e.message, true);
  }
}

async function openOrder(id) {
  try {
    detail.value = await get('/api/orders/' + id);
  } catch (e) {
    tip(e.message, true);
  }
}

async function resolveAlert(id, isOps) {
  busy.value = true;
  try {
    await post(`/api/ops/alerts/${id}/resolve`, {});
    tip('已标记处理');
    await loadAll();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function runChecks() {
  busy.value = true;
  try {
    const r = await post('/api/ops/run-checks', {});
    tip(`巡检完成：检查 ${r.checked.entered} 个在店订单、${r.checked.locks} 把锁、${r.checked.stored} 个待取订单，新告警 ${r.created} 条`);
    await loadAll();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function runExpiry() {
  busy.value = true;
  try {
    const r = await post('/api/ops/rewards/run-expiry', {});
    tip(r.count > 0 ? `已退回 ${r.count} 笔超时未领取打赏，共 ¥${yuan(r.amount)}` : '没有超过 24 小时未领取的打赏');
    await loadAll();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function remoteUnlock() {
  if (!unlockForm.storeId) { tip('请选择门店', true); return; }
  busy.value = true;
  try {
    const r = await post('/api/ops/remote-unlock', { storeId: unlockForm.storeId, reasonCode: unlockForm.reasonCode, note: unlockForm.note });
    tip(`远程开门指令已下发：${r.commandId}`);
    unlockForm.note = '';
    await loadAll();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function toggleHeartbeat(d) {
  busy.value = true;
  try {
    await post(`/api/ops/devices/${d.id}/heartbeat`, { status: d.status === 'ONLINE' ? 'OFFLINE' : 'ONLINE' });
    tip(d.status === 'ONLINE' ? '已模拟设备离线' : '设备已恢复在线');
    await loadAll();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function logout() {
  try { await post('/api/auth/logout', {}); } catch (e) { /* ignore */ }
  setSession('', null);
  router.replace('/login');
}

onMounted(loadAll);
</script>
