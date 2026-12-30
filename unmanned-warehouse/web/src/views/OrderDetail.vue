<template>
  <div v-if="o">
    <div class="between mb12">
      <div class="row">
        <router-link class="btn sm" to="/merchant/orders">← 返回订单</router-link>
        <h2 style="font-size:18px" class="mono">{{ o.platform_order_no }}</h2>
        <span class="badge" :class="badgeOf(o.status)">{{ o.status_label }}</span>
        <span class="badge gray">{{ o.platform_label }}</span>
      </div>
      <div class="row">
        <button v-if="nextAction(o.status).path" class="btn primary" :disabled="busy" @click="advance">{{ nextAction(o.status).label }}</button>
        <button v-if="canCancel" class="btn danger" :disabled="busy" @click="cancel">取消订单</button>
      </div>
    </div>

    <div class="grid cols-2">
      <div class="card">
        <h3>订单信息</h3>
        <dl class="kv">
          <dt>订单号</dt><dd class="mono">{{ o.platform_order_no }}</dd>
          <dt>平台</dt><dd>{{ o.platform_label }}</dd>
          <dt>配送单号</dt><dd class="mono">{{ o.delivery_order_no || '—' }}</dd>
          <dt>骑手核验码（四选一）</dt>
          <dd>
            <div class="verify-code-list">
              <span>收货人手机 <b class="mono">{{ o.buyer_phone_tail }}</b></span>
              <span>平台订单 <b class="mono">{{ String(o.platform_order_no || '').slice(-4) }}</b></span>
              <span>配送单 <b class="mono">{{ String(o.delivery_order_no || '').slice(-4) }}</b></span>
              <span>骑手手机 <b class="mono">{{ String(o.rider_phone || '').slice(-4) }}</b></span>
            </div>
          </dd>
          <dt>收货人</dt><dd>{{ o.receiver_name || '—' }}<span class="muted small">（仅用于配送，不进骑手取货页）</span></dd>
          <dt>收货地址</dt><dd>{{ o.receiver_address || '—' }}</dd>
          <dt>订单金额</dt><dd>¥{{ yuan(o.total_cents) }}</dd>
          <dt>骑手电话</dt><dd class="mono">{{ o.rider_phone || '—' }}</dd>
          <dt>下单时间</dt><dd>{{ fmtTime(o.created_at) }}</dd>
          <dt>接单时间</dt><dd>{{ fmtTime(o.accepted_at) }}</dd>
          <dt>上架时间</dt><dd>{{ fmtTime(o.stored_at) }}</dd>
          <dt>完成时间</dt><dd>{{ fmtTime(o.completed_at) }}</dd>
          <template v-if="o.status === 'CANCELLED'">
            <dt>取消时间</dt><dd>{{ fmtTime(o.cancelled_at) }}</dd>
            <dt>取消原因</dt><dd>{{ o.cancel_reason || '—' }}</dd>
          </template>
        </dl>
      </div>

      <div class="card">
        <h3>打赏信息 <small>取货确认后自动发放，24 小时未领取退回</small></h3>
        <template v-if="o.reward">
          <dl class="kv">
            <dt>打赏金额</dt><dd><b>¥{{ yuan(o.reward.amount_cents) }}</b></dd>
            <dt>状态</dt><dd><span class="badge" :class="rewardBadge(o.reward.status)">{{ REWARD_STATUS[o.reward.status] }}</span></dd>
            <dt>发放时间</dt><dd>{{ fmtTime(o.reward.issued_at) }}</dd>
            <dt>领取截止</dt><dd>{{ fmtTime(o.reward.expire_at) }}</dd>
            <dt v-if="o.reward.claimed_at">领取时间</dt><dd v-if="o.reward.claimed_at">{{ fmtTime(o.reward.claimed_at) }}（{{ o.reward.claim_method === 'WECHAT' ? '微信零钱' : '支付宝' }}）</dd>
            <dt v-if="o.reward.refunded_at">退回时间</dt><dd v-if="o.reward.refunded_at">{{ fmtTime(o.reward.refunded_at) }}</dd>
          </dl>
        </template>
        <div v-else class="empty">{{ o.reward_status === 'FAILED' ? '发放失败：商家钱包余额不足，请充值后联系运营补发' : '订单完成后自动发放打赏（默认 ¥2.00/单）' }}</div>
      </div>
    </div>

    <div class="card mt16">
      <h3>商品明细 <small>货位编号不含商品名，仅订单与商家可见</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>商品</th><th class="num">数量</th><th class="num">单价</th><th>取货货位</th><th>取货确认</th></tr></thead>
          <tbody>
            <tr v-for="it in o.items" :key="it.id">
              <td>{{ it.sku_name }}</td>
              <td class="num">{{ it.qty }}</td>
              <td class="num">¥{{ yuan(it.price_cents) }}</td>
              <td><span class="badge" :class="it.slot_code ? 'purple' : 'gray'">{{ it.slot_code || '待分配' }}</span></td>
              <td>
                <span v-if="it.picked_at" class="badge ok">已取 {{ hm(it.picked_at) }}</span>
                <span v-else class="muted">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="grid cols-2 mt16">
      <div class="card">
        <h3>订单时间线</h3>
        <ul class="timeline">
          <li v-for="ev in o.events" :key="ev.id">
            <div class="t">{{ fmtTime(ev.created_at) }} · {{ ev.actor }}</div>
            <div class="n"><b>{{ EVENT_TEXT[ev.type] || ev.type }}</b>：{{ ev.note }}</div>
          </li>
        </ul>
      </div>
      <div class="card">
        <h3>开门记录 <small>每次开门一条，含指令号</small></h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>时间</th><th>方式</th><th>核验</th><th>状态</th><th>指令号</th></tr></thead>
            <tbody>
              <tr v-for="u in o.unlocks" :key="u.id">
                <td>{{ fmtTime(u.issued_at) }}</td>
                <td>{{ methodText(u.method) }}</td>
                <td class="mono">{{ u.phone_tail ? '尾号 ' + u.phone_tail : (u.operator || '—') }}</td>
                <td><span class="badge" :class="u.status === 'SUCCESS' ? 'ok' : 'gray'">{{ u.status }}</span></td>
                <td class="mono">{{ u.command_id }}</td>
              </tr>
              <tr v-if="!o.unlocks.length"><td colspan="5" class="empty">暂无开门记录</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
  <div v-else class="empty">加载中…</div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { EVENT_TEXT, fmtTime, get, hm, post, REWARD_STATUS, yuan } from '../api.js';

const route = useRoute();
const router = useRouter();
const o = ref(null);
const busy = ref(false);
const toast = ref('');
const toastErr = ref(false);

const canCancel = computed(() => o.value && ['PENDING_ACCEPT', 'ACCEPTED', 'ALLOCATED', 'PICKING', 'PACKED', 'STORED'].includes(o.value.status));

function badgeOf(s) {
  return {
    PENDING_ACCEPT: 'warn', ACCEPTED: 'purple', ALLOCATED: 'purple', PICKING: 'purple', PACKED: 'purple',
    STORED: '', PICKED_UP: '', COMPLETED: 'ok', CANCELLED: 'gray',
  }[s] || 'gray';
}
function rewardBadge(s) {
  return { ISSUED: 'warn', CLAIMED: 'ok', REFUNDED: 'gray', FAILED: 'danger' }[s] || 'gray';
}
function methodText(m) {
  return { QR_TAIL: '扫码＋尾号', REMOTE: '远程开门', OFFLINE: '离线码' }[m] || m;
}
function nextAction(status) {
  return {
    PENDING_ACCEPT: { label: '接单', path: 'accept' },
    ACCEPTED: { label: '分配货位并预占库存', path: 'allocate' },
    ALLOCATED: { label: '开始拣货', path: 'pick' },
    PICKING: { label: '打包完成（隐私返图）', path: 'pack' },
    PACKED: { label: '上架到货位', path: 'store' },
  }[status] || { label: '—', path: '' };
}
function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}

async function load() {
  try {
    o.value = await get('/api/orders/' + route.params.id);
  } catch (e) {
    tip(e.message, true);
  }
}

async function advance() {
  const act = nextAction(o.value.status);
  busy.value = true;
  try {
    await post(`/api/orders/${o.value.id}/${act.path}`, {});
    tip(`已${act.label}`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function cancel() {
  const reason = window.prompt('取消原因（将释放预占库存与货位）', '买家取消/缺货');
  if (reason === null) return;
  busy.value = true;
  try {
    await post(`/api/orders/${o.value.id}/cancel`, { reason });
    tip('订单已取消');
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

watch(() => route.params.id, load);
onMounted(load);
</script>
