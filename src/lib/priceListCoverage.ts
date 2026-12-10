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
    if (!unit && !m[1] && !grouped && raw.replace(/\.\d+$/, '').length < 3) continue;           // "3", "12": a count or a size, not money
    if (!unit && UNIT_AFTER.test(after)) continue;                                                // "500ml", "100 pieces"
    if (unit === 'k' || unit === 'thousand' || unit === 'grand') v *= 1_000; else if (unit === 'm' || unit === 'million') v *= 1_000_000;
    const before = line.slice(Math.max(0, m.index - 22), m.index);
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
