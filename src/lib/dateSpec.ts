/**
 * Reads a day the owner NAMES ("yesterday", "Monday", "28 Nov", "3 days ago", "28/11") and returns it as midday Lagos time.
 * Pure; no AI (a date decides which day's profit a sale lands in, so it must be predictable). Used two ways:
 *   - at the front or end of a message: "Yesterday: sold 2 honey 7k to Ada", "sold 2 honey 7k on Monday"
 *   - on a waiting entry: "DATE Monday"
 *
 * Why midday: a sale dated 00:00 or 23:59 slips into the next/previous day the moment anything converts time zones. 12:00 WAT cannot.
 * Why a limit (14 days): a typo like "28 Nov" typed in December of the wrong year must not rewrite a month of books. Older than that, or in the future, is refused with a reason.
 */
const DAY_MS = 86_400_000;
const WAT_MS = 3_600_000;
export const MAX_BACK_DAYS = 14;

export type DateSpec =
  | { kind: 'date'; iso: string; day: string; today: boolean }          // day = YYYY-MM-DD in Lagos
  | { kind: 'invalid'; reason: 'unreadable' | 'future' | 'too_old' };

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const NUMWORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14 };
const NUM_RX = `\\d{1,2}|${Object.keys(NUMWORDS).join('|')}`;
const numOf = (w: string): number => (/^\d+$/.test(w) ? Number(w) : NUMWORDS[w]!);
const MONTH_RX = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const WEEKDAY_RX = Object.keys(WEEKDAYS).sort((a, b) => b.length - a.length).join('|');

const lagosToday = (now: Date): { y: number; m: number; d: number; utc: number } => {
  const l = new Date(now.getTime() + WAT_MS);
  return { y: l.getUTCFullYear(), m: l.getUTCMonth() + 1, d: l.getUTCDate(), utc: Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) };
};

const pad = (n: number) => String(n).padStart(2, '0');

/** A calendar day (already known to exist) → the answer, checked against "not in the future" and "not older than 14 days". */
function fromParts(y: number, m: number, d: number, now: Date): DateSpec {
  const utc = Date.UTC(y, m - 1, d);
  const chk = new Date(utc);
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d) return { kind: 'invalid', reason: 'unreadable' };   // 31 Feb
  const back = Math.round((lagosToday(now).utc - utc) / DAY_MS);
  if (back < 0) return { kind: 'invalid', reason: 'future' };
  if (back > MAX_BACK_DAYS) return { kind: 'invalid', reason: 'too_old' };
  const day = `${y}-${pad(m)}-${pad(d)}`;
  // today is "as it happens": the caller keeps the real time instead of forcing midday (which could be in the future)
  if (back === 0) return { kind: 'date', iso: now.toISOString(), day, today: true };
  return { kind: 'date', iso: new Date(`${day}T12:00:00+01:00`).toISOString(), day, today: false };
}

function daysBack(n: number, now: Date): DateSpec {
  const t = lagosToday(now).utc - n * DAY_MS;
  const x = new Date(t);
  return fromParts(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), now);
}

/** A year-less day-and-month means the latest such day that is not in the future ("28 Dec" read in January is last December). */
function yearless(m: number, d: number, now: Date): DateSpec {
  const t = lagosToday(now);
  const first = fromParts(t.y, m, d, now);
  if (first.kind === 'invalid' && first.reason === 'future') {
    const last = fromParts(t.y - 1, m, d, now);
    return last.kind === 'date' ? last : first;            // last year's is out of range: the day is simply ahead of us, say that
  }
  return first;
}

const fullYear = (s: string): number => { const n = Number(s); return s.length <= 2 ? 2000 + n : n; };

export function parseDateSpec(input: string | null | undefined, now: Date = new Date()): DateSpec {
  let t = String(input ?? '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.,;:!?]+$/g, '').trim();
  t = t.replace(/^(?:the\s+)?(?:date\s+)?(?:is\s+|was\s+|to\s+)?(?:on\s+|for\s+|dated?\s+)?(?:the\s+)?/, '').trim();
  if (!t) return { kind: 'invalid', reason: 'unreadable' };

  if (/^(?:today|tonight|this (?:morning|afternoon|evening)|now)$/.test(t)) return fromParts(lagosToday(now).y, lagosToday(now).m, lagosToday(now).d, now);
  if (/^(?:yesterday|yest(?:er|a)day|yday|last night|yesterday (?:morning|afternoon|evening|night)|yesternight)$/.test(t)) return daysBack(1, now);
  if (/^(?:the )?day before yesterday$/.test(t)) return daysBack(2, now);
  let m = new RegExp(`^(${NUM_RX})\\s*days?\\s*(?:ago|back)$`).exec(t);
  if (m) return daysBack(numOf(m[1]!), now);
  m = new RegExp(`^(${NUM_RX})\\s*weeks?\\s*(?:ago|back)$`).exec(t);                      // "a week ago" = 7 days, "2 weeks ago" = 14
  if (m) return daysBack(7 * numOf(m[1]!), now);
  m = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(t);                                                  // "the 30th": the latest such day that is not in the future
  if (m) {
    const d = Number(m[1]), n = lagosToday(now);
    const first = d <= n.d ? fromParts(n.y, n.m, d, now) : fromParts(n.m === 1 ? n.y - 1 : n.y, n.m === 1 ? 12 : n.m - 1, d, now);
    return first;
  }

  m = new RegExp(`^(last|this past|past)?\\s*(${WEEKDAY_RX})$`).exec(t);
  if (m) {
    const want = WEEKDAYS[m[2]!]!;
    const todayDow = new Date(lagosToday(now).utc).getUTCDay();
    let back = (todayDow - want + 7) % 7;
    if (back === 0 && m[1]) back = 7;           // "Monday" on a Monday is today; "last Monday" is a week ago
    return daysBack(back, now);
  }

  m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH_RX})(?:\\s*,?\\s*(\\d{4}))?$`).exec(t)
    ?? null;
  if (m) return m[3] ? fromParts(Number(m[3]), MONTHS[m[2]!]!, Number(m[1]), now) : yearless(MONTHS[m[2]!]!, Number(m[1]), now);
  m = new RegExp(`^(${MONTH_RX})\\s*(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?$`).exec(t);
  if (m) return m[3] ? fromParts(Number(m[3]), MONTHS[m[1]!]!, Number(m[2]), now) : yearless(MONTHS[m[1]!]!, Number(m[2]), now);

  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return fromParts(Number(m[1]), Number(m[2]), Number(m[3]), now);
  m = /^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2}|\d{4}))?$/.exec(t);          // Nigerian order: day / month
  if (m) return m[3] ? fromParts(fullYear(m[3]), Number(m[2]), Number(m[1]), now) : yearless(Number(m[2]), Number(m[1]), now);

  return { kind: 'invalid', reason: 'unreadable' };
}

/** "Monday 28 Nov" for a stored time. */
export function dayLabel(iso: string): string {
  const d = new Date(new Date(iso).getTime() + WAT_MS);
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** The Lagos calendar day (YYYY-MM-DD) of a stored time. */
export const lagosDay = (iso: string): string => new Date(new Date(iso).getTime() + WAT_MS).toISOString().slice(0, 10);

export interface SplitDate { spec: DateSpec; rest: string }

const STRIP_LEAD = /^\s*(?:on\s+|for\s+|dated?\s+)?/i;
const CUE_TRAIL = new RegExp(`^(?:yesterday(?: (?:morning|afternoon|evening|night))?|yday|last night|the day before yesterday|day before yesterday|(?:${NUM_RX})\\s*(?:days?|weeks?)\\s*(?:ago|back)|on\\s+.+|last\\s+.+)$`, 'i');

/**
 * Takes a date off the FRONT ("Yesterday: sold…", "Monday - sold…", "28 Nov, sold…", "On Monday sold…") or the END ("…sold 2 honey 7k yesterday", "…on Monday")
 * of a message. Returns null when there is no date at either end. A date that is named but cannot be used (older than 14 days, in the future)
 * is returned as invalid so the owner can be told, rather than the sale being silently booked today.
 * The caller must still check the REST looks like a ledger entry: "Monday sales?" or "what did I sell yesterday" are questions and are left alone.
 */
export function splitDate(text: string, now: Date = new Date()): SplitDate | null {
  const src = String(text ?? '').trim();
  if (!src) return null;

  // front: the longest run of up to 5 words that reads as a day, followed by something
  const lead = src.replace(STRIP_LEAD, '');
  const words = lead.split(/\s+/);
  for (let k = Math.min(5, words.length - 1); k >= 1; k--) {
    const phrase = words.slice(0, k).join(' ').replace(/[:,\-–—]+$/g, '');
    const spec = parseDateSpec(phrase, now);
    if (spec.kind === 'invalid' && spec.reason === 'unreadable') continue;
    const rest = lead.slice(words.slice(0, k).join(' ').length).replace(/^[\s:,\-–—]+/, '').trim();
    if (rest) return { spec, rest };
  }

  // end: only with an explicit cue, so "sold 3 sat" or "paid mon" is never misread
  const tail = src.split(/\s+/);
  for (let k = Math.min(5, tail.length - 1); k >= 1; k--) {
    const phrase = tail.slice(tail.length - k).join(' ').replace(/[.,;:!?]+$/g, '');
    if (!CUE_TRAIL.test(phrase)) continue;
    const spec = parseDateSpec(phrase, now);
    if (spec.kind === 'invalid' && spec.reason === 'unreadable') continue;
    const rest = tail.slice(0, tail.length - k).join(' ').replace(/[\s:,\-–—]+$/g, '').trim();
    if (rest) return { spec, rest };
  }
  return null;
}

export const TOO_OLD_TEXT = `I can only date entries up to ${MAX_BACK_DAYS} days back, so a wrong year or month cannot rewrite your books. Nothing was recorded.`;
export const FUTURE_TEXT = 'That day has not come yet. Nothing was recorded.';

/**
 * A message that SAYS something about when ("two days ago", "last week", "on Tuesday", "5/12") but that the reader above could not turn into a day. Returns the words
 * as the owner wrote them, or null. It is only a smell test: the answer is to ASK ("Was this today?"), never to guess a day and never to quietly book today.
 * Deliberately wide in what it notices and narrow in what it ignores: "sun" and "mon" alone are not noticed (sunglasses, a name), but "Sunday" is.
 */
const HINTS: RegExp[] = [
  new RegExp(`\\b(?:${NUM_RX}|few|couple(?: of)?|some|several)\\s*(?:days?|weeks?|months?|years?)\\s*(?:ago|back|before)\\b`, 'i'),
  /\b(?:last|past|this|previous|earlier this)\s+(?:week|weekend|month|night|evening|morning|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,
  /\b(?:yesterday|yesterday\s+(?:morning|afternoon|evening|night)|day before yesterday|the other day|ago)\b/i,
  /\b(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,
  /\bon\s+the\s+\d{1,2}(?:st|nd|rd|th)?\b/i,
  /\b\d{1,2}(?:st|nd|rd|th)\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/i,
  /\b\d{1,2}\/(?:0?[1-9]|1[0-2])(?:\/\d{2,4})?\b/,
];
export function dateHint(text: string | null | undefined): string | null {
  const t = String(text ?? '').replace(/\s+/g, ' ');
  for (const rx of HINTS) { const m = rx.exec(t); if (m) return m[0].trim().slice(0, 40); }
  return null;
}
