<template>
  <div class="login-wrap">
    <div class="login-hero">
      <div>
        <div class="row">
          <div class="logo" style="width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,#4c8bf5,#7bd3ff);display:grid;place-items:center;font-weight:800;color:#0b2545">仓</div>
          <b style="font-size:17px">无人仓 · 履约系统</b>
        </div>
        <h1>1 把店门智能锁<br />＋ 编号货位<br />撑起一家 24 小时成人用品外卖店</h1>
        <p>骑手凭买家手机尾号扫店门码进店，按订单显示的编号货位直接取货；商家 App 充值余额，每单自动打赏骑手 2 元。摄像头由商家自行部署，不接入系统。</p>
        <div>
          <span class="tag">多租户 SaaS</span><span class="tag">美团闪购 / 饿了么</span><span class="tag">隐私包装</span><span class="tag">钱包与打赏</span>
        </div>
      </div>
      <div class="small" style="color:#9fb6d4">演示环境 · 请勿用于真实交易 · 数据存本机 SQLite</div>
    </div>

    <div class="login-form">
      <div class="box">
        <h2>登录</h2>
        <div class="muted small mb12">使用演示账号进入商家端或平台运营端</div>
        <form @submit.prevent="submit">
          <div class="field mb12">
            <label>账号</label>
            <input class="input lg" v-model.trim="username" placeholder="owner / picker / ops" autocomplete="username" />
          </div>
          <div class="field mb12">
            <label>密码</label>
            <input class="input lg" v-model="password" type="password" placeholder="请输入密码" autocomplete="current-password" />
          </div>
          <div v-if="err" class="badge danger mb12" style="display:block;padding:8px 12px;border-radius:10px">{{ err }}</div>
          <button class="btn primary block lg" :disabled="loading" style="padding:12px">{{ loading ? '登录中…' : '登录' }}</button>
        </form>
        <div class="muted small mt16">一键填入演示账号（密码需自行输入）：</div>
        <div class="demo-acct">
          <button class="btn sm" @click="fill('owner')">店主</button>
          <button class="btn sm" @click="fill('picker')">拣货员</button>
          <button class="btn sm" @click="fill('ops')">平台运营</button>
        </div>
        <div class="card mt20" style="padding:12px 14px;box-shadow:none;background:#f8fafc">
          <div class="small"><b>骑手取货页</b>（无需登录）：<router-link to="/rider/DOOR-8F3K2A">/rider/DOOR-8F3K2A</router-link></div>
          <div class="small muted mt8">模拟“骑手扫店门二维码”后打开的页面，用买家手机尾号核验。</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { post, setSession } from '../api.js';

const router = useRouter();
const route = useRoute();
const username = ref('owner');
const password = ref('');
const err = ref('');
const loading = ref(false);

function fill(u) {
  username.value = u;
  password.value = '';
  err.value = '';
  nextTick(() => document.querySelector('.login-form input[type="password"]')?.focus());
}

async function submit() {
  if (!username.value || !password.value) { err.value = '请输入账号和密码'; return; }
  loading.value = true;
  err.value = '';
  try {
    const r = await post('/api/auth/login', { username: username.value, password: password.value }, { noAuth: true });
    setSession(r.token, r.user);
    const redirect = route.query.redirect;
    if (redirect && typeof redirect === 'string') router.replace(redirect);
    else router.replace(r.user.role === 'OPS' ? '/ops' : '/merchant');
  } catch (e) {
    err.value = e.message || '登录失败';
  } finally {
    loading.value = false;
  }
}
</script>
