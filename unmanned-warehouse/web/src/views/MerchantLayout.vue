<template>
  <div class="layout">
    <aside class="sidebar">
      <div class="brand">
        <div class="logo">仓</div>
        <div>
          <b>无人仓</b>
          <small>商家端 · 履约 SaaS</small>
        </div>
      </div>
      <nav class="nav">
        <div class="sec">经营</div>
        <router-link to="/merchant" exact-active-class="active" :class="{ active: $route.name === 'dashboard' }">工作台</router-link>
        <router-link to="/merchant/orders" active-class="active">订单</router-link>
        <router-link to="/merchant/products" active-class="active">商品管理</router-link>
        <router-link to="/merchant/slots" active-class="active">货位与库存</router-link>
        <div class="sec">资金</div>
        <router-link to="/merchant/wallet" active-class="active">钱包与打赏</router-link>
        <div class="sec">门店</div>
        <router-link to="/merchant/devices" active-class="active">智能锁与告警</router-link>
        <a v-if="doorToken" :href="'/rider/' + doorToken" target="_blank" rel="noopener">骑手取货页 ↗</a>
      </nav>
      <div class="foot">核心闭环 MVP · v1.3<br />数据：本机 SQLite（演示）</div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="title">{{ pageTitle }}</div>
        <div class="who">
          <span class="badge gray">{{ roleText }}</span>
          <span>{{ session.user?.name }}</span>
          <span class="muted">|</span>
          <span class="muted">{{ storeName }}</span>
          <button class="btn sm" @click="logout">退出</button>
        </div>
      </header>
      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { get, post, session, setSession } from '../api.js';

const route = useRoute();
const router = useRouter();
const doorToken = ref('');
const storeName = ref('');
const me = ref(null);

const pageTitle = computed(() => route.meta.title || '工作台');
const roleText = computed(() => ({ OWNER: '店主', PICKER: '拣货员', OPS: '运营' }[session.user?.role] || ''));

onMounted(async () => {
  try {
    me.value = await get('/api/auth/me');
    doorToken.value = me.value.store?.door_qr_token || '';
    storeName.value = me.value.store?.name || me.value.tenant?.name || '';
  } catch (e) { /* 401 已由 api 处理 */ }
});

async function logout() {
  try { await post('/api/auth/logout', {}); } catch (e) { /* ignore */ }
  setSession('', null);
  router.replace('/login');
}
</script>
