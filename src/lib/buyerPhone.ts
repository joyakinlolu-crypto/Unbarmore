import { normalisePhone } from './waLink.js';
import { parseBuyerSpec } from './buyerSpec.js';

/**
 * A buyer's phone number typed together with the name: "Segun Obanla 08031234567", "Segun (0803 123 4567)", "Ada phone 0803…",
 * or one per buyer: "1 Ada 0803…, 2 Femi 0805…". The number is lifted out so the name is read exactly as before, and each number is paired with its buyer.
 * Pure. Only Nigerian mobile numbers are recognised, so quantities and amounts ("3 bottles", "50k", "14,000") are never mistaken for one.
 */
const PHONE = /(?:\+?234[\s-]?|0)[789][01]\d[\s-]?\d{3}[\s-]?\d{4}(?!\d)|(?<![\d])[789][01]\d[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g;
const LEAD_WORD = /(?:phone|number|no\.?|tel|whatsapp|call|contact)\s*[:\-–]?\s*$/i;

export interface PhoneFind { clean: string; pairs: { name: string; phone: string }[]; unnamed: string[] }

const nameOf = (seg: string): string | null => {
  const s = parseBuyerSpec(seg);
  if (s.kind === 'single') return s.name;
  if (s.kind === 'split' && s.parts.length === 1) return s.parts[0]!.name;
  return null;
};

export function extractPhones(text: string): PhoneFind {
  const segments = text.split(/(\n|[,;])/);                       // keep the separators so the text can be put back together
  const pairs: PhoneFind['pairs'] = []; const unnamed: string[] = [];
  const cleaned = segments.map((seg) => {
    if (seg === '\n' || seg === ',' || seg === ';') return seg;
    const hits = [...seg.matchAll(PHONE)];
    if (!hits.length) return seg;
    let rest = seg;
    for (const h of hits) rest = rest.replace(h[0], ' ');
    rest = rest.replace(LEAD_WORD, ' ')
      .replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[:\-–(]+$/, '').trim();
    const phone = normalisePhone(hits[0]![0]);
    const name = phone ? nameOf(rest) : null;
    if (phone && name) pairs.push({ name, phone }); else if (phone) unnamed.push(phone);
    return rest;
  }).join('');
  if (!pairs.length && !unnamed.length) return { clean: text, pairs, unnamed };      // no number in it: the text is handed back untouched
  return { clean: cleaned.replace(/\s*,\s*/g, ', ').replace(/(?:,\s*)+$/, '').trim(), pairs, unnamed };
}
