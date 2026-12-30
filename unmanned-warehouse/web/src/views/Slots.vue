<template>
  <div>
    <div class="card">
      <h3>新增编号货位 <small>按门店实际货架/区域编号录入，如 A-01、C-03</small></h3>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <input class="input" style="max-width:150px" v-model="newSlot.code" placeholder="货位编号，如 C-01" />
        <input class="input" style="max-width:200px" v-model="newSlot.zone" placeholder="区域说明（可选）" />
        <button class="btn primary" :disabled="busy === 'newslot'" @click="addSlot">新增货位</button>
      </div>
    </div>

    <div class="card">
      <h3>取货区编号货位 <small>卖家把预包装商品按编号上架；骑手取货页只显示货位编号＋数量，不显示商品名</small></h3>
      <div class="slot-grid">
        <div v-for="s in slots" :key="s.id" class="slot" :class="s.status === 'BOUND' ? 'bound' : (s.bound_sku_id ? '' : 'free')">
          <div class="between">
            <span class="code">{{ s.code }}</span>
            <span class="badge" :class="s.status === 'BOUND' ? 'warn' : 'ok'">{{ s.status === 'BOUND' ? '待取件' : '空闲' }}</span>
          </div>
          <div class="meta">{{ s.zone }}</div>
          <template v-if="s.status === 'BOUND'">
            <div class="small mt8">订单 <b class="mono">{{ s.order_no }}</b></div>
            <div class="small muted">{{ s.sku_name || '' }}</div>
          </template>
          <template v-else>
            <div class="small muted mt8">{{ s.sku_name ? '固定商品：' + s.sku_name : '未绑定商品（任意商品可用）' }}</div>
            <div class="row mt8" style="gap:6px">
              <select class="select" style="padding:5px 8px;font-size:12px" v-model="draft[s.id]">
                <option value="">不绑定商品</option>
                <option v-for="p in products" :key="p.id" :value="p.id">{{ p.sku_code }} {{ p.name }}</option>
              </select>
              <button class="btn sm" :disabled="busy === s.id" @click="bind(s)">保存</button>
            </div>
          </template>
        </div>
      </div>
      <div class="small muted mt12">规则：分配货位时优先使用该商品的固定货位，其次使用未绑定商品的空闲货位；骑手取货确认后货位自动释放。</div>
    </div>

    <div class="card">
      <h3>库存账本 <small>本地库存为事实源，平台库存为投影；所有变动写流水</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>商品</th><th>SKU</th><th class="num">在库</th><th class="num">预占</th><th class="num">可用</th><th class="num">安全库存</th><th>补货</th></tr></thead>
          <tbody>
            <tr v-for="p in products" :key="p.id">
              <td>{{ p.name }} <span v-if="p.medical_flag" class="badge gray">医疗器械属性</span></td>
              <td class="mono">{{ p.sku_code }}</td>
              <td class="num"><b>{{ p.on_hand ?? 0 }}</b></td>
              <td class="num">{{ p.reserved ?? 0 }}</td>
              <td class="num">
                <span :class="{ 'badge danger': (p.on_hand - p.reserved) <= 0, 'badge warn': (p.on_hand - p.reserved) > 0 && (p.on_hand - p.reserved) <= p.safety }">{{ p.on_hand - p.reserved }}</span>
              </td>
              <td class="num">{{ p.safety }}</td>
              <td>
                <div class="row" style="gap:6px;flex-wrap:nowrap">
                  <input class="input" style="width:72px;padding:5px 8px" type="number" min="1" v-model.number="restock[p.id]" />
                  <button class="btn sm" :disabled="busy === 'in' + p.id" @click="inbound(p)">入库</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h3>库存流水 <small>最近 30 条</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>时间</th><th>商品</th><th>类型</th><th class="num">数量</th><th>关联订单</th><th>操作人</th><th>备注</th></tr></thead>
          <tbody>
            <tr v-for="m in movements" :key="m.id">
              <td class="muted">{{ fmtTime(m.created_at) }}</td>
              <td>{{ m.sku_name }}</td>
              <td><span class="badge" :class="moveBadge(m.type)">{{ moveText(m.type) }}</span></td>
              <td class="num">{{ m.qty > 0 ? '+' + m.qty : m.qty }}</td>
              <td class="mono">{{ m.order_id || '—' }}</td>
              <td>{{ m.operator || '—' }}</td>
              <td class="muted">{{ m.note }}</td>
            </tr>
            <tr v-if="movements.length === 0"><td colspan="7" class="empty">暂无流水</td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { fmtTime, get, post, yuan } from '../api.js';

const slots = ref([]);
const products = ref([]);
const movements = ref([]);
const draft = reactive({});
const restock = reactive({});
const newSlot = reactive({ code: '', zone: '' });
const busy = ref('');
const toast = ref('');
const toastErr = ref(false);

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2400);
}
function moveText(t) {
  return { RESERVE: '预占', RELEASE: '释放', DEDUCT: '取货扣减', INBOUND: '补货入库', ADJUST: '调整' }[t] || t;
}
function moveBadge(t) {
  return { RESERVE: 'warn', RELEASE: 'gray', DEDUCT: '', INBOUND: 'ok', ADJUST: 'purple' }[t] || 'gray';
}

async function load() {
  try {
    const [s, p, inv] = await Promise.all([get('/api/slots'), get('/api/products'), get('/api/inventory')]);
    slots.value = s;
    products.value = p;
    movements.value = inv.movements;
    for (const x of s) draft[x.id] = x.bound_sku_id || '';
  } catch (e) {
    tip(e.message, true);
  }
}

async function addSlot() {
  const code = String(newSlot.code || '').trim();
  if (!code) { tip('请输入货位编号', true); return; }
  busy.value = 'newslot';
  try {
    const r = await post('/api/slots', { code, zone: newSlot.zone });
    tip(`货位 ${r.code} 已新增，可在下方绑定商品`);
    newSlot.code = ''; newSlot.zone = '';
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function bind(s) {
  busy.value = s.id;
  try {
    await post(`/api/slots/${s.id}/bind`, { skuId: draft[s.id] || null });
    tip(`货位 ${s.code} 已更新`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function inbound(p) {
  const qty = Number(restock[p.id] || 0);
  if (!Number.isInteger(qty) || qty <= 0) { tip('请输入正整数补货数量', true); return; }
  busy.value = 'in' + p.id;
  try {
    const r = await post(`/api/inventory/${p.id}/inbound`, { qty });
    tip(`${p.name} 补货 ${qty} 件，在库 ${r.on_hand} 件`);
    restock[p.id] = null;
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

onMounted(load);
</script>
