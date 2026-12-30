<template>
  <div>
    <div class="card">
      <h3>店门智能锁 <small>系统只接入智能锁；摄像头由商家自行部署，不接入系统（演示为模拟设备）</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>设备</th><th>类型</th><th>SN</th><th>状态</th><th>门状态</th><th class="num">电量</th><th>最后心跳</th></tr></thead>
          <tbody>
            <tr v-for="d in devices" :key="d.id">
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
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h3>告警 <small>未处理告警优先展示；由商家或平台共享客服处理</small></h3>
      <div v-for="a in alerts" :key="a.id" class="alert-line">
        <span class="badge" :class="levelBadge(a.level)">{{ levelText(a.level) }}</span>
        <div style="flex:1">
          <div><b>{{ a.title }}</b> <span class="muted small">· {{ fmtTime(a.created_at) }}</span></div>
          <div class="small muted">{{ a.detail }}</div>
        </div>
        <button v-if="a.status === 'OPEN'" class="btn sm" :disabled="busy === a.id" @click="resolve(a)">标记已处理</button>
        <span v-else class="badge ok">已处理</span>
      </div>
      <div v-if="alerts.length === 0" class="empty">暂无告警</div>
    </div>

    <div class="card">
      <h3>开门记录 <small>骑手扫码核验与运营远程开门，每次一条</small></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>时间</th><th>方式</th><th>核验 / 操作人</th><th>订单</th><th>状态</th><th>指令号</th><th>原因</th></tr></thead>
          <tbody>
            <tr v-for="u in unlocks" :key="u.id">
              <td class="muted">{{ fmtTime(u.issued_at) }}</td>
              <td>{{ methodText(u.method) }}</td>
              <td>{{ u.phone_tail ? '买家尾号 ' + u.phone_tail : (u.operator || '—') }}</td>
              <td class="mono">{{ u.platform_order_no || '—' }}</td>
              <td><span class="badge" :class="u.status === 'SUCCESS' ? 'ok' : 'gray'">{{ u.status }}</span></td>
              <td class="mono">{{ u.command_id }}</td>
              <td class="muted">{{ u.reason_code || '—' }}</td>
            </tr>
            <tr v-if="unlocks.length === 0"><td colspan="7" class="empty">暂无开门记录</td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-if="toast" class="toast" :class="{ err: toastErr }">{{ toast }}</div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { fmtTime, get, post } from '../api.js';

const devices = ref([]);
const alerts = ref([]);
const unlocks = ref([]);
const busy = ref('');
const toast = ref('');
const toastErr = ref(false);

function tip(msg, isErr = false) {
  toast.value = msg;
  toastErr.value = isErr;
  setTimeout(() => { if (toast.value === msg) toast.value = ''; }, 2400);
}
function levelText(l) { return { INFO: '提示', WARN: '警告', CRITICAL: '严重' }[l] || l; }
function levelBadge(l) { return { INFO: '', WARN: 'warn', CRITICAL: 'danger' }[l] || 'gray'; }
function methodText(m) { return { QR_TAIL: '扫码＋尾号', REMOTE: '远程开门', OFFLINE: '离线码' }[m] || m; }

async function load() {
  try {
    const [d, a, u] = await Promise.all([get('/api/devices'), get('/api/alerts'), get('/api/unlocks')]);
    devices.value = d;
    alerts.value = a;
    unlocks.value = u;
  } catch (e) {
    tip(e.message, true);
  }
}

async function resolve(a) {
  busy.value = a.id;
  try {
    await post(`/api/alerts/${a.id}/resolve`, {});
    tip('已标记处理');
    await load();
  } catch (e) {
    tip(e.message, true);
  } finally {
    busy.value = '';
  }
}

onMounted(load);
</script>
