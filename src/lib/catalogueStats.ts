/**
 * Controlled-release monitoring for the photo-to-catalogue import. Counts only: no product names, prices, phone numbers or photo content are ever recorded.
 * One Redis hash per day (`catstats:YYYY-MM-DD`), fields "event" and "event|businessId". Never throws: a monitoring problem must never stop an import.
 */
export type CatEvent =
  | 'opened' | 'lines_read' | 'lines_held' | 'lines_existing' | 'lines_big_change'
  | 'edit_fix' | 'edit_remove' | 'edit_ok' | 'edit_apply' | 'edit_keep' | 'edit_same_new'
  | 'saved' | 'saved_added' | 'saved_changed' | 'saved_skipped_changed' | 'cancelled' | 'undone' | 'undo_left_alone'
  | 'read_failed' | 'nothing_found' | 'save_failed' | 'save_interrupted' | 'expired' | 'replaced' | 'over_limit';

export interface StatsRedis { hincrby(key: string, field: string, n: number): Promise<unknown>; hgetall?(key: string): Promise<Record<string, string>>; expire?(key: string, s: number): Promise<unknown> }
const day = (d = new Date()) => new Date(d.getTime() + 3600_000).toISOString().slice(0, 10);   // Nigerian day (UTC+1)
export const statsKey = (d?: Date) => `catstats:${day(d)}`;
const KEEP_S = 90 * 86400;

export async function track(kv: unknown, event: CatEvent, businessId: string, n = 1): Promise<void> {
  try {
    const r = kv as Partial<StatsRedis> | null;
    if (!r || typeof r.hincrby !== 'function' || n <= 0) return;
    const key = statsKey();
    await r.hincrby(key, event, n);
    await r.hincrby(key, `${event}|${businessId}`, n);
    await r.expire?.(key, KEEP_S);
  } catch { /* monitoring never breaks an import */ }
}

export interface StatsReport { days: number; totals: Record<string, number>; byBusiness: Record<string, Record<string, number>> }
export async function readStats(kv: StatsRedis, days = 14): Promise<StatsReport> {
  const out: StatsReport = { days, totals: {}, byBusiness: {} };
  for (let i = 0; i < days; i++) {
    const h = await kv.hgetall?.(statsKey(new Date(Date.now() - i * 86400_000))).catch(() => ({} as Record<string, string>)) ?? {};
    for (const [f, v] of Object.entries(h)) {
      const [ev, biz] = f.split('|');
      const n = Number(v) || 0;
      if (!biz) out.totals[ev!] = (out.totals[ev!] ?? 0) + n;
      else ((out.byBusiness[biz] ??= {})[ev!] = ((out.byBusiness[biz] ??= {})[ev!] ?? 0) + n);
    }
  }
  return out;
}

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '–');
/** The plain-text report the admin sees (CATALOGUE STATS). Rates are the early-warning signs: edits per line read, cancels per review, undos per save. */
export function formatStats(r: StatsReport, names: Record<string, string> = {}): string {
  const t = (e: string) => r.totals[e] ?? 0;
  const opened = t('opened'), saved = t('saved');
  const lines = [
    `📸 *Photo-to-catalogue, last ${r.days} days*`,
    `Reviews opened: ${opened} · saved: ${saved} (${pct(saved, opened)}) · cancelled: ${t('cancelled')} (${pct(t('cancelled'), opened)}) · expired unsaved: ${t('expired')}`,
    `Lines read: ${t('lines_read')} · held for a check: ${t('lines_held')} (${pct(t('lines_held'), t('lines_read'))}) · already on list: ${t('lines_existing')} · big price changes shown: ${t('lines_big_change')}`,
    `Corrections: FIX ${t('edit_fix')} · REMOVE ${t('edit_remove')} · OK ${t('edit_ok')} · same/new ${t('edit_same_new')} → ${pct(t('edit_fix') + t('edit_remove'), t('lines_read'))} of lines needed a fix or removal (a sign the AI misread them)`,
    `Price/cost approvals: APPLY ${t('edit_apply')} · KEEP ${t('edit_keep')}`,
    `Saved: ${t('saved_added')} products added, ${t('saved_changed')} price/cost updated, ${t('saved_skipped_changed')} skipped because they changed meanwhile`,
    `Undo: ${t('undone')} (${pct(t('undone'), saved)} of saves) · left alone because edited again: ${t('undo_left_alone')}`,
    `Problems: photo unreadable ${t('read_failed')} · nothing found ${t('nothing_found')} · save failed ${t('save_failed')} · save interrupted ${t('save_interrupted')} · page over 40 lines ${t('over_limit')} · review replaced ${t('replaced')}`,
  ];
  const biz = Object.entries(r.byBusiness).filter(([, e]) => e.opened).sort((a, b) => (b[1].opened ?? 0) - (a[1].opened ?? 0)).slice(0, 10);
  if (biz.length) {
    lines.push('', '*By business (top 10)*');
    for (const [id, e] of biz) lines.push(`• ${names[id] ?? id.slice(0, 8)}: ${e.opened} opened, ${e.saved ?? 0} saved, ${e.cancelled ?? 0} cancelled, ${(e.edit_fix ?? 0) + (e.edit_remove ?? 0)} fixes/removals, ${e.undone ?? 0} undo`);
  }
  return lines.join('\n');
}
