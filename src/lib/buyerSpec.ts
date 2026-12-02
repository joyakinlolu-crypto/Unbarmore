/**
 * Reads what the owner types to name the buyer(s) of a sale that is already recorded. Pure; no AI (it decides who a sum of money is booked against,
 * so it must be predictable). Accepts:
 *   one buyer     "Segun Obanla"  ·  "for Mama Tunde"  ·  "buyer: Ada"  ·  "that was for Ada"  ·  "it was Mrs Olanrewaju"
 *   a split       "3 Segun Obanla and 2 Mrs Olanrewaju"  ·  "3 to Segun, 2 to Mrs O"  ·  "Segun 3, Mrs O 2"  ·  "Sold 3 bottles to Segun and 2 bottle to Mrs O"
 * and says exactly why it could not read anything else. The caller still checks that a split adds up to the sale's quantity.
 */
export type BuyerSpec =
  | { kind: 'single'; name: string }
  | { kind: 'split'; parts: { name: string; qty: number }[] }
  | { kind: 'invalid'; reason: 'empty' | 'cancel' | 'no_name' | 'bad_name' | 'mixed' | 'several_names_no_quantities' };

const CANCEL = /^(?:cancel|stop|no|nope|nevermind|never mind|skip|ignore|none|nobody|no name|n\/a|leave it|forget it)$/i;
const INTRO = /^(?:sold|sell|that was|that one was|it was|they were|this was|the buyers? (?:is|are|was|were)|buyers?|customers?|clients?|name|names|for|to)(?![\w])\s*[:\-–]?\s*/i;
const UNIT = '(?:bottles?|cases?|crates?|pcs?|pieces?|units?|packs?|packets?|bags?|cartons?|yards?|kg|litres?|liters?|dozens?|boxes|box)';
const QTY_FIRST = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(?:x|×)?\\s*(?:${UNIT}\\b)?\\s*(?:to|for|=|-|:)?\\s*(.*)$`, 'i');
const QTY_LAST = new RegExp(`^(.*?)\\s*(?:[-:=(]\\s*)?(\\d+(?:\\.\\d+)?)\\s*(?:${UNIT}\\b)?\\s*\\)?$`, 'i');
const NOT_A_NAME = new Set(['me', 'myself', 'i', 'customer', 'buyer', 'client', 'somebody', 'someone', 'unknown', 'anybody', 'anyone', 'walk in', 'walkin', 'walk-in', 'them', 'him', 'her', 'it', 'yes', 'ok', 'okay', 'thanks', 'thank you', 'hello', 'hi']);

export function cleanName(raw: string): string | null {
  let n = raw.replace(/^(?:to|for)\s+/i, '').replace(/[.,;:!?"'`)(]+$/g, '').replace(/^["'`(]+/g, '').replace(/\s+/g, ' ').trim();
  if (n.length < 2 || n.length > 60) return null;
  if (/\d/.test(n) || /[₦@#$%^*=+<>/\\|~_[\]{}]/.test(n)) return null;                       // amounts, handles and symbols are not names
  if (!/^[\p{L}][\p{L}\p{M}.'’\- ]*$/u.test(n)) return null;
  if ((n.match(/\p{L}/gu) ?? []).length < 2) return null;
  if (NOT_A_NAME.has(n.toLowerCase())) return null;
  // typed in all lower case or all capitals: tidy to Title Case; anything mixed is how the owner wants it written
  if (n === n.toLowerCase() || n === n.toUpperCase()) n = n.toLowerCase().replace(/(^|[\s\-'’.])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  return n;
}

export function parseBuyerSpec(input: string | null | undefined): BuyerSpec {
  let t = String(input ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return { kind: 'invalid', reason: 'empty' };
  t = t.replace(/[.!]+$/g, '').trim();
  if (CANCEL.test(t)) return { kind: 'invalid', reason: 'cancel' };
  for (let i = 0; i < 3 && INTRO.test(t); i++) t = t.replace(INTRO, '');
  if (!t) return { kind: 'invalid', reason: 'no_name' };

  const segments = t.split(/\s*(?:,|;|&|\+|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean);
  if (!segments.length) return { kind: 'invalid', reason: 'no_name' };

  const parsed: { name: string | null; qty: number | null }[] = segments.map((seg) => {
    let m = QTY_FIRST.exec(seg);
    if (m && m[2]) return { qty: Number(m[1]), name: cleanName(m[2]) };
    m = QTY_LAST.exec(seg);
    if (m && m[1]) return { qty: Number(m[2]), name: cleanName(m[1]) };
    return { qty: null, name: cleanName(seg) };
  });
  if (parsed.some((p) => !p.name)) return { kind: 'invalid', reason: segments.length === 1 && !/[\p{L}]{2}/u.test(segments[0]!) ? 'no_name' : 'bad_name' };

  const withQty = parsed.filter((p) => p.qty !== null).length;
  if (withQty === 0) {
    if (parsed.length === 1) return { kind: 'single', name: parsed[0]!.name! };
    return { kind: 'invalid', reason: 'several_names_no_quantities' };
  }
  if (withQty !== parsed.length) return { kind: 'invalid', reason: 'mixed' };
  if (parsed.some((p) => !(p.qty! > 0))) return { kind: 'invalid', reason: 'bad_name' };
  const merged = new Map<string, { name: string; qty: number }>();
  for (const p of parsed) { const k = p.name!.toLowerCase(); const e = merged.get(k); if (e) e.qty += p.qty!; else merged.set(k, { name: p.name!, qty: p.qty! }); }
  return { kind: 'split', parts: [...merged.values()] };
}
