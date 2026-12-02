/**
 * Naming the buyer of EACH line of a recorded batch in one message, by the line's number:
 *   "1 Ada, 2 Femi, 3 Femi"  ·  "1 Ada\n2 Femi\n3 Femi"  ·  "1-5 Ada, 6 Femi"  ·  "1. Ada  2) Femi"
 * Pure; no AI (it decides who a sum of money is booked against). Returns null when the text is not written this way, so the caller can read it the usual way
 * ("Segun Obanla", "3 Segun, 2 Mrs O"). Says exactly why it cannot read it otherwise. Which lines exist, and which are already named, is the caller's business.
 */
import { cleanName } from './buyerSpec.js';

export type LineSpec =
  | { kind: 'lines'; assign: { line: number; name: string }[] }
  | { kind: 'invalid'; reason: 'mixed' | 'bad_name' | 'out_of_range' | 'conflict' | 'bad_range'; detail?: string };

const SEGMENT = /^(?:no\.?\s*|#)?(\d{1,2})(?:\s*(?:-|–|to)\s*#?(\d{1,2}))?\s*[.):=\-–]*\s*(\S.*)$/i;

export function parseLineBuyers(input: string | null | undefined, lineCount: number): LineSpec | null {
  const t = String(input ?? '').replace(/[ \t]+/g, ' ').trim().replace(/[.!]+$/g, '');
  if (!t || lineCount < 2) return null;
  const segments = t.split(/\s*(?:\n|,|;)\s*|\s+and\s+(?=#?\d)/i).map((s) => s.trim()).filter(Boolean);
  if (!segments.length) return null;
  const matched = segments.map((s) => SEGMENT.exec(s));
  if (matched.every((m) => !m)) return null;
  if (matched.some((m) => !m)) return { kind: 'invalid', reason: 'mixed' };

  const byLine = new Map<number, string>();
  for (const m of matched as RegExpExecArray[]) {
    const from = Number(m[1]), to = m[2] ? Number(m[2]) : from;
    const name = cleanName(m[3]!);
    if (!name) return { kind: 'invalid', reason: 'bad_name', detail: m[3]!.trim() };
    if (to < from) return { kind: 'invalid', reason: 'bad_range', detail: `${from}-${to}` };
    for (let n = from; n <= to; n++) {
      if (n < 1 || n > lineCount) return { kind: 'invalid', reason: 'out_of_range', detail: String(n) };
      const had = byLine.get(n);
      if (had && had.toLowerCase() !== name.toLowerCase()) return { kind: 'invalid', reason: 'conflict', detail: String(n) };
      byLine.set(n, had ?? name);
    }
  }
  return { kind: 'lines', assign: [...byLine.entries()].sort((a, b) => a[0] - b[0]).map(([line, name]) => ({ line, name })) };
}
