// 告警服务
import { all, get, run } from '../db.js';
import { newId, now } from '../util.js';

export type AlertLevel = 'INFO' | 'WARN' | 'CRITICAL';

export function createAlert(a: {
  tenantId?: string | null;
  storeId?: string | null;
  type: string;
  level?: AlertLevel;
  title: string;
  detail?: string;
}): string {
  // 同一租户/门店/类型 30 分钟内未处理的告警不重复刷屏
  const cutoff = new Date(Date.now() - 30 * 60000).toISOString();
  const dup = get(
    `SELECT id FROM alerts WHERE tenant_id IS ? AND store_id IS ? AND type = ? AND status = 'OPEN'
       AND created_at > ?`,
    a.tenantId ?? null,
    a.storeId ?? null,
    a.type,
    cutoff,
  );
  if (dup) return dup.id as string;
  const id = newId('al');
  run(
    `INSERT INTO alerts (id, tenant_id, store_id, type, level, title, detail, status, created_at)
     VALUES (?,?,?,?,?,?,?, 'OPEN', ?)`,
    id,
    a.tenantId ?? null,
    a.storeId ?? null,
    a.type,
    a.level ?? 'WARN',
    a.title,
    a.detail ?? null,
    now(),
  );
  return id;
}

export function listAlerts(tenantId: string | null, status?: string) {
  const where: string[] = [];
  const params: any[] = [];
  if (tenantId) {
    where.push('a.tenant_id = ?');
    params.push(tenantId);
  }
  if (status) {
    where.push('a.status = ?');
    params.push(status);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  return all(
    `SELECT a.*, t.name AS tenant_name, s.name AS store_name
       FROM alerts a
       LEFT JOIN tenants t ON t.id = a.tenant_id
       LEFT JOIN stores s ON s.id = a.store_id
       ${w}
      ORDER BY CASE a.status WHEN 'OPEN' THEN 0 ELSE 1 END, a.created_at DESC
      LIMIT 100`,
    ...params,
  );
}

export function resolveAlert(id: string, tenantId: string | null): void {
  const a = get('SELECT * FROM alerts WHERE id = ?', id);
  if (!a) return;
  if (tenantId && a.tenant_id !== tenantId) return;
  run(`UPDATE alerts SET status = 'RESOLVED', resolved_at = ? WHERE id = ?`, now(), id);
}
