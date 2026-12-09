import { ngn } from './money.js';
import { money, qty as parseQty } from './productSheet.js';

/**
 * Photo-to-catalogue review: the rules that keep a read-by-AI price list from damaging a shop's real product list.
 * Pure functions only (no database, no Redis), so every rule can be tested on its own.
 *
 *  - The AI only transcribes. This file decides what each line is: new, already on the list, held for a check, or removed.
 *  - A product already on the list NEVER has its stock changed by a photo. Its price or cost changes only when the owner types APPLY for that row.
 *  - A line that is hard to read, or looks wrong, is HELD: not saved until the owner checks it (OK n), fixes it (FIX n …) or removes it (REMOVE n).
 */

export const MAX_REVIEW_ROWS = 40;
/** A price change this big (up or down) is flagged, and APPLY ALL will not accept it: the owner must APPLY that row on its own. */
export const BIG_CHANGE = 0.3;
/** A price this many times above or below the middle price of the page is probably a misread (an extra or missing zero). */
const OUTLIER_TIMES = 20;
const VERY_LOW_PRICE = 50;

export interface CatalogueProduct { id: string; name: string; name_key: string; stock_qty: number; cost_price_ngn: number; selling_price_ngn: number }
export type Match =
  | { kind: 'new' }
  | { kind: 'existing'; id: string; name: string; price: number; cost: number; stock: number }
  | { kind: 'maybe'; id: string; name: string; price: number; cost: number; stock: number };

export interface ReviewRow {
  n: number;
  name: string;
  price?: number;
  cost?: number;
  qty?: number;
  /** The reader was not sure of this line (or a number on it could not be read). */
  unclear: boolean;
  match: Match;
  takePrice: boolean;
  takeCost: boolean;
  removed: boolean;
  /** The owner looked at this line and said it is right (OK n, FIX n …, NEW n). */
  checked: boolean;
}
export interface Review { rows: ReviewRow[]; supplier?: string; beyondCap: number; skippedNoName: number }
export interface RawRow { name: string; price?: string; cost?: string; quantity?: string; unclear?: boolean }

const normName = (s: string) => s.trim().replace(/\s+/g, ' ');
/** The same key the database uses (products.name_key). */
export const nameKey = (s: string) => normName(s).toLowerCase();
/** A looser key for "is this nearly the same name": letters and digits only, a trailing s dropped. */
const looseKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/s$/, '');

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_v, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
/** "Ankara" vs "Ankara fabric", "Lace" vs "Laces", "Brazillian hair" vs "Brazilian hair". Never an exact match (that is handled by name_key). */
export function nearlySameName(a: string, b: string): boolean {
  const x = looseKey(a), y = looseKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 4 && long.includes(short)) return true;
  return short.length >= 5 && lev(x, y) <= (long.length >= 10 ? 2 : 1);
}

function matchFor(name: string, catalog: CatalogueProduct[]): Match {
  const k = nameKey(name);
  const toMatch = (p: CatalogueProduct) => ({ id: p.id, name: p.name, price: Number(p.selling_price_ngn ?? 0), cost: Number(p.cost_price_ngn ?? 0), stock: Math.max(0, Number(p.stock_qty ?? 0)) });
  const exact = catalog.find((p) => p.name_key === k);
  if (exact) return { kind: 'existing', ...toMatch(exact) };
  const near = catalog.find((p) => nearlySameName(p.name, name));
  return near ? { kind: 'maybe', ...toMatch(near) } : { kind: 'new' };
}

/** Turn what the reader transcribed into review rows, each compared with the shop's existing products. */
export function buildReview(raw: RawRow[], catalog: CatalogueProduct[], supplier?: string): Review {
  const rows: ReviewRow[] = [];
  let skippedNoName = 0, beyondCap = 0;
  for (const r of raw) {
    const name = normName(String(r.name ?? '')).slice(0, 80);
    if (!/\p{L}{2}/u.test(name)) { skippedNoName++; continue; }
    if (rows.length >= MAX_REVIEW_ROWS) { beyondCap++; continue; }
    let unclear = !!r.unclear;
    const num = (v: string | undefined, f: (s: string) => number | null): number | undefined => {
      const t = (v ?? '').trim(); if (!t) return undefined;
      const n = f(t); if (n === null || n < 0) { unclear = true; return undefined; }
      return n;
    };
    const price = num(r.price, money), cost = num(r.cost, money), q = num(r.quantity, parseQty);
    const lettersShare = (name.match(/\p{L}/gu)?.length ?? 0) / name.length;
    if (lettersShare < 0.5) unclear = true;
    rows.push({ n: rows.length + 1, name, price: price && price > 0 ? price : undefined, cost: cost && cost > 0 ? cost : undefined, qty: q, unclear, match: matchFor(name, catalog), takePrice: false, takeCost: false, removed: false, checked: false });
  }
  const sup = normName(supplier ?? '').slice(0, 60);
  return { rows, supplier: sup.length >= 2 ? sup : undefined, beyondCap, skippedNoName };
}

// ───────────── what is wrong with a row ─────────────

const live = (rv: Review) => rv.rows.filter((r) => !r.removed);
function medianPrice(rv: Review): number | null {
  const p = live(rv).map((r) => r.price).filter((x): x is number => !!x).sort((a, b) => a - b);
  if (p.length < 4) return null;
  return p[Math.floor(p.length / 2)]!;
}

/** Reasons a line must be checked by the owner before anything from it is saved. Empty = nothing suspicious. */
export function problems(rv: Review, row: ReviewRow): string[] {
  const out: string[] = [];
  if (row.unclear) out.push('hard to read');
  if (row.price !== undefined && row.cost !== undefined && row.cost > row.price) out.push('cost is MORE than the price');
  if (row.price !== undefined && row.price < VERY_LOW_PRICE) out.push(`price ${ngn(row.price)} is very low (a missing "k"?)`);
  const med = medianPrice(rv);
  if (row.price !== undefined && med && (row.price > med * OUTLIER_TIMES || row.price * OUTLIER_TIMES < med)) out.push('price is very different from the rest of the page');
  return out;
}
/** The same name appears on an earlier line of this page (only one can be saved). */
export function duplicateOf(rv: Review, row: ReviewRow): number | null {
  const first = live(rv).find((r) => r.n < row.n && nameKey(r.name) === nameKey(row.name) && r.match.kind !== 'maybe');
  return first ? first.n : null;
}

export type Status = 'removed' | 'duplicate' | 'near-match' | 'held' | 'add' | 'existing';
export function statusOf(rv: Review, row: ReviewRow): Status {
  if (row.removed) return 'removed';
  if (duplicateOf(rv, row) !== null) return 'duplicate';
  if (row.match.kind === 'maybe') return 'near-match';
  if (row.match.kind === 'new') return problems(rv, row).length && !row.checked ? 'held' : 'add';
  return 'existing';
}

export interface Change { field: 'price' | 'cost'; from: number; to: number; pct: number | null; big: boolean; taken: boolean }
/** For a product already on the list: the prices in the photo that differ from what is saved. Stock is deliberately not here: it is never changed. */
export function changesOf(row: ReviewRow): Change[] {
  if (row.match.kind !== 'existing') return [];
  const out: Change[] = [];
  const add = (field: 'price' | 'cost', from: number, to: number | undefined, taken: boolean) => {
    if (to === undefined || to === from) return;
    const pct = from > 0 ? Math.round(((to - from) / from) * 100) : null;
    out.push({ field, from, to, pct, big: from > 0 && Math.abs(to - from) / from >= BIG_CHANGE, taken });
  };
  add('price', row.match.price, row.price, row.takePrice);
  add('cost', row.match.cost, row.cost, row.takeCost);
  return out;
}

export interface Summary { add: number; held: number; nearMatch: number; duplicates: number; existing: number; priceChanges: number; costChanges: number; waitingChanges: number; removed: number; saveable: boolean }
export function summarise(rv: Review): Summary {
  const s: Summary = { add: 0, held: 0, nearMatch: 0, duplicates: 0, existing: 0, priceChanges: 0, costChanges: 0, waitingChanges: 0, removed: 0, saveable: false };
  for (const r of rv.rows) {
    const st = statusOf(rv, r);
    if (st === 'removed') s.removed++;
    else if (st === 'duplicate') s.duplicates++;
    else if (st === 'near-match') s.nearMatch++;
    else if (st === 'held') s.held++;
    else if (st === 'add') s.add++;
    else {
      s.existing++;
      for (const c of changesOf(r)) { if (!c.taken) s.waitingChanges++; else if (c.field === 'price') s.priceChanges++; else s.costChanges++; }
    }
  }
  s.saveable = s.add + s.priceChanges + s.costChanges > 0;
  return s;
}

export function saveButtonTitle(s: Summary): string {
  const ch = s.priceChanges + s.costChanges;
  if (s.add && ch) return `✅ Add ${s.add} · ${ch} change${ch === 1 ? '' : 's'}`;
  if (s.add) return `✅ Add ${s.add} new`;
  return `✅ Save ${ch} change${ch === 1 ? '' : 's'}`;
}

// ───────────── what the owner can type ─────────────

export type Cmd =
  | { t: 'fix'; n: number; field: 'name' | 'price' | 'cost' | 'stock'; value: string }
  | { t: 'remove' | 'ok' | 'keep' | 'same' | 'new'; ns: number[] }
  | { t: 'apply'; ns: number[] | 'all'; what: 'both' | 'price' | 'cost' }
  | { t: 'show' };

const NUMS = String.raw`((?:#?\d{1,2})(?:\s*(?:,|and|&|\s)\s*#?\d{1,2})*)`;
const nums = (s: string) => [...s.matchAll(/\d+/g)].map((m) => Number(m[0]));
const FIELD: Record<string, 'name' | 'price' | 'cost' | 'stock'> = { name: 'name', price: 'price', sell: 'price', selling: 'price', sp: 'price', cost: 'cost', buy: 'cost', buying: 'cost', cp: 'cost', stock: 'stock', qty: 'stock', quantity: 'stock', count: 'stock' };

/** Null when the text is not a review command (so ordinary messages are never taken over). */
export function parseReviewCommand(textRaw: string): Cmd | null {
  const t = textRaw.trim().replace(/[.!]+$/, '');
  if (/^(?:show|review|show\s+(?:list|all)|my\s+list)$/i.test(t)) return { t: 'show' };
  let m = new RegExp(String.raw`^(?:fix|change|edit|correct)\s+#?(\d{1,2})\s*(?:[:,-]\s*)?(name|price|sell(?:ing)?|sp|cost|buy(?:ing)?|cp|stock|qty|quantity|count)\s*(?:is|to|=|:)?\s*(.+)$`, 'i').exec(t);
  if (m) return { t: 'fix', n: Number(m[1]), field: FIELD[m[2]!.toLowerCase()]!, value: m[3]!.trim() };
  m = new RegExp(`^(?:remove|delete|skip|drop)\\s+${NUMS}$`, 'i').exec(t); if (m) return { t: 'remove', ns: nums(m[1]!) };
  m = new RegExp(`^(?:ok|okay)\\s+${NUMS}$`, 'i').exec(t); if (m) return { t: 'ok', ns: nums(m[1]!) };
  m = new RegExp(`^keep\\s+${NUMS}$`, 'i').exec(t); if (m) return { t: 'keep', ns: nums(m[1]!) };
  m = new RegExp(`^same\\s+${NUMS}$`, 'i').exec(t); if (m) return { t: 'same', ns: nums(m[1]!) };
  m = new RegExp(`^(?:new|add)\\s+${NUMS}$`, 'i').exec(t); if (m) return { t: 'new', ns: nums(m[1]!) };
  if (/^apply\s+all$/i.test(t)) return { t: 'apply', ns: 'all', what: 'both' };
  m = new RegExp(`^apply\\s+${NUMS}(?:\\s+(price|cost))?$`, 'i').exec(t);
  if (m) return { t: 'apply', ns: nums(m[1]!), what: (m[2]?.toLowerCase() as 'price' | 'cost' | undefined) ?? 'both' };
  return null;
}

/** Apply one command to the review. `catalog` is needed only for a name fix (the corrected name may match a product on the list). Returns what to tell the owner. */
export function applyEdit(rv: Review, cmd: Cmd, catalog: CatalogueProduct[] = []): string[] {
  const row = (n: number) => rv.rows.find((r) => r.n === n);
  const lines: string[] = [];
  const each = (ns: number[], f: (r: ReviewRow) => string | null) => {
    for (const n of ns) { const r = row(n); if (!r) { lines.push(`There is no line ${n}.`); continue; } const msg = f(r); if (msg) lines.push(msg); }
  };
  switch (cmd.t) {
    case 'show': return [];
    case 'remove': each(cmd.ns, (r) => { r.removed = true; return `✖ Line ${r.n} (${r.name}) removed.`; }); break;
    case 'ok': each(cmd.ns, (r) => { r.checked = true; r.removed = false; return `👍 Line ${r.n} (${r.name}) checked.`; }); break;
    case 'same': each(cmd.ns, (r) => {
      if (r.match.kind !== 'maybe') return `Line ${r.n} has no look-alike on your list.`;
      r.match = { ...r.match, kind: 'existing' }; r.checked = true;
      return `Line ${r.n} is now treated as *${r.match.name}* already on your list. Its stock is not changed.`;
    }); break;
    case 'new': each(cmd.ns, (r) => {
      if (r.match.kind !== 'maybe') return `Line ${r.n} is not a look-alike.`;
      r.match = { kind: 'new' }; r.checked = true;
      return `Line ${r.n} (${r.name}) will be added as a new product.`;
    }); break;
    case 'keep': each(cmd.ns, (r) => { r.takePrice = false; r.takeCost = false; return `🔒 Line ${r.n} (${r.name}) stays exactly as it is on your list.`; }); break;
    case 'apply': {
      const target = cmd.ns === 'all' ? rv.rows.filter((r) => !r.removed && r.match.kind === 'existing').map((r) => r.n) : cmd.ns;
      let skippedBig = 0;
      each(target, (r) => {
        if (r.removed) return `Line ${r.n} was removed.`;
        if (r.match.kind !== 'existing') return `Line ${r.n} is not a product already on your list, so there is no price to change.`;
        if (problems(rv, r).length && !r.checked) return `Line ${r.n} (${r.name}) needs a check first (${problems(rv, r).join(', ')}). Type *FIX ${r.n} price …* or *OK ${r.n}*, then APPLY ${r.n}.`;
        const ch = changesOf(r).filter((c) => cmd.what === 'both' || c.field === cmd.what);
        if (!ch.length) return cmd.ns === 'all' ? null : `Line ${r.n} (${r.name}) has no ${cmd.what === 'both' ? 'price or cost' : cmd.what} change to apply.`;
        const done: string[] = [];
        for (const c of ch) {
          if (cmd.ns === 'all' && c.big) { skippedBig++; continue; }
          if (c.field === 'price') r.takePrice = true; else r.takeCost = true;
          done.push(`${c.field} ${ngn(c.from)} → ${ngn(c.to)}`);
        }
        return done.length ? `🔁 Line ${r.n} (${r.name}) will change: ${done.join(', ')}. Stock stays ${r.match.kind === 'existing' ? r.match.stock : ''}.` : null;
      });
      if (skippedBig) lines.push(`${skippedBig} big change${skippedBig === 1 ? ' was' : 's were'} NOT applied (30% or more). Check each one and type APPLY with its line number.`);
      if (cmd.ns === 'all' && !lines.length) lines.push('There are no price or cost changes to apply.');
      break;
    }
    case 'fix': {
      const r = row(cmd.n);
      if (!r) { lines.push(`There is no line ${cmd.n}.`); break; }
      if (cmd.field === 'name') {
        const name = normName(cmd.value).slice(0, 80);
        if (!/\p{L}{2}/u.test(name)) { lines.push('That does not look like a product name. Try: *FIX 3 name Brazilian hair*'); break; }
        r.name = name; r.match = matchFor(name, catalog); r.takePrice = false; r.takeCost = false; r.checked = true; r.unclear = false;
        lines.push(`✏️ Line ${r.n} is now *${name}*${r.match.kind === 'existing' ? ' (already on your list: stock is not changed)' : r.match.kind === 'maybe' ? ` (looks like *${r.match.name}* on your list: type SAME ${r.n} or NEW ${r.n})` : ' (new)'}.`);
        break;
      }
      if (cmd.field === 'stock' && r.match.kind === 'existing') { lines.push(`*${r.name}* is already on your list, so I do not change its stock (${r.match.stock}). To correct stock, send for example: _I have 12 ${r.name.toLowerCase()}_`); break; }
      const f = cmd.field === 'stock' ? parseQty : money;
      const n = f(cmd.value.replace(/^[₦#]/, ''));
      if (n === null || n < 0 || (cmd.field !== 'stock' && n <= 0)) { lines.push(`I could not read "${cmd.value}" as ${cmd.field === 'stock' ? 'a number' : 'an amount'}. Try: *FIX ${r.n} ${cmd.field} ${cmd.field === 'stock' ? '12' : '18000'}*`); break; }
      if (cmd.field === 'price') { r.price = n; r.takePrice = false; }
      else if (cmd.field === 'cost') { r.cost = n; r.takeCost = false; }
      else r.qty = n;
      r.checked = true; r.unclear = false;
      const shown = cmd.field === 'stock' ? String(n) : ngn(n);
      lines.push(`✏️ Line ${r.n} (${r.name}): ${cmd.field} is now ${shown}.${r.match.kind === 'existing' && cmd.field !== 'stock' ? ` It is NOT applied to your list until you type APPLY ${r.n}.` : ''}`);
      break;
    }
  }
  return lines;
}

// ───────────── what the owner sees ─────────────

const pctText = (c: Change) => (c.pct === null ? '' : ` (${c.pct > 0 ? '+' : ''}${c.pct}%)`);

function rowLines(rv: Review, r: ReviewRow, level: 0 | 1): string[] {
  const st = statusOf(rv, r);
  const facts = [r.price !== undefined ? `sell ${ngn(r.price)}` : null, r.cost !== undefined ? `cost ${ngn(r.cost)}` : null, r.qty !== undefined ? `${r.qty} in stock` : null].filter(Boolean).join(' · ');
  const head = (icon: string) => `${r.n}. ${icon} *${r.name}*`;
  if (st === 'removed') return [`${r.n}. ✖ ~${r.name}~ removed`];
  if (st === 'duplicate') return [`${head('🟡')} — same name as line ${duplicateOf(rv, r)}. Only one can be saved: *REMOVE ${r.n}* or *FIX ${r.n} name …*`];
  if (st === 'near-match') {
    const m = r.match as Extract<Match, { kind: 'maybe' }>;
    return [`${head('🟡')} — looks like *${m.name}* on your list${m.price ? ` (${ngn(m.price)})` : ''}. Same product? *SAME ${r.n}*. A different product? *NEW ${r.n}*.${facts ? ` Photo: ${facts}` : ''}`];
  }
  if (st === 'held') return [`${head('🟡')} — new${facts ? ` · ${facts}` : ''}`, `   ⚠️ NOT saved yet: ${problems(rv, r).join('; ')}. *OK ${r.n}* if it is right, *FIX ${r.n} price …*, or *REMOVE ${r.n}*.`];
  if (st === 'add') {
    const note = problems(rv, r).length ? ' (checked)' : r.price === undefined ? ' · no selling price yet' : '';
    return level === 0 ? [`${head('✅')} — new${facts ? ` · ${facts}` : ''}${note}`] : [`${r.n}. ✅ ${r.name}${r.price !== undefined ? ` ${ngn(r.price)}` : ''}`];
  }
  const m = r.match as Extract<Match, { kind: 'existing' }>;
  const ch = changesOf(r);
  if (!ch.length) return [`${head('➖')} — on your list, same prices · stock stays ${m.stock}`];
  const parts = ch.map((c) => `${c.field} ${c.from ? ngn(c.from) : 'not set'} → ${ngn(c.to)}${pctText(c)}${c.big ? ' ⚠️ big change' : ''}${c.field === 'cost' && !c.from ? ' (past sales with no cost will use this)' : ''}`);
  const taken = ch.filter((c) => c.taken), waiting = ch.filter((c) => !c.taken);
  const tail = [taken.length ? `✅ will change: ${taken.map((c) => c.field).join(' + ')}` : null, waiting.length ? `🔒 NOT changed unless you type *APPLY ${r.n}*` : null].filter(Boolean).join(' · ');
  const warn = problems(rv, r).length && !r.checked ? ` ⚠️ ${problems(rv, r).join('; ')}: *OK ${r.n}* first.` : '';
  return [`${head('🔒')} — on your list · stock stays ${m.stock}`, `   ${parts.join(' · ')}`, `   ${tail}${warn}`];
}

/** The whole review as one message (WhatsApp allows 4,096 characters; the layout gets tighter until it fits). */
export function renderReview(rv: Review): string {
  const s = summarise(rv);
  const total = rv.rows.length;
  const head = [
    `📸 *I read ${total} product${total === 1 ? '' : 's'} from your photo.* Nothing is saved yet.`,
    ...(rv.supplier ? [`_Supplier on the page: ${rv.supplier} (shown here only, not saved)._`] : []),
    ...(rv.beyondCap ? [`⚠️ I only checked the first ${MAX_REVIEW_ROWS} lines. Save or cancel this list first, then send a photo of just the lines that are left.`] : []),
    ...(rv.skippedNoName ? [`${rv.skippedNoName} line${rv.skippedNoName === 1 ? '' : 's'} without a readable name ${rv.skippedNoName === 1 ? 'was' : 'were'} left out.`] : []),
    '',
    '✅ new, will be added · 🔒 already on your list: stock is never changed, and a new price is only used if you type APPLY · 🟡 held until you check it',
    '',
  ];
  const foot = [
    '',
    '*Fix a line by typing:*',
    '• FIX 3 price 18k  (or name, cost, stock)',
    '• REMOVE 4  ·  OK 5  ·  APPLY 3  ·  SHOW',
    s.waitingChanges ? `• ${s.waitingChanges} price/cost change${s.waitingChanges === 1 ? '' : 's'} waiting. APPLY ALL accepts the small ones.` : '',
  ].filter((x, i, a) => x !== '' || (i > 0 && a[i - 1] !== ''));
  for (const level of [0, 1] as const) {
    const body = rv.rows.flatMap((r) => rowLines(rv, r, level));
    const text = [...head, ...body, ...foot].join('\n');
    if (text.length <= 3900) return text;
  }
  // Still too long: keep every line that needs a decision, and fold the plain new products into one line.
  const quiet = rv.rows.filter((r) => statusOf(rv, r) === 'add' && !problems(rv, r).length);
  const loud = rv.rows.filter((r) => !quiet.includes(r)).flatMap((r) => rowLines(rv, r, 1));
  return [...head, ...loud, `✅ Lines ${quiet.map((r) => r.n).join(', ')}: new products with nothing wrong. They will be added.`, ...foot].join('\n').slice(0, 4000);
}

/** The short message with the Save / Cancel buttons (WhatsApp cuts button messages at 1,024 characters). */
export function readyLine(rv: Review): string {
  const s = summarise(rv);
  const bits = [
    s.add ? `${s.add} new` : null,
    s.priceChanges + s.costChanges ? `${s.priceChanges + s.costChanges} price/cost change${s.priceChanges + s.costChanges === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  const wait = [
    s.held + s.nearMatch + s.duplicates ? `${s.held + s.nearMatch + s.duplicates} held (not saved until you check them)` : null,
    s.waitingChanges ? `${s.waitingChanges} price/cost change${s.waitingChanges === 1 ? '' : 's'} not applied` : null,
  ].filter(Boolean);
  return [`*Ready to save:* ${bits.length ? bits.join(' + ') : 'nothing yet'}.`, wait.length ? `Not saved: ${wait.join(', ')}.` : '', 'Stock of products already on your list is never changed.'].filter(Boolean).join('\n');
}
