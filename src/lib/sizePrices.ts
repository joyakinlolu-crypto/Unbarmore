import { ngn } from './money.js';

/**
 * One product in sizes with their own prices ("Palm oil, 1L 2500, 2L 4800, 3L 7k", "Rice small 3000 medium 5500 large 9000").
 * Pure. null unless at least TWO sizes with a price are found: one price keeps the normal single-price video.
 */
export interface SizePrice { size: string; price: number }
const UNIT = '(?:litres?|liters?|ltrs?|lit|l|kg|kilos?|g|grams?|ml|cl|yards?|yds?|pcs|pieces?|packs?|inch(?:es)?|cm|"|\')';
const WORD = '(?:small|medium|big|large|mini|xs|s|m|xl|xxl|half|full|quarter|single|double|family)';
const SIZE = `(\\d+(?:\\.\\d+)?\\s*${UNIT}|${WORD})`;
const PRICE = '(?:₦|#|n(?=\\d))?\\s*(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)\\s*(k|thousand)?';
const PAIR = new RegExp(`\\b${SIZE}\\s*(?:[-:=@]|for|at|is)?\\s*${PRICE}(?![\\d.])`, 'gi');

function normSize(raw: string): string {
  const t = raw.toLowerCase().replace(/\s+/g, '');
  const m = /^(\d+(?:\.\d+)?)(.*)$/.exec(t);
  if (!m) return raw.trim().replace(/^\w/, (c) => c.toUpperCase());
  const n = m[1]!, u = m[2]!;
  if (/^(l|lit|ltrs?|litres?|liters?)$/.test(u)) return `${n}L`;
  if (/^(kg|kilos?)$/.test(u)) return `${n}kg`;
  if (/^(g|grams?)$/.test(u)) return `${n}g`;
  if (/^(yards?|yds?)$/.test(u)) return `${n} yards`;
  if (/^(pcs|pieces?)$/.test(u)) return `${n} pcs`;
  if (/^packs?$/.test(u)) return `${n} pack${n === '1' ? '' : 's'}`;
  if (/^(inch(es)?|")$/.test(u)) return `${n} inch`;
  return `${n}${u}`;
}
const amount = (digits: string, k?: string) => Math.round(Number(digits.replace(/,/g, '')) * (k ? 1000 : 1));

export function parseSizePrices(raw: string): { name: string; sizes: SizePrice[]; delivery: string | null } | null {
  let text = raw.replace(/\s+/g, ' ').trim();
  let delivery: string | null = null;
  const d = text.match(/\b(?:delivery|deliver|dispatch)\b\s*[:\-–]?\s*(.+)$/i);   // "delivery 2k" is not a size
  if (d) { delivery = d[1]!.trim().replace(/[.,;]+$/, '') || null; text = text.slice(0, d.index).trim(); }
  const sizes: SizePrice[] = []; let first = -1;
  for (const m of text.matchAll(PAIR)) {
    const price = amount(m[2]!, m[3]);
    if (price < 100) continue;                                            // "1L 2" is not a price
    const size = normSize(m[1]!);
    if (sizes.some((s) => s.size.toLowerCase() === size.toLowerCase())) continue;
    if (first < 0) first = m.index!;
    sizes.push({ size, price });
  }
  if (sizes.length < 2 || first < 0) return null;
  let name = text.slice(0, first);
  for (let i = 0; i < 4; i++) name = name.replace(/[\s,:;\-–(]+$/, '').replace(/\b(?:in|sizes?|prices?|comes?|available)\s*$/i, '');
  name = name.trim();
  if (name.length < 2) return null;
  return { name, sizes: sizes.slice(0, 6), delivery };
}

/** "1L ₦2,500 · 2L ₦4,800" for messages; the stacked lines for the video's price badge (at most 4). */
export const sizesLine = (s: SizePrice[]) => s.map((x) => `${x.size} ${ngn(x.price)}`).join(' · ');
export const sizesBadge = (s: SizePrice[]) => s.slice(0, 4).map((x) => `${x.size}  ${ngn(x.price)}`).join('\n');
export const lowestPrice = (s: SizePrice[]) => Math.min(...s.map((x) => x.price));
