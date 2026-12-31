import { reactive } from 'vue';

export const session = reactive({
  token: localStorage.getItem('uw_token') || '',
  user: JSON.parse(localStorage.getItem('uw_user') || 'null'),
});

export function setSession(token, user) {
  session.token = token || '';
  session.user = user || null;
  if (token) localStorage.setItem('uw_token', token);
  else localStorage.removeItem('uw_token');
  if (user) localStorage.setItem('uw_user', JSON.stringify(user));
  else localStorage.removeItem('uw_user');
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body, opts = {}) {
  const headers = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  if (session.token && !opts.noAuth) headers.authorization = 'Bearer ' + session.token;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw new ApiError(0, '网络异常，请确认服务已启动');
  }
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  if (!res.ok) {
    if (res.status === 401 && !opts.noAuth) {
      setSession('', null);
      if (!location.pathname.startsWith('/login')) location.href = '/login';
    }
    throw new ApiError(res.status, (data && data.error) || `请求失败（${res.status}）`);
  }
  return data;
}

export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b ?? {}, o);
export const put = (p, b, o) => api('PUT', p, b ?? {}, o);

export function yuan(cents) {
  if (cents === null || cents === undefined) return '0.00';
  return (Number(cents) / 100).toFixed(2);
}

export function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function hm(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const STATUS_TEXT = {
  PENDING_ACCEPT: '待接单',
  ACCEPTED: '已接单',
  ALLOCATED: '已分配货位',
  PICKING: '备货中',
  PACKED: '已打包',
  STORED: '待取件',
  PICKED_UP: '已取货',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

export const PLATFORM_TEXT = { MEITUAN: '美团闪购', ELEME: '饿了么' };

export const REWARD_STATUS = {
  NONE: '无打赏',
  ISSUED: '已发放·待领取',
  CLAIMED: '已领取',
  REFUNDED: '已退回商家',
  FAILED: '发放失败',
};

export const EVENT_TEXT = {
  CREATED: '平台推单',
  ACCEPTED: '商家接单',
  ALLOCATED: '分配货位/预占库存',
  PICKING: '开始拣货',
  PACKED: '隐私打包',
  STORED: '上架货位',
  ENTERED: '骑手核验开门',
  PICKED_UP: '骑手取货',
  COMPLETED: '订单完成',
  CANCELLED: '订单取消',
  DOOR_CLOSED: '关门上锁',
  REWARD_CLAIMED: '打赏领取',
  PICKUP_CONFIRMED_ALL: '一键确认取货',
  EXIT_DOOR: '开门离店',
  PICKUP_PHOTO: '取货照片凭证',
};
