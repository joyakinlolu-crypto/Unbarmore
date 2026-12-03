import { normalisePhone } from './waLink.js';
import type { Table } from './tabular.js';

/**
 * Find the name and phone columns in a customer list, whatever the owner called them ("Customer Name", "Full name", "Mobile", "WhatsApp", "Tel"),
 * or with no header row at all (a column of names and a column of numbers).
 */
const NAME_H = /^(?:(?:customer|client|buyer|contact|full)\s*)*name$|^customer$|^client$|^buyer$|^contact$|^names?$|^full\s*name$/i;
const FIRST_H = /^first\s*name$|^firstname$|^given\s*name$/i;
const LAST_H = /^(?:last\s*name|lastname|surname|family\s*name)$/i;
const PHONE_H = /phone|mobile|\btel\b|telephone|whatsapp|\bgsm\b|contact\s*(?:no|number)|^number$|^no\.?$/i;
const PRODUCT_H = /price|cost|qty|quantity|stock|\bsku\b|^item|product|amount|balance|debt|owe/i;

export interface CustomerRead {
  items: { name: string; phone: string | null }[];
  rows: number;
  noName: number;
  badPhone: number;
  looksLikeProducts: boolean;
}

const looksPhone = (s: string) => /^[+\d][\d\s\-().]{6,}$/.test(s.trim());

export function readCustomers(table: Table): CustomerRead {
  const out: CustomerRead = { items: [], rows: 0, noName: 0, badPhone: 0, looksLikeProducts: false };
  if (!table.length) return out;
  const head = table[0]!.map((c) => c.trim());
  const hasHeader = head.some((c) => NAME_H.test(c) || FIRST_H.test(c) || PHONE_H.test(c) || PRODUCT_H.test(c)) && !head.some((c) => looksPhone(c));
  let nameCols: number[] = [], phoneCol = -1, body = table;
  if (hasHeader) {
    body = table.slice(1);
    const nameAt = head.findIndex((c) => NAME_H.test(c));
    const first = head.findIndex((c) => FIRST_H.test(c)), last = head.findIndex((c) => LAST_H.test(c));
    nameCols = nameAt >= 0 ? [nameAt] : first >= 0 ? (last >= 0 ? [first, last] : [first]) : [];
    phoneCol = head.findIndex((c) => PHONE_H.test(c));
    if (!nameCols.length && head.some((c) => PRODUCT_H.test(c))) { out.looksLikeProducts = true; return out; }
    if (!nameCols.length) nameCols = [head.findIndex((_c, i) => i !== phoneCol)];
  } else {
    const width = Math.max(...table.map((r) => r.length));
    const phoneScore = Array.from({ length: width }, (_v, i) => table.filter((r) => looksPhone(r[i] ?? '')).length / table.length);
    phoneCol = phoneScore.findIndex((s) => s >= 0.5);
    const textScore = Array.from({ length: width }, (_v, i) => table.filter((r) => /\p{L}{2}/u.test(r[i] ?? '')).length / table.length);
    nameCols = [textScore.findIndex((s, i) => s >= 0.5 && i !== phoneCol)];
  }
  if (nameCols.some((i) => i < 0)) nameCols = [];
  for (const r of body) {
    out.rows++;
    const name = nameCols.map((i) => r[i] ?? '').join(' ').replace(/\s+/g, ' ').trim();
    if (!/\p{L}{2}/u.test(name) || looksPhone(name)) { out.noName++; continue; }
    const rawPhone = phoneCol >= 0 ? (r[phoneCol] ?? '').trim() : '';
    const phone = rawPhone ? normalisePhone(rawPhone) : null;
    if (rawPhone && !phone) out.badPhone++;
    out.items.push({ name, phone });
  }
  return out;
}
