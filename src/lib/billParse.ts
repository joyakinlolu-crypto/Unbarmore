import { addPeriod, daysBetween, FREQ_LABEL, isoOf, type Frequency } from './billSchedule.js';

/**
 * MY BILLS: reads "ADD BILL Shop rent 600k yearly 1 March" into a bill. Pure; no AI (a bill is money and dates, so it must be predictable).
 * Understands how people write: 600k, #50,000, ₦1.2m, "600 thousand"; every year / yearly / annual / a year; half year / half-yearly / every 6 months;
 * 1 March, 1st of March 2027, march, the 28th, 28/12, next month, in 3 weeks, tomorrow; "about 20k" (an estimate); "until 28 Feb 2028" (end of a lease).
 */
export type BillCategory = 'Fuel/Diesel' | 'Logistics/Dispatch' | 'Rent/Utilities' | 'Salaries' | 'Data/Airtime' | 'Packaging' | 'Marketing' | 'Food' | 'Bank/POS charges' | 'Repairs' | 'Taxes/Levies' | 'Other';
export interface BillDraft { name: string; amount: number; estimate: boolean; frequency: Frequency; due: string; ends: string | null; category: BillCategory }
export type BillFail = 'no_amount' | 'no_frequency' | 'no_name' | 'no_date' | 'bad_date' | 'date_past' | 'date_far' | 'ends_before';
export type BillParse = { ok: true; bill: BillDraft } | { ok: false; reason: BillFail; detail?: string };

export const BILL_EXAMPLE = 'ADD BILL Shop rent 600k yearly 1 March';
export const MAX_AMOUNT = 1_000_000_000;
/** The first due date cannot be further away than about one period (plus a little): a weekly bill due next year is a typo. */
const MAX_FIRST_GAP: Record<Frequency, number> = { weekly: 14, monthly: 45, quarterly: 110, half_yearly: 200, yearly: 400 };

const MONTHS: Record<string, number> = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const MONTH_RX = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const NUMWORD: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
const valid = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const mk = (y: number, m: number, d: number) => (valid(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null);

const FREQS: [Frequency, RegExp][] = [
  ['half_yearly', /\b(?:half[\s-]*(?:yearly|year|annual(?:ly)?)|bi[\s-]*annual(?:ly)?|semi[\s-]*annual(?:ly)?|every\s+(?:6|six)\s+months?|(?:6|six)\s+months?|twice\s+(?:a|per)\s+year|2\s+times\s+(?:a|per)\s+year)\b/i],
  ['quarterly', /\b(?:quarterly|every\s+(?:3|three)\s+months?|(?:3|three)\s+months?|every\s+quarter|(?:per|a|each)\s+quarter)\b/i],
  ['yearly', /\b(?:yearly|annual(?:ly)?|every\s+year|(?:per|a|each)\s+(?:year|annum)|per\s+yr|\/\s*yr|1\s+year|one\s+year)\b/i],
  ['monthly', /\b(?:monthly|every\s+month|(?:per|a|each)\s+month|\/\s*month|\/\s*mo)\b/i],
  ['weekly', /\b(?:weekly|every\s+week|(?:per|a|each)\s+week|\/\s*wk)\b/i],
];

const CATEGORY_WORDS: [BillCategory, RegExp][] = [
  ['Salaries', /\b(?:salar(?:y|ies)|wages?|staff|workers?|boy|girl|apprentice|labou?r)\b/i],
  ['Rent/Utilities', /\b(?:rent|lease|landlord|nepa|light|electric(?:ity)?|power|water|prepaid|ikedc|ekedc|phcn|service charge|estate)\b/i],
  ['Data/Airtime', /\b(?:data|airtime|wifi|wi-fi|internet|mtn|glo|airtel|9mobile|starlink|subscription)\b/i],
  ['Fuel/Diesel', /\b(?:generator|gen|fuel|diesel|petrol|gas)\b/i],
  ['Logistics/Dispatch', /\b(?:dispatch|delivery|logistics|rider|courier|transport)\b/i],
  ['Packaging', /\b(?:packaging|nylon|packs?|boxes)\b/i],
  ['Marketing', /\b(?:ads?|advert(?:s|ising)?|marketing|promo|sponsor)\b/i],
  ['Bank/POS charges', /\b(?:pos|bank|charges?|maintenance fee)\b/i],
  ['Repairs', /\b(?:repairs?|maintenance|servicing)\b/i],
  ['Taxes/Levies', /\b(?:tax(?:es)?|levy|levies|lawma|cac|permit|licen[cs]e|association|dues|vat|paye)\b/i],
  ['Food', /\b(?:food|lunch|feeding)\b/i],
];
export const guessCategory = (name: string): BillCategory => CATEGORY_WORDS.find(([, rx]) => rx.test(name))?.[0] ?? 'Other';

/** The amount in a piece of text: 600k · #50,000 · ₦1.2m · 600 thousand · 1,200,000 · "about 20k". */
export function readAmount(text: string): { amount: number; estimate: boolean; rest: string } | null {
  const est = /\b(?:about|around|approx(?:imately)?|roughly|estimate[d]?|~)\b|~/i.test(text);
  const rx = /(?:₦|ngn\s*|naira\s*|#\s*|\bn(?=\d))?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|m|thousand|million|grand)?\b/i;
  const m = rx.exec(text);
  if (!m) return null;
  let n = Number(m[1]!.replace(/,/g, ''));
  const unit = (m[2] ?? '').toLowerCase();
  if (unit === 'k' || unit === 'thousand' || unit === 'grand') n *= 1_000;
  else if (unit === 'm' || unit === 'million') n *= 1_000_000;
  if (!Number.isFinite(n) || n <= 0) return null;
  const rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\b(?:about|around|approx(?:imately)?|roughly|estimate[d]?)\b|~/gi, ' ');
  return { amount: Math.round(n * 100) / 100, estimate: est, rest };
}

/** A day that is today or later. "1 March" is the next 1 March; "march" is the 1st of the next March; "the 28th" is the next 28th. Null when no day is named. */
export function readFutureDay(text: string, today: string): { iso: string | null; rest: string; bad?: boolean } | null {
  const t0 = today.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = t0;
  const next = (m: number, d: number): string | null => {
    const a = mk(ty, m, d);
    if (a && daysBetween(today, a) >= 0) return a;
    return mk(ty + 1, m, d);
  };
  const cut = (m: RegExpExecArray) => (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length));
  let m: RegExpExecArray | null;
  m = /\b(?:tomorrow)\b/i.exec(text); if (m) return { iso: isoOf(Date.UTC(ty, tm - 1, td) + 86_400_000), rest: cut(m) };
  m = /\b(?:today)\b/i.exec(text); if (m) return { iso: today, rest: cut(m) };
  m = new RegExp(`\\bin\\s+(\\d{1,2}|${Object.keys(NUMWORD).join('|')})\\s*(days?|weeks?|months?)\\b`, 'i').exec(text);
  if (m) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMWORD[m[1]!.toLowerCase()]!;
    const u = m[2]!.toLowerCase();
    return { iso: u.startsWith('day') ? isoOf(Date.UTC(ty, tm - 1, td) + n * 86_400_000) : u.startsWith('week') ? isoOf(Date.UTC(ty, tm - 1, td) + 7 * n * 86_400_000) : addPeriod(today, 'monthly', td, n), rest: cut(m) };
  }
  m = /\bnext\s+month\b/i.exec(text); if (m) return { iso: addPeriod(today, 'monthly', td, 1), rest: cut(m) };
  m = /\bnext\s+week\b/i.exec(text); if (m) return { iso: isoOf(Date.UTC(ty, tm - 1, td) + 7 * 86_400_000), rest: cut(m) };
  m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(text); if (m) return { iso: mk(Number(m[1]), Number(m[2]), Number(m[3])), rest: cut(m), bad: !mk(Number(m[1]), Number(m[2]), Number(m[3])) };
  m = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})\b/.exec(text);
  if (m) { const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]); const iso = mk(y, Number(m[2]), Number(m[1])); return { iso, rest: cut(m), bad: !iso }; }
  m = /\b(\d{1,2})\/(\d{1,2})\b(?![/.\d])/.exec(text);                                       // 28/12 (day / month, the Nigerian order)
  if (m && Number(m[2]) <= 12) { const iso = next(Number(m[2]), Number(m[1])); return { iso, rest: cut(m), bad: !iso }; }
  m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH_RX})\\b(?:\\s*,?\\s*(\\d{4}))?`, 'i').exec(text);   // 1 March · 1st of March 2027
  if (m) { const mo = MONTHS[m[2]!.toLowerCase()]!, d = Number(m[1]); const iso = m[3] ? mk(Number(m[3]), mo, d) : next(mo, d); return { iso, rest: cut(m), bad: !iso }; }
  m = new RegExp(`\\b(${MONTH_RX})\\s+(\\d{4})\\b`, 'i').exec(text);                    // March 2027: the 1st
  if (m) { const iso = mk(Number(m[2]), MONTHS[m[1]!.toLowerCase()]!, 1); return { iso, rest: cut(m), bad: !iso }; }
  m = new RegExp(`\\b(${MONTH_RX})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\d)`, 'i').exec(text);   // March 1
  if (m) { const iso = next(MONTHS[m[1]!.toLowerCase()]!, Number(m[2])); return { iso, rest: cut(m), bad: !iso }; }
  m = new RegExp(`\\b(${MONTH_RX})\\b`, 'i').exec(text);                                 // March
  if (m) return { iso: next(MONTHS[m[1]!.toLowerCase()]!, 1), rest: cut(m) };
  m = /\b(\d{1,2})(?:st|nd|rd|th)\b/i.exec(text);                                         // the 28th: this month if still ahead, else next month
  if (m) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) return { iso: null, rest: cut(m), bad: true };
    const a = mk(ty, tm, d);
    return { iso: a && daysBetween(today, a) >= 0 ? a : addPeriod(`${ty}-${pad(tm)}-01`, 'monthly', d, 1), rest: cut(m) };
  }
  return null;
}

const FILLER = /\b(?:is|are|for|of|at|on|my|the|our|i|pay|paid|paying|payment|due|starting|starts?|from|bill|every|each|per|a|an|to|and|next|na|dey|naira)\b/gi;

/** "ADD BILL …" text (with or without the leading words) → a bill, or the reason it could not be read. */
export function parseBillText(input: string, today: string): BillParse {
  let t = ` ${String(input ?? '').replace(/\s+/g, ' ').trim()} `;
  t = t.replace(/^\s*(?:add|new|set\s*up|setup|make)?\s*(?:a\s+)?(?:my\s+)?bills?\b[\s:,-]*/i, ' ');

  // end of a lease: "until 28 Feb 2028"
  let ends: string | null = null;
  const em = /\b(?:ends?|until|till|expires?|lease\s+ends?)\s+(.+)$/i.exec(t);
  if (em) {
    const e = readFutureDay(em[1]!, today);
    if (e && e.iso) { ends = e.iso; t = t.slice(0, em.index) + ' '; }
  }
  // how often
  let frequency: Frequency | null = null;
  for (const [f, rx] of FREQS) { const m = rx.exec(t); if (m) { frequency = f; t = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length); break; } }
  // the first due day
  const day = readFutureDay(t, today);
  if (day) t = day.rest;
  // the amount
  const amt = readAmount(t);
  if (!amt) return { ok: false, reason: 'no_amount' };
  if (amt.amount > MAX_AMOUNT) return { ok: false, reason: 'no_amount', detail: 'too_big' };
  t = amt.rest;
  const name = t.replace(/[₦#()]/g, ' ').replace(FILLER, ' ').replace(/[,:;.\-–]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\p{L}{2}/u.test(name) || name.length > 40) return { ok: false, reason: 'no_name' };
  if (!frequency) return { ok: false, reason: 'no_frequency', detail: name };
  if (!day) return { ok: false, reason: 'no_date', detail: name };
  if (!day.iso || day.bad) return { ok: false, reason: 'bad_date' };
  const gap = daysBetween(today, day.iso);
  if (gap < 0) return { ok: false, reason: 'date_past' };
  if (gap > MAX_FIRST_GAP[frequency]) return { ok: false, reason: 'date_far', detail: FREQ_LABEL[frequency] };
  if (ends && daysBetween(day.iso, ends) < 0) return { ok: false, reason: 'ends_before' };
  const pretty = name.charAt(0).toUpperCase() + name.slice(1);
  return { ok: true, bill: { name: pretty, amount: amt.amount, estimate: amt.estimate, frequency, due: day.iso, ends, category: guessCategory(name) } };
}
