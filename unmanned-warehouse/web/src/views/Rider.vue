<template>
  <div class="rider">
    <div class="wrap">
      <div class="rhead">
        <div class="between">
          <h1>骑手取货</h1>
          <span class="badge" style="background:rgba(255,255,255,.14);color:#dbe9ff">{{ store?.storeName || '加载中…' }}</span>
        </div>
        <p v-if="store">{{ store.address }} · 当前待取订单 {{ store.waitingOrders }} 个</p>
        <div class="steps">
          <span :class="{ on: step >= 1 }"></span><span :class="{ on: step >= 2 }"></span><span :class="{ on: step >= 3 }"></span>
        </div>
      </div>

      <div v-if="loadErr" class="rcard">
        <div class="empty">{{ loadErr }}</div>
      </div>

      <!-- 第 1 步：输入任意一种 4 位核验码 -->
      <div v-else-if="step === 1" class="rcard">
        <h3 style="font-size:16px">输入后 4 位核验取货</h3>
        <div class="small muted mt8">以下任意一种后四位均可核验本单，通过后店门自动打开（30 秒内单次有效）：</div>
        <div class="verify-chips mt8">
          <span>收货人手机号</span><span>平台订单号</span><span>配送单号</span><span>骑手手机号</span>
        </div>
        <form @submit.prevent="verify" class="mt12">
          <input class="input tail-input" v-model="tail" inputmode="numeric" maxlength="4" placeholder="····" @input="tail = tail.replace(/\D/g, '').slice(0, 4)" />
          <div v-if="needSuffix" class="mt12">
            <div class="small" style="color:var(--warn);font-weight:600">{{ suffixHint || '匹配到多个待取订单，请再输入该订单的另一种后四位' }}</div>
            <input class="input mt8" v-model="suffix" inputmode="numeric" maxlength="4" placeholder="再输入一种后四位" />
          </div>
          <div v-if="err" class="badge danger mt12" style="display:block;padding:10px 12px;border-radius:12px">{{ err }}</div>
          <button class="btn primary block lg mt12" style="padding:13px" :disabled="busy || tail.length !== 4">{{ busy ? '核验中…' : '核验并开门' }}</button>
        </form>
        <div class="small muted mt16">进店后按货位编号逐位确认取货，取完请关门离店。</div>
      </div>

      <!-- 第 2 步：开门成功，货位指引 -->
      <div v-else-if="step === 2" class="rcard">
        <div class="unlock-ok">
          🔓 店门已开 · {{ countdown > 0 ? '请在 ' + countdown + ' 秒内进店' : '请进店取货' }}
        </div>
        <div class="small muted mt8" style="text-align:center">核验方式：{{ ver.matchLabel }} · 开门指令 <span class="mono">{{ ver.unlock.commandId }}</span> · 单次有效 · 进店后请随手关门</div>

        <div class="between mt16">
          <div>
            <div class="small muted">订单（脱敏）</div>
            <b class="mono">{{ ver.maskedOrderNo }}</b>
          </div>
          <div style="text-align:right">
            <div class="small muted">请到以下货位取货</div>
            <b>共 {{ guide.length }} 个货位</b>
          </div>
        </div>

        <div v-for="g in guide" :key="g.slotCode" class="slot-big" :class="{ done: g.picked }">
          <div>
            <div class="small muted">货位</div>
            <div class="code">{{ g.slotCode }}</div>
            <div class="small">数量 ×{{ g.qty }}</div>
          </div>
          <div>
            <span v-if="g.picked" class="badge ok">已确认取货</span>
            <button v-else class="btn primary" :disabled="busy" @click="pickup(g.slotCode)">确认取货</button>
          </div>
        </div>

        <div v-if="err" class="badge danger mt12" style="display:block;padding:10px 12px;border-radius:12px">{{ err }}</div>
        <div class="small muted mt16">只拿订单货位内的商品，不要进入存储区；取完请关门离店。</div>
      </div>

      <!-- 第 3 步：完成，领取打赏 -->
      <div v-else-if="step === 3" class="rcard">
        <div class="unlock-ok">✅ 取货完成，订单已完成 · 店门已上锁</div>
        <div class="small muted mt8" style="text-align:center">订单 <span class="mono">{{ ver.maskedOrderNo }}</span></div>

        <div class="card mt16" style="box-shadow:none;background:#fafbfd">
          <template v-if="reward && reward.amount_cents > 0">
            <div class="between">
              <div>
                <div class="small muted">商家打赏</div>
                <div style="font-size:28px;font-weight:800;color:var(--accent)">¥{{ yuan(reward.amount_cents) }}</div>
              </div>
              <span class="badge" :class="rewardBadge(reward.status)">{{ REWARD_STATUS[reward.status] }}</span>
            </div>
            <template v-if="reward.status === 'ISSUED'">
              <div class="small muted mt8">选择领取方式，打赏 T+0 到账；24 小时内未领取将自动退回商家余额。</div>
              <div class="row mt12">
                <button class="btn primary" style="flex:1;justify-content:center" :disabled="busy" @click="claim('WECHAT')">领取到微信零钱</button>
                <button class="btn" style="flex:1;justify-content:center" :disabled="busy" @click="claim('ALIPAY')">领取到支付宝</button>
              </div>
            </template>
            <div v-else-if="reward.status === 'CLAIMED'" class="small mt8" style="color:var(--ok);font-weight:600">
              已领取至{{ reward.claim_method === 'WECHAT' ? '微信零钱' : '支付宝' }}
            </div>
            <div v-else-if="reward.status === 'REFUNDED'" class="small mt8 muted">已超过 24 小时领取时限，打赏已退回商家。</div>
          </template>
          <div v-else class="empty">本单无打赏</div>
        </div>

        <div v-if="err" class="badge danger mt12" style="display:block;padding:10px 12px;border-radius:12px">{{ err }}</div>
        <button class="btn block mt16" style="padding:12px" @click="reset">再取一单</button>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { get, post, REWARD_STATUS, yuan } from '../api.js';

const route = useRoute();
const token = route.params.token;

const step = ref(1);
const store = ref(null);
const loadErr = ref('');
const tail = ref('');
const suffix = ref('');
const needSuffix = ref(false);
const suffixHint = ref('');
const ver = ref(null);
const guide = ref([]);
const reward = ref(null);
const err = ref('');
const busy = ref(false);
const toast = ref('');
const toastErr = ref(false);
const nowMs = ref(Date.now());
let timer = null;

const countdown = computed(() => {
  if (!ver.value) return 0;
  const left = Math.ceil((new Date(ver.value.unlock.expiresAt).getTime() - nowMs.value) / 1000);
  return Math.max(0, left);
});

function rewardBadge(s) {
  return { ISSUED: 'warn', CLAIMED: 'ok', REFUNDED: 'gray', FAILED: 'danger' }[s] || 'gray';
}
function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}

async function loadStore() {
  try {
    store.value = await get('/api/rider/store/' + token, { noAuth: true });
  } catch (e) {
    loadErr.value = e.message || '门店二维码无效';
  }
}

async function verify() {
  err.value = '';
  if (tail.value.length !== 4) { err.value = '请输入 4 位数字'; return; }
  busy.value = true;
  try {
    const r = await post('/api/rider/verify', { storeToken: token, phoneTail: tail.value, orderSuffix: needSuffix.value ? suffix.value : undefined }, { noAuth: true });
    if (r.needSuffix) {
      needSuffix.value = true;
      suffixHint.value = r.hint || `后四位 ${tail.value} 匹配到 ${r.count} 个待取订单，请再输入该订单的另一种后四位`;
      err.value = '';
      return;
    }
    ver.value = r;
    guide.value = r.guide;
    reward.value = r.reward;
    step.value = 2;
    nowMs.value = Date.now();
  } catch (e) {
    err.value = e.message || '核验失败';
  } finally {
    busy.value = false;
  }
}

async function pickup(slotCode) {
  err.value = '';
  busy.value = true;
  try {
    const r = await post('/api/rider/pickup', { orderId: ver.value.orderId, slotCode }, { noAuth: true });
    guide.value = r.guide;
    if (r.done) {
      reward.value = r.reward;
      step.value = 3;
    }
  } catch (e) {
    err.value = e.message || '取货确认失败';
  } finally {
    busy.value = false;
  }
}

async function claim(method) {
  err.value = '';
  busy.value = true;
  try {
    const r = await post('/api/rider/reward/claim', { orderId: ver.value.orderId, method }, { noAuth: true });
    reward.value = { ...reward.value, ...r, status: r.status, claim_method: r.claim_method };
    tip(method === 'WECHAT' ? '已领取到微信零钱（模拟）' : '已领取到支付宝（模拟）');
  } catch (e) {
    err.value = e.message || '领取失败';
  } finally {
    busy.value = false;
  }
}

function reset() {
  step.value = 1;
  tail.value = '';
  suffix.value = '';
  needSuffix.value = false;
  suffixHint.value = '';
  ver.value = null;
  guide.value = [];
  reward.value = null;
  err.value = '';
  loadStore();
}

onMounted(() => {
  loadStore();
  timer = setInterval(() => { nowMs.value = Date.now(); }, 1000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>
