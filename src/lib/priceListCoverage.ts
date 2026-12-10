/**
 * A price list typed or spoken in one message ("1Lit is 4k Cost 2,417 ... Per Carton 40k Cost 29k") is read by the AI. The AI can drop a cost or a whole line,
 * and the owner then confirms a card that looks complete. This is the deterministic safety net, with no AI: it (1) attaches a cost the AI left out when the
 * owner's own line makes it unambiguous, and (2) names every line that has money in it that the card does NOT account for, so nothing is dropped silently.
 */
export interface ListItem { name: string; price?: number; cost?: number; quantity?: number }
export interface Amount { value: number; labelledCost: boolean }
export interface UnreadLine { line: string; missing: number[] }

const UNIT_AFTER = /^\s*(?:lit(?:re)?s?\b|l\b|pieces?\b|pcs\b|pc\b|kg\b|g\b|ml\b|cl\b|yards?\b|inch(?:es)?\b|cm\b|mm\b|bags?\b|packs?\b|cartons?\b|dozens?\b|x\b)/i;

/** The money amounts on one line. A bare number counts only when it is 3+ digits, comma-grouped, has k/m, or a ₦/#/NGN sign; "3 Lit" and "4 pieces" are not money. */
export function amountsIn(line: string): Amount[] {
  const out: Amount[] = [];
  const rx = /(₦|#|ngn\s*|\bn(?=\d))?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b|m\b|thousand\b|million\b|grand\b)?/gi;
  for (let m = rx.exec(line); m; m = rx.exec(line)) {
    const raw = m[2]!.replace(/,/g, '');
    let v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) continue;
    const unit = (m[3] ?? '').toLowerCase();
    const grouped = /,/.test(m[2]!);
    const after = line.slice(m.index + m[0].length);
    const whole = raw.replace(/\.\d+$/, '');
    if (!unit && !m[1] && !grouped && whole.length < 3) continue;                                  // "3", "12": a count or a size, not money
    if (!unit && !m[1] && !grouped && whole.length >= 9) continue;                                 // a phone or account number, not money
    if (!unit && UNIT_AFTER.test(after)) continue;                                                // "500ml", "100 pieces"
    if (unit === 'k' || unit === 'thousand' || unit === 'grand') v *= 1_000; else if (unit === 'm' || unit === 'million') v *= 1_000_000;
    const before = line.slice(Math.max(0, m.index - 22), m.index);
    if (!unit && !m[1] && !grouped && /^(?:19|20)\d\d$/.test(whole) && /(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s*,?\s*$|[/.-]$/i.test(before)) continue;   // "12 March 2026"
    out.push({ value: Math.round(v), labelledCost: /\b(?:cost(?:s|ing)?|cp|bought(?:\s+at)?|buying(?:\s+price)?)\s*(?:price\s*)?(?:is|of|at|:|=|-|–)?\s*$/i.test(before) });
  }
  return out;
}

const linesOf = (text: string) => text.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);

/**
 * A line that says "<something> 4k ... cost 2,417" where exactly ONE item sells for 4k and has no cost yet: that item's cost is 2,417.
 * Never guesses: two items at the same price, no price match, or an item that already has a cost are left alone. Returns the items changed.
 */
export function repairCosts<T extends ListItem>(text: string, items: T[]): { name: string; cost: number }[] {
  const done: { name: string; cost: number }[] = [];
  for (const line of linesOf(text)) {
    const a = amountsIn(line);
    const costs = a.filter((x) => x.labelledCost), sells = a.filter((x) => !x.labelledCost);
    if (costs.length !== 1 || sells.length !== 1) continue;
    const hit = items.filter((i) => i.price === sells[0]!.value);
    if (hit.length !== 1 || hit[0]!.cost !== undefined) continue;
    hit[0]!.cost = costs[0]!.value; done.push({ name: hit[0]!.name, cost: costs[0]!.value });
  }
  return done;
}

/** Lines of the owner's message that carry money the card does not show. Headings ("Price list", "Per One") have no money and are never listed. */
export function unreadLines(text: string, items: ListItem[]): UnreadLine[] {
  const shown = new Set<number>();
  for (const i of items) { if (i.price) shown.add(i.price); if (i.cost) shown.add(i.cost); }
  const out: UnreadLine[] = [];
  for (const line of linesOf(text)) {
    const a = amountsIn(line);
    if (!a.length) continue;
    const missing = [...new Set(a.map((x) => x.value).filter((v) => !shown.has(v)))];
    if (missing.length) out.push({ line, missing });
  }
  return out;
}

/**
 * The same net for ANY list an AI turns into entries (sales and expenses, old debts, products): every amount the owner wrote is either in the entries or is named.
 * Only for messages with two or more different amounts (a list); a one-amount message cannot lose a line without the owner seeing it is missing.
 */
export function unaccountedAmounts(text: string, accounted: Iterable<number | undefined | null>, minAmounts = 2): UnreadLine[] {
  const all = new Set<number>();
  for (const line of linesOf(text)) for (const a of amountsIn(line)) all.add(a.value);
  if (all.size < minAmounts) return [];
  const have = new Set<number>(); for (const v of accounted) if (v) have.add(Math.round(v));
  const out: UnreadLine[] = [];
  const seen = new Set<number>();
  for (const line of linesOf(text)) {
    const missing = [...new Set(amountsIn(line).map((x) => x.value))].filter((v) => !have.has(v) && !seen.has(v));
    missing.forEach((v) => seen.add(v));
    if (missing.length) out.push({ line, missing });
  }
  return out;
}

const PHONE = /(?:\+?234|0)[\s-]?[789][01]\d[\s-]?\d{3}[\s-]?\d{4}\b/g;
const normPhone = (s: string) => { const d = s.replace(/\D/g, ''); return d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : d; };
/** Phone numbers written in the message that none of the saved entries carries. */
export function unaccountedPhones(text: string, phones: (string | null | undefined)[]): string[] {
  const have = new Set(phones.filter(Boolean).map((p) => normPhone(p!)));
  return [...new Set((text.match(PHONE) ?? []).map(normPhone))].filter((p) => !have.has(p));
}

const fmt = (n: number) => '₦' + n.toLocaleString('en-NG');
/** The warning the owner sees on the card: which amounts (or numbers) were in the message but are not in the entries. Empty when nothing is missing. */
export function coverageWarning(unread: UnreadLine[], what: string): string[] {
  if (!unread.length) return [];
  const amounts = [...new Set(unread.flatMap((u) => u.missing))];
  const shown = amounts.slice(0, 4).map(fmt).join(', ') + (amounts.length > 4 ? ` and ${amounts.length - 4} more` : '');
  return [`⚠️ *Check this:* ${shown} ${amounts.length === 1 ? 'was' : 'were'} in your message but ${amounts.length === 1 ? 'is' : 'are'} NOT in the ${what} below. If ${amounts.length === 1 ? 'it was' : 'they were'} meant to be saved, tap Cancel and send ${amounts.length === 1 ? 'it' : 'them'} again.`];
}
