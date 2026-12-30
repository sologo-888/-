// 集中配置：从 .env 读取（真实环境变量优先），并做上线前的配置守卫
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = resolve(__dirname, '..');
export const WEB_DIST = resolve(SERVER_ROOT, '../web/dist');

/** 轻量 .env 加载：KEY=VALUE、# 注释、引号；不覆盖已有的进程环境变量 */
export function loadEnv(): void {
  const file = process.env.UW_ENV_FILE || resolve(SERVER_ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 1) continue;
    const key = s.slice(0, i).trim();
    let val = s.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnv();

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  env: (process.env.UW_ENV || 'dev').toLowerCase(),
  get isProd(): boolean { return this.env === 'prod' || this.env === 'production'; },
  port: num(process.env.PORT, 3001),
  host: process.env.HOST || '0.0.0.0',
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:3001,http://127.0.0.1:3001,http://localhost:5173')
    .split(',').map((s) => s.trim()).filter(Boolean),
  dbPath: process.env.UW_DB_PATH || resolve(SERVER_ROOT, 'data/uw.db'),
  sessionTtlSeconds: Math.min(Math.max(num(process.env.UW_SESSION_TTL, 8 * 3600), 60), 30 * 24 * 3600),
  demoPassword: process.env.UW_DEMO_PASSWORD || '123456',
  logLevel: process.env.LOG_LEVEL || 'info',
};

/** 上线模式：拒绝弱演示密码、缺失前端构建产物 */
export function assertDeploymentReady(): void {
  if (!config.isProd) return;
  const problems: string[] = [];
  if (!process.env.UW_DEMO_PASSWORD || config.demoPassword.length < 10 || config.demoPassword === '123456') {
    problems.push('UW_DEMO_PASSWORD 必须显式设置、长度 ≥ 10 且不等于演示默认值');
  }
  if (!existsSync(resolve(WEB_DIST, 'index.html'))) {
    problems.push('前端未构建：先执行 npm run build（web 目录）');
  }
  if (problems.length) {
    throw new Error('上线配置检查未通过：\n  - ' + problems.join('\n  - '));
  }
}
