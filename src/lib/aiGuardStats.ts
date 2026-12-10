/**
 * How often the safety net fires, per kind of AI-read message. Counts only (no names, amounts or message text), one Redis hash per Nigerian day.
 * "checked" = a list was read and compared with the message; "warned" = at least one amount or number from the message was NOT in the entries.
 * A high warned/checked rate for one kind means the AI is dropping things there and its instructions need work. Never throws.
 */
const day = (d = new Date()) => new Date(d.getTime() + 3600_000).toISOString().slice(0, 10);
export const guardKey = (d?: Date) => `aiguard:${day(d)}`;
export interface GuardRedis { hincrby(key: string, field: string, n: number): Promise<unknown>; hgetall?(key: string): Promise<Record<string, string>>; expire?(key: string, s: number): Promise<unknown> }

export async function trackGuard(kv: unknown, intent: string, warned: boolean, businessId: string): Promise<void> {
  try {
    const r = kv as Partial<GuardRedis> | null;
    if (!r || typeof r.hincrby !== 'function') return;
    const key = guardKey();
    await r.hincrby(key, `${intent}:checked`, 1);
    if (warned) { await r.hincrby(key, `${intent}:warned`, 1); await r.hincrby(key, `${intent}:warned|${businessId}`, 1); }
    await r.expire?.(key, 90 * 86400);
  } catch { /* the counter never stops a message */ }
}

export async function readGuardStats(kv: GuardRedis, days = 14): Promise<Record<string, { checked: number; warned: number }>> {
  const out: Record<string, { checked: number; warned: number }> = {};
  for (let i = 0; i < days; i++) {
    const h = (await kv.hgetall?.(guardKey(new Date(Date.now() - i * 86400_000))).catch(() => ({} as Record<string, string>))) ?? {};
    for (const [f, v] of Object.entries(h)) {
      const m = /^([A-Z_]+):(checked|warned)$/.exec(f);
      if (m) (out[m[1]!] ??= { checked: 0, warned: 0 })[m[2] as 'checked' | 'warned'] += Number(v) || 0;
    }
  }
  return out;
}

export function formatGuardStats(s: Record<string, { checked: number; warned: number }>, days = 14): string {
  const rows = Object.entries(s).sort((a, b) => b[1].checked - a[1].checked);
  if (!rows.length) return `🛡️ *AI safety net, last ${days} days*\nNo lists checked yet.`;
  return [`🛡️ *AI safety net, last ${days} days*`, 'How often something in a message was NOT in the entries the AI made:', ...rows.map(([k, v]) => `• ${k}: ${v.warned} of ${v.checked} lists (${v.checked ? Math.round((v.warned / v.checked) * 100) : 0}%)`),
    '', 'Above about 15% for one kind means the AI is dropping things there: send me an example.'].join('\n');
}
