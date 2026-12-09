/**
 * MY BILLS: when is a bill next due, and which words describe where it stands. Pure date maths on calendar days (YYYY-MM-DD, Nigerian day); no database.
 * A bill is judged by its OWN frequency and due date: a yearly rent due in March is not "late" in January and not a reminder in July.
 */
export type Frequency = 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
export const FREQUENCIES: readonly Frequency[] = ['weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly'];
export const FREQ_LABEL: Record<Frequency, string> = { weekly: 'every week', monthly: 'every month', quarterly: 'every 3 months', half_yearly: 'every 6 months', yearly: 'every year' };
const MONTH_STEP: Record<Exclude<Frequency, 'weekly'>, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const DAY_MS = 86_400_000;

const parts = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return { y: y!, m: m!, d: d! }; };
const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();   // m is 1-12
export const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const utc = (iso: string) => { const p = parts(iso); return Date.UTC(p.y, p.m - 1, p.d); };

/** `n` periods after a due date. Months keep the original day where the month has it (31 Jan monthly: 28 Feb, then 31 Mar). */
export function addPeriod(iso: string, freq: Frequency, anchorDay?: number, n = 1): string {
  if (freq === 'weekly') return isoOf(utc(iso) + 7 * n * DAY_MS);
  const p = parts(iso);
  const total = p.y * 12 + (p.m - 1) + MONTH_STEP[freq] * n;
  const y = Math.floor(total / 12), m = (total % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(anchorDay ?? p.d, daysIn(y, m)))}`;
}

export const daysBetween = (fromIso: string, toIso: string): number => Math.round((utc(toIso) - utc(fromIso)) / DAY_MS);

/** Days before the due date on which the owner will be reminded (part 2), always ending with the day itself. */
export const REMINDER_DAYS: Record<Frequency, readonly number[]> = { yearly: [60, 30, 7, 0], half_yearly: [30, 7, 0], quarterly: [14, 3, 0], monthly: [3, 0], weekly: [1, 0] };
/** How far ahead a bill counts as "coming up". Further out than this it is simply "later". */
export const windowDays = (freq: Frequency): number => REMINDER_DAYS[freq][0]!;

export type DueState = { state: 'later' | 'soon' | 'today' | 'past'; days: number };
/** Where a bill stands today. `days` is how many days until (soon/later) or since (past) the due date. */
export function dueState(dueIso: string, freq: Frequency, todayIso: string): DueState {
  const diff = daysBetween(todayIso, dueIso);
  if (diff < 0) return { state: 'past', days: -diff };
  if (diff === 0) return { state: 'today', days: 0 };
  return { state: diff <= windowDays(freq) ? 'soon' : 'later', days: diff };
}

export const fmtDay = (iso: string): string => new Date(utc(iso)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const fmtShort = (iso: string): string => new Date(utc(iso)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "in 82 days", "tomorrow", "today", "3 days ago". */
export function inWords(dueIso: string, todayIso: string): string {
  const d = daysBetween(todayIso, dueIso);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d === -1) return 'yesterday';
  if (d > 1 && d < 60) return `in ${d} days`;
  if (d >= 60) return `in about ${Math.round(d / 30)} months`;
  return `${-d} days ago`;
}
