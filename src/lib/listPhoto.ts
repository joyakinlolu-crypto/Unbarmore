import type { ListPhoto } from '../services/geminiBrain.js';
import type { Table } from './tabular.js';

/**
 * What the AI read from a photo, turned into the same kind of table a CSV file gives. From here on the photo goes through exactly the code a
 * file does (header matching, phone and money cleaning, duplicates, preview, Confirm, Undo), so there is one set of rules to trust.
 */
export function photoToTable(read: ListPhoto): { kind: ListPhoto['kind']; table: Table; sawAmounts: number } {
  const rows = read.rows.filter((r) => r.name.trim());
  const sawAmounts = read.kind === 'customers' ? rows.filter((r) => (r.amount ?? '').trim()).length : 0;
  if (read.kind === 'products') {
    return { kind: 'products', sawAmounts: 0, table: [['Product', 'Price', 'Cost', 'Quantity'], ...rows.map((r) => [r.name, r.price ?? '', r.cost ?? '', r.quantity ?? ''])] };
  }
  if (read.kind === 'customers') {
    return { kind: 'customers', sawAmounts, table: [['Name', 'Phone'], ...rows.map((r) => [r.name, r.phone ?? ''])] };
  }
  return { kind: 'other', sawAmounts: 0, table: [] };
}

/** A photo whose caption says what it is ("my customers", "price list", "notebook") is a list to read, not a product shot. Short captions without prices only, so "Lace for customers 15,000" stays a video. */
export function isListPhotoCaption(caption: string | undefined | null): boolean {
  const c = (caption ?? '').trim();
  if (!c || c.length > 40 || /\d{3,}/.test(c)) return false;
  return /\b(?:customers?|clients?|contacts?|notebook|exercise\s*book)\b|\b(?:price|stock|product)\s*list\b/i.test(c);
}
