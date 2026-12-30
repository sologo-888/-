<template>
  <div>
    <div class="kpis">
      <div class="kpi">
        <div class="label">钱包余额</div>
        <div class="value">¥{{ yuan(w.account?.balance_cents) }}</div>
        <div class="sub">低于 ¥{{ yuan(w.account?.warn_threshold_cents) }} 时提醒充值</div>
      </div>
      <div class="kpi ok">
        <div class="label">今日充值</div>
        <div class="value">¥{{ yuan(w.summary?.today_recharge_cents) }}</div>
        <div class="sub">支付机构回调入账（模拟）</div>
      </div>
      <div class="kpi">
        <div class="label">今日打赏支出</div>
        <div class="value">¥{{ yuan(w.summary?.today_reward_cents) }}</div>
        <div class="sub">每单自动发放</div>
      </div>
      <div class="kpi">
        <div class="label">今日超时退回</div>
        <div class="value">¥{{ yuan(w.summary?.today_refund_cents) }}</div>
        <div class="sub">24 小时未领取自动退回</div>
      </div>
      <div class="kpi">
        <div class="label">待骑手领取</div>
        <div class="value">{{ w.summary?.reward_issued_pending_cnt || 0 }}<small>笔</small></div>
        <div class="sub">已领取 {{ w.summary?.reward_claimed_cnt || 0 }} 笔 · 已退回 {{ w.summary?.reward_refunded_cnt || 0 }} 笔</div>
      </div>
    </div>

    <div class="grid cols-2 mt16">
      <div class="card">
        <h3>充值 <small>充值资金进入持牌支付机构存管账户，平台只记账</small></h3>
        <div class="row mb12">
          <button v-for="a in [10000, 20000, 50000, 100000]" :key="a" class="btn sm" :class="{ primary: amount === a }" @click="amount = a">¥{{ a / 100 }}</button>
          <input class="input" style="width:110px" type="number" min="1" v-model.number="custom" placeholder="自定义金额" @input="amount = Math.round(Number(custom) * 100)" />
        </div>
        <div class="form-grid">
          <div class="field">
            <label>充值渠道</label>
            <select class="select" v-model="channel">
              <option value="WECHAT">微信支付</option>
              <option value="ALIPAY">支付宝</option>
              <option value="BANK">对公转账</option>
            </select>
          </div>
          <div class="field">
            <label>金额（元）</label>
            <div class="row" style="height:36px"><b style="font-size:18px">¥{{ yuan(amount) }}</b></div>
          </div>
          <button class="btn primary" :disabled="busy || amount < 100" @click="recharge">创建充值单</button>
        </div>

        <div class="mt16">
          <div class="small muted mb8">最近充值单</div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>时间</th><th class="num">金额</th><th>渠道</th><th>状态</th><th>商户单号</th><th></th></tr></thead>
              <tbody>
                <tr v-for="r in w.recharges || []" :key="r.id">
                  <td class="muted">{{ fmtTime(r.created_at) }}</td>
                  <td class="num">¥{{ yuan(r.amount_cents) }}</td>
                  <td>{{ channelText(r.channel) }}</td>
                  <td><span class="badge" :class="r.status === 'PAID' ? 'ok' : 'warn'">{{ r.status === 'PAID' ? '已到账' : '待支付' }}</span></td>
                  <td class="mono">{{ r.out_trade_no }}</td>
                  <td><button v-if="r.status === 'PENDING'" class="btn accent sm" :disabled="busy" @click="pay(r)">模拟支付成功</button></td>
                </tr>
                <tr v-if="!(w.recharges || []).length"><td colspan="6" class="empty">暂无充值记录</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <h3>打赏规则 <small>{{ isOwner ? '仅店主可修改' : '当前账号只读' }}</small></h3>
        <div class="form-grid">
          <div class="field">
            <label>每单基础打赏（元）</label>
            <input class="input" type="number" step="0.5" min="0" v-model.number="rule.base" :disabled="!isOwner" />
          </div>
          <div class="field">
            <label>夜间加价（元）</label>
            <input class="input" type="number" step="0.5" min="0" v-model.number="rule.night" :disabled="!isOwner" />
          </div>
          <div class="field">
            <label>夜间开始</label>
            <input class="input" type="time" v-model="rule.night_start" :disabled="!isOwner" />
          </div>
          <div class="field">
            <label>夜间结束</label>
            <input class="input" type="time" v-model="rule.night_end" :disabled="!isOwner" />
          </div>
          <div class="field">
            <label>单笔上限（元）</label>
            <input class="input" type="number" step="0.5" min="0" v-model.number="rule.max" :disabled="!isOwner" />
          </div>
          <div class="field">
            <label>日封顶（元）</label>
            <input class="input" type="number" step="10" min="0" v-model.number="rule.cap" :disabled="!isOwner" />
          </div>
        </div>
        <div class="row mt12">
          <label class="row small" style="gap:6px"><input type="checkbox" v-model="rule.enabled" :disabled="!isOwner" /> 启用自动打赏</label>
          <button class="btn primary" :disabled="!isOwner || busy" @click="saveRule">保存规则</button>
        </div>
        <div class="small muted mt8">取货确认后自动发放：基础打赏 ＋ 夜间加价，受单笔上限与日封顶约束；未取货、取消、退款订单不打赏。</div>

        <div class="mt16">
          <div class="small muted mb8">打赏单</div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>时间</th><th>订单</th><th class="num">金额</th><th>状态</th><th>领取截止</th></tr></thead>
              <tbody>
                <tr v-for="r in w.rewards || []" :key="r.id">
                  <td class="muted">{{ fmtTime(r.issued_at) }}</td>
                  <td class="mono">{{ r.platform_order_no || r.order_id }}</td>
                  <td class="num">¥{{ yuan(r.amount_cents) }}</td>
                  <td><span class="badge" :class="rewardBadge(r.status)">{{ REWARD_STATUS[r.status] }}</span></td>
                  <td class="muted">{{ fmtTime(r.expire_at) }}</td>
                </tr>
                <tr v-if="!(w.rewards || []).length"><td colspan="5" class="empty">暂无打赏单</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>钱包流水 <small>只追加，不可修改；保留 ≥ 10 年（演示保留全部）</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>时间</th><th>类型</th><th class="num">金额</th><th class="num">变动后余额</th><th>说明</th></tr></thead>
          <tbody>
            <tr v-for="l in w.ledger || []" :key="l.id">
              <td class="muted">{{ fmtTime(l.created_at) }}</td>
              <td><span class="badge" :class="ledgerBadge(l.type)">{{ ledgerText(l.type) }}</span></td>
              <td class="num" :style="{ color: l.amount_cents < 0 ? 'var(--danger)' : 'var(--ok)' }">{{ l.amount_cents > 0 ? '+' : '' }}{{ yuan(l.amount_cents) }}</td>
              <td class="num">¥{{ yuan(l.balance_after) }}</td>
              <td class="muted">{{ l.note }}</td>
            </tr>
            <tr v-if="!(w.ledger || []).length"><td colspan="5" class="empty">暂无流水</td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { fmtTime, get, post, put, REWARD_STATUS, session, yuan } from '../api.js';

const w = ref({ account: {}, summary: {}, ledger: [], recharges: [], rewards: [], rule: {} });
const amount = ref(10000);
const custom = ref(null);
const channel = ref('WECHAT');
const busy = ref(false);
const toast = ref('');
const toastErr = ref(false);
const isOwner = computed(() => session.user?.role === 'OWNER');
const rule = reactive({ enabled: true, base: 2, night: 1, night_start: '22:00', night_end: '06:00', max: 5, cap: 50 });

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}
function channelText(c) { return { WECHAT: '微信支付', ALIPAY: '支付宝', BANK: '对公转账' }[c] || c; }
function rewardBadge(s) { return { ISSUED: 'warn', CLAIMED: 'ok', REFUNDED: 'gray', FAILED: 'danger' }[s] || 'gray'; }
function ledgerText(t) { return { RECHARGE: '充值', REWARD: '打赏支出', REWARD_REFUND: '打赏退回', SERVICE_FEE: '服务费', ADJUST: '调整' }[t] || t; }
function ledgerBadge(t) { return { RECHARGE: 'ok', REWARD: 'warn', REWARD_REFUND: '', SERVICE_FEE: 'purple', ADJUST: 'gray' }[t] || 'gray'; }

async function load() {
  try {
    w.value = await get('/api/wallet');
    const r = w.value.rule;
    if (r) {
      rule.enabled = !!r.enabled;
      rule.base = r.base_cents / 100;
      rule.night = r.night_extra_cents / 100;
      rule.night_start = r.night_start;
      rule.night_end = r.night_end;
      rule.max = r.max_per_order_cents / 100;
      rule.cap = r.daily_cap_cents / 100;
    }
  } catch (e) {
    tip(e.message, true);
  }
}

async function recharge() {
  busy.value = true;
  try {
    const r = await post('/api/wallet/recharge', { amountCents: amount.value, channel: channel.value });
    tip(`充值单已创建（¥${yuan(r.amount_cents)}），请点击“模拟支付成功”完成入账`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function pay(r) {
  busy.value = true;
  try {
    await post(`/api/wallet/recharge/${r.id}/pay`, {});
    tip(`充值 ¥${yuan(r.amount_cents)} 已到账`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

async function saveRule() {
  busy.value = true;
  try {
    await put('/api/reward-rules', {
      enabled: rule.enabled,
      base_cents: Math.round(rule.base * 100),
      night_extra_cents: Math.round(rule.night * 100),
      night_start: rule.night_start,
      night_end: rule.night_end,
      max_per_order_cents: Math.round(rule.max * 100),
      daily_cap_cents: Math.round(rule.cap * 100),
    });
    tip('打赏规则已保存');
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>
