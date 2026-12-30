<template>
  <div>
    <div class="card">
      <h3>新增商品 <small>录入商家真实 SKU，随后在「货位与库存」里把商品绑到编号货位即可码货</small></h3>
      <form class="form-grid" @submit.prevent="create">
        <div>
          <label>SKU 编码</label>
          <input class="input" v-model="form.skuCode" placeholder="如 SKU-009" required />
        </div>
        <div>
          <label>商品名称</label>
          <input class="input" v-model="form.name" placeholder="如 超薄避孕套 12 只装" required />
        </div>
        <div>
          <label>分类（可选）</label>
          <input class="input" v-model="form.category" placeholder="如 避孕套 / 润滑液" />
        </div>
        <div>
          <label>售价（元）</label>
          <input class="input" type="number" step="0.01" min="0" v-model.number="form.priceYuan" placeholder="39.90" required />
        </div>
        <div>
          <label>初始库存</label>
          <input class="input" type="number" min="0" step="1" v-model.number="form.onHand" />
        </div>
        <div>
          <label>安全库存预警线</label>
          <input class="input" type="number" min="0" step="1" v-model.number="form.safety" />
        </div>
        <div class="check-line">
          <label><input type="checkbox" v-model="form.medicalFlag" /> 具有医疗器械属性（如验孕棒、部分避孕套）</label>
        </div>
        <div class="form-actions">
          <button class="btn primary" :disabled="busy" type="submit">{{ busy ? '保存中…' : '添加商品' }}</button>
        </div>
      </form>
    </div>

    <div class="card">
      <h3>批量导入 <small>每行一个商品：SKU编码,商品名称,售价(元),初始库存（可选安全库存）；支持从表格直接复制</small></h3>
      <textarea class="input" rows="5" v-model="bulkText" placeholder="SKU-101,商品A,29.90,20&#10;SKU-102,商品B,59.00,10"></textarea>
      <div class="row mt12">
        <button class="btn primary" :disabled="busy || !bulkText.trim()" @click="importBulk">批量导入</button>
        <span class="small muted">重复 SKU 会跳过并提示，不会覆盖已有商品</span>
      </div>
      <div v-if="bulkResult" class="small mt8" :style="{ color: bulkResult.err ? 'var(--danger)' : 'var(--ok)' }">{{ bulkResult.msg }}</div>
    </div>

    <div class="card">
      <h3>商品清单 <small>共 {{ products.length }} 个 SKU；修改售价或上下架即时生效</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>SKU</th><th>商品名称</th><th>分类</th><th class="num">售价(元)</th><th class="num">在库/可用</th><th>绑定货位</th><th>状态 / 操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="p in products" :key="p.id">
              <td class="mono">{{ p.sku_code }}</td>
              <td>{{ p.name }} <span v-if="p.medical_flag" class="badge gray">器械</span></td>
              <td class="muted">{{ p.category || '—' }}</td>
              <td class="num"><input class="input" style="width:84px;padding:5px 8px" type="number" step="0.01" min="0" v-model.number="edit[p.id].priceYuan" /></td>
              <td class="num">{{ p.on_hand ?? 0 }} / {{ (p.on_hand ?? 0) - (p.reserved ?? 0) }}</td>
              <td class="mono">{{ p.bound_slots || '未绑定' }}</td>
              <td>
                <div class="row" style="gap:6px;flex-wrap:nowrap">
                  <span class="badge" :class="p.status === 'ON' ? 'ok' : 'gray'">{{ p.status === 'ON' ? '上架' : '下架' }}</span>
                  <button class="btn sm" :disabled="busy === p.id" @click="save(p)">保存</button>
                  <button class="btn sm" :disabled="busy === p.id" @click="toggle(p)">{{ p.status === 'ON' ? '下架' : '上架' }}</button>
                </div>
              </td>
            </tr>
            <tr v-if="products.length === 0"><td colspan="7" class="empty">暂无商品，请先添加</td></tr>
          </tbody>
        </table>
      </div>
      <div class="small muted mt12">提示：货位编号不含商品名，骑手取货页只看到编号与数量；隐私商品默认启用隐私保护标记。</div>
    </div>

    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { get, post, put, yuan } from '../api.js';

const products = ref([]);
const edit = reactive({});
const form = reactive({ skuCode: '', name: '', category: '', priceYuan: 0, onHand: 0, safety: 5, medicalFlag: false });
const bulkText = ref('');
const bulkResult = ref(null);
const busy = ref('');
const toast = ref('');
const toastErr = ref(false);

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2600);
}

async function load() {
  try {
    products.value = await get('/api/products');
    for (const p of products.value) edit[p.id] = { priceYuan: Number(yuan(p.price_cents)) };
  } catch (e) {
    tip(e.message, true);
  }
}

async function create() {
  busy.value = true;
  try {
    const r = await post('/api/products', {
      skuCode: form.skuCode.trim(), name: form.name.trim(), category: form.category.trim(),
      priceYuan: Number(form.priceYuan), onHand: Number(form.onHand), safety: Number(form.safety),
      medicalFlag: form.medicalFlag,
    });
    tip(`已添加 ${r.sku_code} ${r.name}`);
    form.skuCode = ''; form.name = ''; form.category = ''; form.priceYuan = 0; form.onHand = 0; form.medicalFlag = false;
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function importBulk() {
  busy.value = 'bulk';
  bulkResult.value = null;
  const lines = bulkText.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let ok = 0;
  const fails = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(/[,，\t]/).map((c) => c.trim());
    const [skuCode, name, price, onHand, safety] = cols;
    if (!skuCode || !name || price === undefined || Number.isNaN(Number(price))) {
      fails.push(`第 ${i + 1} 行格式错误`);
      continue;
    }
    try {
      await post('/api/products', {
        skuCode, name, priceYuan: Number(price),
        onHand: Number(onHand || 0), safety: Number(safety || 5),
      });
      ok++;
    } catch (e) {
      fails.push(`${skuCode}: ${e.message}`);
    }
  }
  bulkResult.value = { err: fails.length > 0, msg: `成功 ${ok} 条${fails.length ? '；跳过/失败：' + fails.slice(0, 5).join('；') : ''}` };
  if (ok > 0) { bulkText.value = ''; await load(); }
  busy.value = '';
}

async function save(p) {
  busy.value = p.id;
  try {
    await put(`/api/products/${p.id}`, { priceYuan: Number(edit[p.id].priceYuan) });
    tip(`${p.name} 已保存`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

async function toggle(p) {
  busy.value = p.id;
  try {
    await put(`/api/products/${p.id}`, { status: p.status === 'ON' ? 'OFF' : 'ON' });
    tip(`${p.name} 已${p.status === 'ON' ? '下架' : '上架'}`);
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

onMounted(load);
</script>
