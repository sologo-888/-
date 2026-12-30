// 服务入口：Fastify + SQLite，托管 API 与前端静态文件
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config, assertDeploymentReady, WEB_DIST } from './config.js';
import { initDb } from './db.js';
import { seedIfEmpty } from './seed.js';
import { registerRoutes } from './routes/index.js';
import { cleanupExpiredSessions } from './auth.js';
import { runTimeoutChecks } from './services/rider.js';
import { expireRewards } from './services/wallet.js';

async function main() {
  assertDeploymentReady();
  initDb();
  seedIfEmpty();

  const app = Fastify({ logger: { level: config.logLevel } });
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.setErrorHandler((err: any, req, reply) => {
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) req.log.error(err);
    reply.code(code).send({ error: err.message || '服务器内部错误' });
  });

  app.get('/api/health', async () => ({
    ok: true, time: new Date().toISOString(), env: config.env, uptime: Math.round(process.uptime()),
  }));

  await registerRoutes(app);

  if (existsSync(WEB_DIST)) {
    await app.register(fastifyStatic, { root: WEB_DIST, prefix: '/', wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        reply.code(404).send({ error: '接口不存在' });
        return;
      }
      reply.type('text/html; charset=utf-8').send(requireIndex());
    });
  } else {
    app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: '接口不存在（前端尚未构建）' }));
  }

  // 定时巡检：骑手在店超时 / 店门未关 / 上架后久未取；打赏 24 小时未领取自动退回；过期会话清理
  setInterval(() => {
    try { runTimeoutChecks(); } catch (e) { app.log.error(e); }
  }, 20000).unref();
  setInterval(() => {
    try {
      const r = expireRewards();
      if (r.count > 0) app.log.info({ expired: r }, 'reward auto refund');
    } catch (e) { app.log.error(e); }
  }, 60000).unref();
  setInterval(() => {
    try { cleanupExpiredSessions(); } catch (e) { app.log.error(e); }
  }, 1800000).unref();

  // 兜底日志与优雅退出，便于进程守护（systemd / 容器）
  process.on('unhandledRejection', (e) => app.log.error(e, 'unhandledRejection'));
  process.on('uncaughtException', (e) => app.log.error(e, 'uncaughtException'));
  const stop = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`无人仓系统已启动：env=${config.env} http://${config.host}:${config.port}（会话有效期 ${config.sessionTtlSeconds}s）`);
}

let _index: string | null = null;
function requireIndex(): string {
  if (!_index) _index = readFileSync(resolve(WEB_DIST, 'index.html'), 'utf-8');
  return _index;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
