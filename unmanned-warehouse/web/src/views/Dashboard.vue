<template>
  <div>
    <div class="kpis">
      <div class="kpi" :class="{ warn: (d.counts.PENDING_ACCEPT || 0) > 0 }">
        <div class="label">待接单</div>
        <div class="value">{{ d.counts.PENDING_ACCEPT || 0 }}<small>单</small></div>
        <div class="sub">平台已推送，等待商家确认</div>
      </div>
      <div class="kpi">
        <div class="label">待取件（已上架）</div>
        <div class="value">{{ d.counts.STORED || 0 }}<small>单</small></div>
        <div class="sub">等待骑手扫码进店取货</div>
      </div>
      <div class="kpi">
        <div class="label">今日订单</div>
        <div class="value">{{ d.today?.orders || 0 }}<small>单</small></div>
        <div class="sub">已完成 {{ d.today?.completed || 0 }} 单</div>
      </div>
      <div class="kpi ok">
        <div class="label">今日成交额</div>
        <div class="value">¥{{ yuan(d.today?.gmv_cents) }}</div>
        <div class="sub">按已完成订单计</div>
      </div>
      <div class="kpi">
        <div class="label">钱包余额</div>
        <div class="value">¥{{ yuan(d.wallet?.balance_cents) }}</div>
        <div class="sub">今日打赏 ¥{{ yuan(d.wallet?.today_reward_cents) }} · 退回 ¥{{ yuan(d.wallet?.today_refund_cents) }}</div>
      </div>
      <div class="kpi" :class="{ danger: (d.alerts_open || 0) > 0 }">
        <div class="label">未处理告警</div>
        <div class="value">{{ d.alerts_open || 0 }}<small>条</small></div>
        <div class="sub"><router-link to="/merchant/devices">查看告警 →</router-link></div>
      </div>
    </div>

    <div class="grid cols-2 mt16">
      <div class="card">
        <h3>待办订单 <small>接单 → 分配货位 → 拣货 → 打包 → 上架</small></h3>
        <div v-if="todo.length === 0" class="empty">暂无待办，点右侧“模拟平台推单”试试 👉</div>
        <div v-for="o in todo" :key="o.id" class="alert-line" style="align-items:center">
          <div style="flex:1;min-width:0">
            <div class="row" style="gap:6px">
              <span class="badge" :class="badgeOf(o.status)">{{ STATUS_TEXT[o.status] }}</span>
              <b class="mono">{{ o.platform_order_no }}</b>
              <span class="muted small">{{ PLATFORM_TEXT[o.platform] }} · 尾号 {{ o.buyer_phone_tail }}</span>
            </div>
            <div class="small muted mt8">{{ o.item_qty }} 件 · ¥{{ yuan(o.total_cents) }}<span v-if="o.slot_codes"> · 货位 <b>{{ o.slot_codes }}</b></span></div>
          </div>
          <button class="btn primary sm" :disabled="busy === o.id" @click="advance(o)">{{ nextAction(o.status).label }}</button>
          <router-link class="btn sm" :to="'/merchant/orders/' + o.id">详情</router-link>
        </div>
      </div>

      <div>
        <div class="card">
          <h3>模拟平台推单 <small>生产环境由美团/饿了么开放平台推送</small></h3>
          <div class="row">
            <button class="btn primary" :disabled="simulating" @click="simulate('MEITUAN')">模拟美团闪购推单</button>
            <button class="btn" :disabled="simulating" @click="simulate('ELEME')">模拟饿了么推单</button>
          </div>
          <div class="small muted mt8">随机选择 1–2 个有库存的商品，生成一笔“待接单”订单（自动幂等去重）。</div>
        </div>

        <div class="card">
          <h3>骑手取货入口 <small>骑手扫店门二维码后打开</small></h3>
          <div class="code-box">/rider/{{ doorToken }}</div>
          <div class="row mt12">
            <a class="btn primary" :href="'/rider/' + doorToken" target="_blank" rel="noopener">打开骑手取货页 ↗</a>
            <button class="btn" @click="copyLink">{{ copied ? '已复制链接' : '复制链接' }}</button>
          </div>
          <div class="small muted mt8">骑手输入买家手机尾号（如种子订单 <b>3721</b>）核验后，店门 30 秒内单次开门，并按货位指引取货。</div>
        </div>

        <div class="card">
          <h3>店门智能锁 <small>摄像头由商家自行部署，不接入系统</small></h3>
          <div v-for="dv in d.devices || []" :key="dv.id" class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--line)">
            <div class="row" style="gap:8px">
              <span class="dot" :class="{ off: dv.status !== 'ONLINE' }"></span>
              <span>{{ dv.name }}</span>
              <span class="muted small mono">{{ dv.sn }}</span>
            </div>
            <div class="row" style="gap:6px">
              <span v-if="dv.type === 'LOCK'" class="badge" :class="dv.door_state === 'OPEN' ? 'warn' : 'ok'">{{ dv.door_state === 'OPEN' ? '门已开' : '已上锁' }}</span>
              <span class="badge" :class="dv.status === 'ONLINE' ? 'gray' : 'danger'">{{ dv.status === 'ONLINE' ? '在线' : '离线' }}</span>
            </div>
          </div>
          <div class="small muted mt8">摄像头不在系统采购与管理范围内：由商家自购自装、自行查看与存储，系统不拉流、不存储、不采集视频。</div>
        </div>
      </div>
    </div>

    <div class="card mt16">
      <h3>最近订单 <router-link class="small" to="/merchant/orders">全部订单 →</router-link></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>订单号</th><th>平台</th><th>件数</th><th>货位</th><th class="num">金额</th><th>状态</th><th>下单时间</th><th></th></tr></thead>
          <tbody>
            <tr v-for="o in d.recent || []" :key="o.id" class="click" @click="$router.push('/merchant/orders/' + o.id)">
              <td class="mono">{{ o.platform_order_no }}</td>
              <td>{{ PLATFORM_TEXT[o.platform] }}</td>
              <td>{{ o.item_qty }}</td>
              <td class="mono">{{ o.slot_codes || '—' }}</td>
              <td class="num">¥{{ yuan(o.total_cents) }}</td>
              <td><span class="badge" :class="badgeOf(o.status)">{{ STATUS_TEXT[o.status] }}</span></td>
              <td class="muted">{{ fmtTime(o.created_at) }}</td>
              <td><span class="muted">→</span></td>
            </tr>
            <tr v-if="!(d.recent || []).length"><td colspan="8" class="empty">暂无订单</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { fmtTime, get, PLATFORM_TEXT, post, STATUS_TEXT, yuan } from '../api.js';

const d = ref({ counts: {}, today: {}, wallet: {}, devices: [], recent: [] });
const todoList = ref([]);
const doorToken = computed(() => d.value.store?.door_qr_token || '');
const busy = ref('');
const simulating = ref(false);
const toast = ref('');
const toastErr = ref(false);
const copied = ref(false);

const todo = computed(() => todoList.value);

function badgeOf(s) {
  return {
    PENDING_ACCEPT: 'warn', ACCEPTED: 'purple', ALLOCATED: 'purple', PICKING: 'purple', PACKED: 'purple',
    STORED: '', COMPLETED: 'ok', CANCELLED: 'gray',
  }[s] || 'gray';
}

function nextAction(status) {
  return {
    PENDING_ACCEPT: { label: '接单', path: 'accept' },
    ACCEPTED: { label: '分配货位', path: 'allocate' },
    ALLOCATED: { label: '开始拣货', path: 'pick' },
    PICKING: { label: '打包完成', path: 'pack' },
    PACKED: { label: '上架货位', path: 'store' },
  }[status] || { label: '—', path: '' };
}

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}

async function load() {
  try {
    const [dd, td] = await Promise.all([
      get('/api/dashboard'),
      get('/api/orders?status=PENDING_ACCEPT,ACCEPTED,ALLOCATED,PICKING,PACKED&limit=30'),
    ]);
    d.value = dd;
    todoList.value = td;
  } catch (e) {
    tip(e.message, true);
  }
}

async function advance(o) {
  const act = nextAction(o.status);
  if (!act.path) return;
  busy.value = o.id;
  try {
    await post(`/api/orders/${o.id}/${act.path}`, {});
    tip(`已${act.label}`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function simulate(platform) {
  simulating.value = true;
  try {
    const r = await post('/api/orders/simulate', { platform });
    tip(`已生成${PLATFORM_TEXT[platform]}订单 ${r.order.platform_order_no}（尾号 ${r.order.buyer_phone_tail}）`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    simulating.value = false;
  }
}

async function copyLink() {
  const url = location.origin + '/rider/' + (d.value.store?.door_qr_token || '');
  try {
    await navigator.clipboard.writeText(url);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch (e) {
    tip(url);
  }
}

onMounted(load);
</script>
