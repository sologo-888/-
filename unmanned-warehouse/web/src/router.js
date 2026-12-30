import { createRouter, createWebHistory } from 'vue-router';
import { session } from './api.js';

const routes = [
  { path: '/login', name: 'login', component: () => import('./views/Login.vue'), meta: { public: true } },
  {
    path: '/merchant',
    component: () => import('./views/MerchantLayout.vue'),
    meta: { roles: ['OWNER', 'PICKER'] },
    children: [
      { path: '', name: 'dashboard', component: () => import('./views/Dashboard.vue'), meta: { title: '工作台' } },
      { path: 'orders', name: 'orders', component: () => import('./views/Orders.vue'), meta: { title: '订单' } },
      { path: 'orders/:id', name: 'order-detail', component: () => import('./views/OrderDetail.vue'), meta: { title: '订单详情' } },
      { path: 'products', name: 'products', component: () => import('./views/Products.vue'), meta: { title: '商品管理' } },
      { path: 'slots', name: 'slots', component: () => import('./views/Slots.vue'), meta: { title: '货位与库存' } },
      { path: 'wallet', name: 'wallet', component: () => import('./views/Wallet.vue'), meta: { title: '钱包与打赏' } },
      { path: 'devices', name: 'devices', component: () => import('./views/Devices.vue'), meta: { title: '设备与告警' } },
    ],
  },
  { path: '/ops', name: 'ops', component: () => import('./views/Ops.vue'), meta: { roles: ['OPS'] } },
  { path: '/rider/:token', name: 'rider', component: () => import('./views/Rider.vue'), meta: { public: true } },
  { path: '/', redirect: () => (session.user ? (session.user.role === 'OPS' ? '/ops' : '/merchant') : '/login') },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({ history: createWebHistory(), routes });

router.beforeEach((to) => {
  if (to.meta.public) return true;
  if (!session.token || !session.user) return { path: '/login', query: { redirect: to.fullPath } };
  const roles = to.matched.find((r) => r.meta.roles)?.meta.roles;
  if (roles && !roles.includes(session.user.role)) {
    return session.user.role === 'OPS' ? '/ops' : '/merchant';
  }
  return true;
});

export default router;
