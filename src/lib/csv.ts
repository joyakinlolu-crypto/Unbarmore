/**
 * Spreadsheet-safe CSV for the owner's records.
 * - A leading UTF-8 mark and CRLF line ends, so Excel (including on a phone) shows ₦ and names with accents correctly.
 * - Cells that start with = + - @ (or a tab/return) get a leading apostrophe, so a customer or product called "=HYPERLINK(...)" can never run as a formula.
 */
const DANGEROUS_START = /^[=+\-@\t\r]/;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'number' ? String(v) : String(v);
  // a plain negative number is a number, not a formula
  if (!(typeof v === 'number') && DANGEROUS_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): Buffer {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','));
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}
