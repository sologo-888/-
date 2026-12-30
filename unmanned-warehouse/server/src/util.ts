// 通用工具：ID、时间、金额
export const now = () => new Date().toISOString();

export function newId(prefix: string): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  const t = Date.now().toString(36).slice(-4);
  return `${prefix}_${rnd}${t}`;
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
}

export function addHours(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * 3600000).toISOString();
}

/** 本地日期 YYYY-MM-DD */
export function localDay(d: Date | string = new Date()): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}

/** 本地时间 HH:mm */
export function localHm(d: Date | string = new Date()): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(x.getHours())}:${p(x.getMinutes())}`;
}

export function yuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function maskPhone(phone?: string | null): string {
  if (!phone) return '';
  if (phone.length < 7) return phone;
  return phone.slice(0, 3) + '****' + phone.slice(-4);
}

export function last4(s: string): string {
  return (s || '').replace(/\D/g, '').slice(-4);
}

export function httpError(statusCode: number, message: string): Error {
  const e = new Error(message) as Error & { statusCode: number };
  e.statusCode = statusCode;
  return e;
}
