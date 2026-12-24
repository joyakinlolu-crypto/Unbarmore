export const ngn = (n: number | null | undefined) => '₦' + Math.round(Number(n ?? 0)).toLocaleString('en-NG');
export const ngnShort = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `₦${+(n / 1_000_000).toFixed(1)}m`;
  if (a >= 1_000) return `₦${+(n / 1_000).toFixed(1)}k`;
  return `₦${Math.round(n)}`;
};
/** Lagos (UTC+1, no DST) wall-clock helpers */
const WAT = 3600_000;
export const watDayStart = (d = new Date()) => { const l = new Date(d.getTime() + WAT); l.setUTCHours(0, 0, 0, 0); return new Date(l.getTime() - WAT); };
export const watMonthStart = (d = new Date()) => { const l = new Date(d.getTime() + WAT); return new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), 1) - WAT); };
export const watMonthEnd = (start: Date) => { const l = new Date(start.getTime() + WAT); return new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth() + 1, 1) - WAT); };
export const watDate = (iso: string) => new Date(new Date(iso).getTime() + WAT).toISOString().slice(0, 10);

/** E.164-ish for wa.me: digits only, Nigerian 0-prefix → 234 */
export function waNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('0')) d = '234' + d.slice(1);
  return d.length >= 11 && d.length <= 15 ? d : null;
}
export const waLink = (phone: string | null, text: string) => `https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`;

/** "Mon 21 Dec": a date as the owner reads it, on the Lagos calendar. Used for "Today · Mon 21 Dec" on the Overview. */
/** A day as an owner says it: "Today", "Yesterday", "Mon 22 Dec", and the year only when it is not this year. Nigerian time. For screens only: files and messages to the bot keep watDate. */
export function friendlyDay(iso: string, now = new Date()): string {
  const day = (d: Date) => new Date(d.getTime() + WAT).toISOString().slice(0, 10);
  const that = day(new Date(iso)), today = day(now), yesterday = day(new Date(now.getTime() - 86_400_000));
  if (that === today) return 'Today';
  if (that === yesterday) return 'Yesterday';
  const d = new Date(`${that}T12:00:00Z`);
  const sameYear = that.slice(0, 4) === today.slice(0, 4);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' }).replace(',', '');
}

/** "Good morning" / "Good afternoon" / "Good evening", by the clock in Lagos. */
export function greeting(now = new Date()): string {
  const h = Number(now.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Lagos' })) % 24;
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const todayLabel = (now = new Date()): string => now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' }).replace(',', '');
