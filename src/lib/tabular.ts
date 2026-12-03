import { unzipSync, strFromU8 } from 'fflate';

/**
 * Read a spreadsheet the owner sends (CSV, or Excel .xlsx) into plain rows of text. No formulas are evaluated and nothing is executed: cells are just text.
 * Limits keep a huge or hostile file from using the server's memory: size, rows, columns, and the unzipped size of an .xlsx.
 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 3000;
const MAX_COLS = 30;
const MAX_UNZIPPED = 20 * 1024 * 1024;

export class TabularError extends Error {}

export type Table = string[][];

/** CSV with quotes, and a comma, semicolon or tab as the separator (Excel in some regions saves with semicolons). */
export function parseCsv(input: string): Table {
  const text = input.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (c: string) => first.split(c).length - 1;
  const sep = [',', ';', '\t'].reduce((best, c) => (count(c) > count(best) ? c : best), ',');
  const rows: Table = [];
  let row: string[] = [], cell = '', q = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); if (row.some((c) => c.trim() !== '')) rows.push(row.slice(0, MAX_COLS).map((c) => c.trim())); row = []; if (rows.length > MAX_ROWS + 1) throw new TabularError('too_many_rows'); };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === sep) endCell();
    else if (ch === '\n') endRow();
    else if (ch === '\r') { /* part of \r\n */ } else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

const unxml = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const colIndex = (letters: string) => letters.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The first sheet of an .xlsx file (a zip of XML files). */
export function parseXlsx(buf: Uint8Array): Table {
  let files: Record<string, Uint8Array>;
  try {
    let total = 0;
    files = unzipSync(buf, { filter: (f) => { total += f.originalSize; if (total > MAX_UNZIPPED) throw new TabularError('too_big'); return /^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name); } });
  } catch (e) { throw e instanceof TabularError ? e : new TabularError('not_a_spreadsheet'); }
  const sheetName = Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort()[0];
  if (!sheetName) throw new TabularError('not_a_spreadsheet');
  const shared: string[] = files['xl/sharedStrings.xml'] ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => unxml(m[1]!)) : [];
  const xml = strFromU8(files[sheetName]!);
  const rows: Table = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cm of rm[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]!, body = cm[2] ?? '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs); if (!ref) continue;
      const i = colIndex(ref[1]!); if (i >= MAX_COLS) continue;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      let v = '';
      if (type === 'inlineStr') v = unxml(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
        v = type === 's' ? (shared[Number(raw)] ?? '') : unxml(raw);
        if (type !== 's' && type !== 'str' && /^-?\d+(\.\d+)?[eE]\+?\d+$/.test(v)) v = Number(v).toFixed(0);   // a phone number Excel wrote as 8.03E9
      }
      while (row.length < i) row.push('');
      row[i] = v.trim();
    }
    if (row.some((c) => c !== '')) rows.push(row);
    if (rows.length > MAX_ROWS + 1) throw new TabularError('too_many_rows');
  }
  return rows;
}

/** Choose the reader from what the file looks like (the zip header "PK"), not from what it is called. */
export function readTable(data: Buffer, filename?: string | null): Table {
  if (data.length > MAX_FILE_BYTES) throw new TabularError('too_big');
  if (data[0] === 0x50 && data[1] === 0x4b) return parseXlsx(data);                     // "PK": an .xlsx
  if (/\.xls$/i.test(filename ?? '') || (data[0] === 0xd0 && data[1] === 0xcf)) throw new TabularError('old_excel');
  return parseCsv(data.toString('utf8'));
}
