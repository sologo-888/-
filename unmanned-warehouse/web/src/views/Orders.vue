<template>
  <div>
    <div class="between mb12">
      <div class="tabs" style="margin-bottom:0">
        <span v-for="t in tabs" :key="t.key" class="tab" :class="{ active: tab === t.key }" @click="tab = t.key">
          {{ t.label }}<span class="n">{{ countOf(t.key) }}</span>
        </span>
      </div>
      <div class="row">
        <button class="btn" @click="load">刷新</button>
        <button class="btn primary" :disabled="simulating" @click="simulate('MEITUAN')">模拟美团推单</button>
        <button class="btn" :disabled="simulating" @click="simulate('ELEME')">模拟饿了么推单</button>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>订单号</th><th>平台</th><th>尾号</th><th>件数</th><th>货位</th><th class="num">金额</th>
              <th>状态</th><th>打赏</th><th>下单时间</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in list" :key="o.id">
              <td class="mono"><router-link :to="'/merchant/orders/' + o.id">{{ o.platform_order_no }}</router-link></td>
              <td>{{ PLATFORM_TEXT[o.platform] }}</td>
              <td class="mono">{{ o.buyer_phone_tail }}</td>
              <td>{{ o.item_qty }}</td>
              <td class="mono">{{ o.slot_codes || '—' }}</td>
              <td class="num">¥{{ yuan(o.total_cents) }}</td>
              <td><span class="badge" :class="badgeOf(o.status)">{{ STATUS_TEXT[o.status] }}</span></td>
              <td>
                <span v-if="o.reward_status !== 'NONE'" class="badge" :class="rewardBadge(o.reward_status)">{{ REWARD_STATUS[o.reward_status] }}</span>
                <span v-else class="muted">—</span>
              </td>
              <td class="muted">{{ fmtTime(o.created_at) }}</td>
              <td>
                <div class="row" style="gap:6px;flex-wrap:nowrap">
                  <button v-if="nextAction(o.status).path" class="btn primary sm" :disabled="busy === o.id" @click="advance(o)">{{ nextAction(o.status).label }}</button>
                  <button v-if="canCancel(o.status)" class="btn danger sm" :disabled="busy === o.id" @click="cancel(o)">取消</button>
                  <router-link class="btn sm" :to="'/merchant/orders/' + o.id">详情</router-link>
                </div>
              </td>
            </tr>
            <tr v-if="list.length === 0"><td colspan="10" class="empty">没有符合条件的订单</td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { fmtTime, get, PLATFORM_TEXT, post, REWARD_STATUS, STATUS_TEXT, yuan } from '../api.js';

const all = ref([]);
const tab = ref('ALL');
const busy = ref('');
const simulating = ref(false);
const toast = ref('');
const toastErr = ref(false);

const tabs = [
  { key: 'ALL', label: '全部' },
  { key: 'PENDING_ACCEPT', label: '待接单' },
  { key: 'ACCEPTED', label: '已接单' },
  { key: 'ALLOCATED', label: '已分配货位' },
  { key: 'PICKING', label: '备货中' },
  { key: 'PACKED', label: '已打包' },
  { key: 'STORED', label: '待取件' },
  { key: 'COMPLETED', label: '已完成' },
  { key: 'CANCELLED', label: '已取消' },
];

const list = computed(() => (tab.value === 'ALL' ? all.value : all.value.filter((o) => o.status === tab.value)));
const countOf = (k) => (k === 'ALL' ? all.value.length : all.value.filter((o) => o.status === k).length);

function badgeOf(s) {
  return {
    PENDING_ACCEPT: 'warn', ACCEPTED: 'purple', ALLOCATED: 'purple', PICKING: 'purple', PACKED: 'purple',
    STORED: '', COMPLETED: 'ok', CANCELLED: 'gray',
  }[s] || 'gray';
}
function rewardBadge(s) {
  return { ISSUED: 'warn', CLAIMED: 'ok', REFUNDED: 'gray', FAILED: 'danger' }[s] || 'gray';
}
function canCancel(s) {
  return ['PENDING_ACCEPT', 'ACCEPTED', 'ALLOCATED', 'PICKING', 'PACKED', 'STORED'].includes(s);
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
    all.value = await get('/api/orders?limit=200');
  } catch (e) {
    tip(e.message, true);
  }
}

async function advance(o) {
  const act = nextAction(o.status);
  busy.value = o.id;
  try {
    await post(`/api/orders/${o.id}/${act.path}`, {});
    tip(`已${act.label}：${o.platform_order_no}`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function cancel(o) {
  const reason = window.prompt('取消原因（将释放预占库存与货位）', '买家取消/缺货');
  if (reason === null) return;
  busy.value = o.id;
  try {
    await post(`/api/orders/${o.id}/cancel`, { reason });
    tip('订单已取消');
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
    tip(`已生成订单 ${r.order.platform_order_no}（尾号 ${r.order.buyer_phone_tail}）`);
    tab.value = 'PENDING_ACCEPT';
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    simulating.value = false;
  }
}

onMounted(load);
</script>
